//! Optional Redis integration: a dependency-free RESP2 client used
//! as a shared cache/coordinator for session-cache entries and auth sliding
//! windows. The relational store remains the durable source of truth; Redis is
//! optional and failures degrade gracefully to database/memory paths.

use std::fmt;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::messages::redis as msg;
use crate::persistence::StoreError;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const IO_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_LINE_BYTES: usize = 64 * 1024;
const MAX_BULK_BYTES: usize = 8 * 1024 * 1024;
const MAX_ARRAY_LEN: usize = 4096;
const MAX_DEPTH: usize = 16;

// Atomic prune, cap check, and insert so concurrent instances cannot exceed `cap`.
const SLIDING_WINDOW_SCRIPT: &str = r#"
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local cap = tonumber(ARGV[3])
local member = ARGV[4]
local cutoff = now - window
redis.call('ZREMRANGEBYSCORE', key, '-inf', cutoff)
local count = redis.call('ZCARD', key)
if count >= cap then
  redis.call('PEXPIRE', key, window)
  return 0
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return 1
"#;

// Skip the write if either epoch changed concurrently; double the index TTL
// so the user invalidation set outlives cached entries it must delete.
const SESSION_CACHE_SET_SCRIPT: &str = r#"
local ttl = tonumber(ARGV[2])
local ke = redis.call('GET', KEYS[3]) or '0'
local ue = redis.call('GET', KEYS[4]) or '0'
if ke ~= ARGV[4] or ue ~= ARGV[5] then
  return 0
end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ttl)
redis.call('SADD', KEYS[2], ARGV[3])
redis.call('PEXPIRE', KEYS[2], ttl * 2)
return 1
"#;

const CLEAR_SESSION_CACHE_SCRIPT: &str = r#"
local keys = redis.call('KEYS', ARGV[1])
for i = 1, #keys do
  redis.call('DEL', keys[i])
end
return #keys
"#;

// Bump the per-session epoch before deleting so an in-flight fill cannot revive it.
const SESSION_REMOVE_SCRIPT: &str = r#"
redis.call('INCR', KEYS[1])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
redis.call('DEL', KEYS[2])
return 1
"#;

// Bump the per-user epoch before clearing indexed session keys so concurrent fills fail the epoch check.
const USER_INVALIDATE_SCRIPT: &str = r#"
local epoch = redis.call('INCR', KEYS[1])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
local members = redis.call('SMEMBERS', KEYS[2])
for i = 1, #members do
  redis.call('DEL', ARGV[1] .. members[i])
end
redis.call('DEL', KEYS[2])
return epoch
"#;

const SESSION_EPOCHS_SCRIPT: &str = r#"
return {redis.call('GET', KEYS[1]) or '0', redis.call('GET', KEYS[2]) or '0'}
"#;

// Fetch entry bytes plus both epochs in one round trip; malformed payloads keep
// user epoch '0' because signature verification still gates trust.
const SESSION_CACHE_GET_SCRIPT: &str = r#"
local v = redis.call('GET', KEYS[1])
if not v then
  return {}
end
local ke = redis.call('GET', KEYS[2]) or '0'
local ue = '0'
local payload = string.match(v, '^v1:[^:]+:(.*)$')
if payload then
  local ok, decoded = pcall(cjson.decode, payload)
  if ok and type(decoded) == 'table' and type(decoded.username) == 'string' then
    ue = redis.call('GET', ARGV[1] .. decoded.username) or '0'
  end
end
return {v, ke, ue}
"#;

/// Parsed Redis connection settings. `Debug` never exposes the raw URL.
#[derive(Clone)]
pub struct RedisSettings {
    pub url: String,
    pub prefix: String,
}

impl fmt::Debug for RedisSettings {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RedisSettings")
            .field("url", &redact_redis_url(&self.url))
            .field("prefix", &self.prefix)
            .finish()
    }
}

impl RedisSettings {
    pub fn parse(url: &str, prefix: &str) -> Result<Self, String> {
        let url = url.trim();
        if url.is_empty() {
            return Err(msg::URL_EMPTY.into());
        }
        let parsed = url::Url::parse(url).map_err(|_| msg::URL_INVALID.to_string())?;
        if parsed.scheme() != "redis" {
            return Err(msg::url_scheme_unsupported(parsed.scheme()));
        }
        if parsed.host_str().map(str::is_empty).unwrap_or(true) {
            return Err(msg::URL_NEEDS_HOST.into());
        }
        if parsed.query().is_some() || parsed.fragment().is_some() {
            return Err(msg::URL_QUERY_OR_FRAGMENT.into());
        }
        let path = parsed.path().trim_matches('/');
        if !path.is_empty() && path.parse::<u32>().is_err() {
            return Err(msg::URL_DB_PATH_INVALID.into());
        }
        let raw_prefix = prefix.trim();
        let prefix = if raw_prefix.is_empty() {
            "voffice:".to_string()
        } else if raw_prefix.ends_with(':') {
            raw_prefix.to_string()
        } else {
            format!("{raw_prefix}:")
        };
        if prefix.len() > 128 {
            return Err(msg::KEY_PREFIX_TOO_LONG.into());
        }
        Ok(Self {
            url: url.to_string(),
            prefix,
        })
    }
}

pub fn redact_redis_url(raw: &str) -> String {
    match url::Url::parse(raw) {
        Ok(mut parsed) => {
            let _ = parsed.set_username("");
            let _ = parsed.set_password(None);
            if parsed.query().is_some() {
                parsed.set_query(Some("***"));
            }
            if parsed.fragment().is_some() {
                parsed.set_fragment(Some("***"));
            }
            parsed.to_string()
        }
        Err(_) => "<invalid redis url>".into(),
    }
}

fn glob_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        if matches!(ch, '*' | '?' | '[' | ']' | '\\') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

#[derive(Clone)]
struct Endpoint {
    host: String,
    port: u16,
    username: Option<String>,
    password: Option<String>,
    db: i64,
}

impl fmt::Debug for Endpoint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Endpoint")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("db", &self.db)
            .finish()
    }
}

fn parse_endpoint(url: &str) -> Result<Endpoint, String> {
    let parsed = url::Url::parse(url).map_err(|_| msg::URL_INVALID.to_string())?;
    if parsed.scheme() != "redis" {
        return Err(msg::URL_SCHEME_REDIS.into());
    }
    let host = parsed
        .host_str()
        .filter(|h| !h.is_empty())
        .ok_or_else(|| msg::URL_NEEDS_HOST.to_string())?
        .to_string();
    let port = parsed.port().unwrap_or(6379);
    if port == 0 {
        return Err(msg::PORT_ZERO.into());
    }
    let username = if parsed.username().is_empty() {
        None
    } else {
        Some(percent_decode(parsed.username())?)
    };
    let password = parsed.password().map(percent_decode).transpose()?;
    let path = parsed.path().trim_matches('/');
    let db = if path.is_empty() {
        0
    } else {
        path.parse::<i64>()
            .map_err(|_| msg::DB_PATH_INVALID.to_string())?
    };
    if db < 0 {
        return Err(msg::DB_PATH_NEGATIVE.into());
    }
    if parsed.query().is_some() {
        return Err(msg::URL_QUERY_UNSUPPORTED.into());
    }
    Ok(Endpoint {
        host,
        port,
        username,
        password,
        db,
    })
}

fn percent_decode(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(msg::URL_PERCENT_ESCAPE.into());
            }
            let hi = hex_nibble(bytes[i + 1]).ok_or(msg::URL_PERCENT_ESCAPE)?;
            let lo = hex_nibble(bytes[i + 2]).ok_or(msg::URL_PERCENT_ESCAPE)?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| msg::CREDENTIALS_UTF8.into())
}

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Minimal RESP2 value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RedisReply {
    Simple(String),
    Error(String),
    Int(i64),
    Bulk(Option<Vec<u8>>),
    Array(Option<Vec<RedisReply>>),
}

type RedisFailure = String;

struct RedisConn {
    reader: BufReader<TcpStream>,
}

impl RedisConn {
    fn connect(endpoint: &Endpoint) -> Result<Self, RedisFailure> {
        let addr = format!("{}:{}", endpoint.host, endpoint.port);
        let addresses: Vec<_> = addr
            .to_socket_addrs()
            .map_err(|e| msg::resolve_error(&addr, &e))?
            .collect();
        if addresses.is_empty() {
            return Err(msg::resolve_no_address(&addr));
        }
        let deadline = Instant::now() + CONNECT_TIMEOUT;
        let mut last_err = None;
        let mut stream = None;
        for socket_addr in addresses {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                last_err = Some(msg::connect_timeout(&addr));
                break;
            }
            match TcpStream::connect_timeout(&socket_addr, remaining) {
                Ok(s) => {
                    stream = Some(s);
                    break;
                }
                Err(err) => last_err = Some(msg::connect_addr_error(&socket_addr, &err)),
            }
        }
        let stream =
            stream.ok_or_else(|| last_err.unwrap_or_else(|| msg::connect_no_address(&addr)))?;
        stream
            .set_read_timeout(Some(IO_TIMEOUT))
            .map_err(|e| msg::read_timeout(&e))?;
        stream
            .set_write_timeout(Some(IO_TIMEOUT))
            .map_err(|e| msg::write_timeout(&e))?;
        stream.set_nodelay(true).map_err(|e| msg::nodelay(&e))?;
        let mut conn = Self {
            reader: BufReader::new(stream),
        };
        if let Some(password) = &endpoint.password {
            let reply = match &endpoint.username {
                Some(username) => conn.command(&["AUTH", username, password])?,
                None => conn.command(&["AUTH", password])?,
            };
            expect_ok(reply, "AUTH")?;
        }
        if endpoint.db != 0 {
            let db_text = endpoint.db.to_string();
            let reply = conn.command(&["SELECT", &db_text])?;
            expect_ok(reply, "SELECT")?;
        }
        Ok(conn)
    }

    fn write_command(&mut self, args: &[&str]) -> Result<(), RedisFailure> {
        let mut buf = Vec::with_capacity(64);
        buf.extend_from_slice(format!("*{}\r\n", args.len()).as_bytes());
        for arg in args {
            buf.extend_from_slice(format!("${}\r\n", arg.len()).as_bytes());
            buf.extend_from_slice(arg.as_bytes());
            buf.extend_from_slice(b"\r\n");
        }
        let stream = self.reader.get_mut();
        stream.write_all(&buf).map_err(|e| msg::write_error(&e))?;
        stream.flush().map_err(|e| msg::flush_error(&e))
    }

    fn command(&mut self, args: &[&str]) -> Result<RedisReply, RedisFailure> {
        self.write_command(args)?;
        read_reply(&mut self.reader, 0)
    }
}

fn expect_ok(reply: RedisReply, op: &str) -> Result<(), RedisFailure> {
    match reply {
        RedisReply::Simple(text) if text == "OK" => Ok(()),
        RedisReply::Error(err) => Err(msg::op_error(op, &err)),
        other => Err(msg::op_unexpected_reply(op, &other)),
    }
}

fn read_reply<R: BufRead>(reader: &mut R, depth: usize) -> Result<RedisReply, RedisFailure> {
    if depth > MAX_DEPTH {
        return Err(msg::REPLY_NESTING_TOO_DEEP.into());
    }
    let line = read_line(reader)?;
    let Some(prefix) = line.chars().next() else {
        return Err(msg::REPLY_LINE_EMPTY.into());
    };
    let rest = &line[prefix.len_utf8()..];
    match prefix {
        '+' => Ok(RedisReply::Simple(rest.to_string())),
        '-' => Ok(RedisReply::Error(rest.to_string())),
        ':' => rest
            .parse::<i64>()
            .map(RedisReply::Int)
            .map_err(|_| msg::REPLY_INT_INVALID.to_string()),
        '$' => {
            let len: i64 = rest
                .parse()
                .map_err(|_| msg::REPLY_BULK_LEN_INVALID.to_string())?;
            if len < 0 {
                return Ok(RedisReply::Bulk(None));
            }
            let len = usize::try_from(len)
                .ok()
                .filter(|n| *n <= MAX_BULK_BYTES)
                .ok_or_else(|| msg::REPLY_BULK_TOO_LARGE.to_string())?;
            let mut buf = vec![0u8; len + 2];
            reader
                .read_exact(&mut buf)
                .map_err(|e| msg::read_bulk_error(&e))?;
            if &buf[len..] != b"\r\n" {
                return Err(msg::REPLY_BULK_MISSING_CRLF.into());
            }
            buf.truncate(len);
            Ok(RedisReply::Bulk(Some(buf)))
        }
        '*' => {
            let len: i64 = rest
                .parse()
                .map_err(|_| msg::REPLY_ARRAY_LEN_INVALID.to_string())?;
            if len < 0 {
                return Ok(RedisReply::Array(None));
            }
            let len = usize::try_from(len)
                .ok()
                .filter(|n| *n <= MAX_ARRAY_LEN)
                .ok_or_else(|| msg::REPLY_ARRAY_TOO_LARGE.to_string())?;
            let mut items = Vec::with_capacity(len);
            for _ in 0..len {
                items.push(read_reply(reader, depth + 1)?);
            }
            Ok(RedisReply::Array(Some(items)))
        }
        other => Err(msg::reply_unknown_prefix(other)),
    }
}

fn read_line<R: BufRead>(reader: &mut R) -> Result<String, RedisFailure> {
    let mut line = Vec::new();
    loop {
        let remaining = (MAX_LINE_BYTES + 1).saturating_sub(line.len()) as u64;
        if remaining == 0 {
            return Err(msg::REPLY_LINE_TOO_LONG.into());
        }
        let n = reader
            .by_ref()
            .take(remaining)
            .read_until(b'\n', &mut line)
            .map_err(|e| msg::read_error(&e))?;
        if n == 0 {
            return Err(msg::CONNECTION_CLOSED.into());
        }
        if line.len() > MAX_LINE_BYTES {
            return Err(msg::REPLY_LINE_TOO_LONG.into());
        }
        if line.ends_with(b"\r\n") {
            line.truncate(line.len() - 2);
            return String::from_utf8(line).map_err(|_| msg::REPLY_LINE_UTF8.into());
        }
    }
}

const MAX_IDLE_CONNS: usize = 8;

/// Cloneable synchronous Redis client backed by a small bounded idle pool so
/// concurrent requests do not serialize socket I/O behind one mutex.
#[derive(Clone)]
pub struct RedisClient {
    endpoint: Endpoint,
    idle: Arc<Mutex<Vec<RedisConn>>>,
    /// Short circuit-breaker window after a transport failure so optional
    /// Redis degradation never stalls every auth request on reconnect timeouts.
    down_until: Arc<Mutex<Option<Instant>>>,
    /// Rate-limits "connected but unusable" server-error warnings (ACL, wrong
    /// type, cluster slot errors) to once per minute per client.
    last_command_error_log: Arc<Mutex<Option<Instant>>>,
    prefix: String,
}

impl fmt::Debug for RedisClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RedisClient")
            .field("endpoint", &self.endpoint)
            .field("prefix", &self.prefix)
            .finish()
    }
}

impl RedisClient {
    /// Connect and verify with `PING`; boot fails fast when a configured Redis
    /// endpoint is unreachable.
    pub fn connect(settings: &RedisSettings) -> Result<Self, StoreError> {
        let endpoint = parse_endpoint(&settings.url).map_err(StoreError::Load)?;
        let client = Self {
            endpoint,
            idle: Arc::new(Mutex::new(Vec::new())),
            down_until: Arc::new(Mutex::new(None)),
            last_command_error_log: Arc::new(Mutex::new(None)),
            prefix: settings.prefix.clone(),
        };
        client
            .ping()
            .map_err(|e| StoreError::Load(msg::connect_failed(&e)))?;
        Ok(client)
    }

    /// Test seam: a client pointing at a closed loopback port, constructed
    /// without boot-time PING so runtime fallback behavior can be exercised.
    #[cfg(test)]
    pub(crate) fn disconnected_for_test(prefix: &str) -> Self {
        Self {
            endpoint: Endpoint {
                host: "127.0.0.1".into(),
                port: 1,
                username: None,
                password: None,
                db: 0,
            },
            idle: Arc::new(Mutex::new(Vec::new())),
            down_until: Arc::new(Mutex::new(None)),
            last_command_error_log: Arc::new(Mutex::new(None)),
            prefix: format!("{prefix}:"),
        }
    }

    pub fn prefix(&self) -> &str {
        &self.prefix
    }

    pub fn key(&self, suffix: &str) -> String {
        format!("{}{}", self.prefix, suffix)
    }

    fn mark_down(&self, cause: &str) {
        let mut down = self
            .down_until
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let was_open = down.is_some_and(|until| Instant::now() < until);
        *down = Some(Instant::now() + Duration::from_secs(5));
        if !was_open {
            tracing::warn!(
                err = cause,
                "redis unavailable; circuit open for 5s and fallbacks active"
            );
        }
    }

    fn mark_up(&self) {
        let mut down = self
            .down_until
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let was_down = down.is_some();
        *down = None;
        if was_down {
            tracing::info!("redis connection restored; circuit closed");
        }
    }

    /// Warn once per minute when Redis is reachable but rejects commands, so
    /// a persistently misconfigured/cache-broken deployment is diagnosable
    /// without flooding logs on every auth request.
    fn note_command_error(&self, err: &str) {
        let mut last = self
            .last_command_error_log
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let now = Instant::now();
        let should_log = last
            .map(|at| now.duration_since(at) >= Duration::from_secs(60))
            .unwrap_or(true);
        if should_log {
            *last = Some(now);
            tracing::warn!(
                err,
                "redis command error; cache/rate-limit operations degraded"
            );
        }
    }

    fn is_circuit_open(&self) -> bool {
        let down = self
            .down_until
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        down.map(|until| Instant::now() < until).unwrap_or(false)
    }

    fn request(&self, args: &[&str]) -> Result<RedisReply, StoreError> {
        let run = || self.request_blocking(args);
        match tokio::runtime::Handle::try_current() {
            Ok(handle) if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread => {
                tokio::task::block_in_place(run)
            }
            _ => run(),
        }
    }

    fn request_blocking(&self, args: &[&str]) -> Result<RedisReply, StoreError> {
        if self.is_circuit_open() {
            return Err(StoreError::Db(msg::TEMPORARILY_UNAVAILABLE.into()));
        }
        for attempt in 0..2 {
            let mut conn = {
                let mut pool = self
                    .idle
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                pool.pop()
            };
            if conn.is_none() {
                if self.is_circuit_open() {
                    return Err(StoreError::Db(msg::TEMPORARILY_UNAVAILABLE.into()));
                }
                match RedisConn::connect(&self.endpoint) {
                    Ok(fresh) => conn = Some(fresh),
                    Err(err) => {
                        self.mark_down(&err);
                        return Err(StoreError::Db(msg::client_connect_error(&err)));
                    }
                }
            }
            let mut conn = conn.expect("connected");
            match conn.command(args) {
                Ok(RedisReply::Error(err)) => {
                    self.return_conn(conn);
                    self.mark_up();
                    self.note_command_error(&err);
                    return Err(StoreError::Db(msg::client_error(&err)));
                }
                Ok(reply) => {
                    self.return_conn(conn);
                    self.mark_up();
                    return Ok(reply);
                }
                Err(err) if attempt == 0 => {
                    let _ = err; // drop broken socket and retry once on a fresh connection
                }
                Err(err) => {
                    self.mark_down(&err);
                    return Err(StoreError::Db(msg::client_request_error(&err)));
                }
            }
        }
        self.mark_down(msg::REQUEST_FAILED_AFTER_RECONNECT);
        Err(StoreError::Db(msg::REQUEST_FAILED_AFTER_RECONNECT.into()))
    }

    fn return_conn(&self, conn: RedisConn) {
        let mut pool = self
            .idle
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if pool.len() < MAX_IDLE_CONNS {
            pool.push(conn);
        }
    }

    pub fn ping(&self) -> Result<(), StoreError> {
        match self.request(&["PING"])? {
            RedisReply::Simple(text) if text == "PONG" => Ok(()),
            other => Err(StoreError::Db(msg::op_unexpected_reply_prefixed(
                "PING", &other,
            ))),
        }
    }

    pub fn get(&self, key: &str) -> Result<Option<Vec<u8>>, StoreError> {
        match self.request(&["GET", key])? {
            RedisReply::Bulk(bytes) => Ok(bytes),
            other => Err(StoreError::Db(msg::op_unexpected_reply_prefixed(
                "GET", &other,
            ))),
        }
    }

    pub fn incr(&self, key: &str) -> Result<i64, StoreError> {
        match self.request(&["INCR", key])? {
            RedisReply::Int(value) => Ok(value),
            other => Err(StoreError::Db(msg::op_unexpected_reply_prefixed(
                "INCR", &other,
            ))),
        }
    }

    /// Atomically store a signed session-cache payload and its per-user
    /// invalidation index entry so a partial failure cannot strand an index.
    #[allow(clippy::too_many_arguments)]
    pub fn session_cache_set(
        &self,
        session_key: &str,
        user_key: &str,
        hash_epoch_key: &str,
        user_epoch_key: &str,
        hash: &str,
        value: &str,
        ttl_ms: u64,
        expected_key_epoch: &str,
        expected_user_epoch: &str,
    ) -> Result<(), StoreError> {
        let ttl = ttl_ms.max(1).to_string();
        let stored = self.eval_i64(
            SESSION_CACHE_SET_SCRIPT,
            &[session_key, user_key, hash_epoch_key, user_epoch_key],
            &[value, &ttl, hash, expected_key_epoch, expected_user_epoch],
        )?;
        if stored != 1 {
            tracing::debug!("redis session cache write skipped (epoch changed concurrently)");
        }
        Ok(())
    }

    /// Clear every session-cache key under this client's prefix (startup
    /// reconciliation so a revocation whose Redis invalidation failed cannot
    /// be resurrected after a process restart once Redis recovers).
    pub fn clear_session_cache(&self) -> Result<u64, StoreError> {
        let prefix = glob_escape(&self.key("session"));
        let pattern = format!("{prefix}*");
        let reply = self.eval_reply(CLEAR_SESSION_CACHE_SCRIPT, &[], &[&pattern])?;
        match reply {
            RedisReply::Int(n) => Ok(n.max(0) as u64),
            other => Err(StoreError::Db(msg::op_unexpected_reply_prefixed(
                "clear_session_cache",
                &other,
            ))),
        }
    }

    /// Combined session-cache fetch: entry bytes + per-hash epoch + per-user
    /// epoch in one round trip. Missing or unparseable entries yield `None`
    /// or an empty user epoch (signature verification still gates trust).
    #[allow(clippy::type_complexity)]
    pub fn session_cache_get(
        &self,
        session_key: &str,
        hash_epoch_key: &str,
        user_epoch_prefix: &str,
    ) -> Result<Option<(Vec<u8>, String, String)>, StoreError> {
        match self.request(&[
            "EVAL",
            SESSION_CACHE_GET_SCRIPT,
            "2",
            session_key,
            hash_epoch_key,
            user_epoch_prefix,
        ])? {
            RedisReply::Array(Some(items)) if items.len() == 3 => {
                let mut parts = items.into_iter();
                let Some(RedisReply::Bulk(Some(raw))) = parts.next() else {
                    return Ok(None);
                };
                let Some(RedisReply::Bulk(Some(ke))) = parts.next() else {
                    return Ok(None);
                };
                let Some(RedisReply::Bulk(Some(ue))) = parts.next() else {
                    return Ok(None);
                };
                Ok(Some((
                    raw,
                    String::from_utf8_lossy(&ke).into_owned(),
                    String::from_utf8_lossy(&ue).into_owned(),
                )))
            }
            RedisReply::Array(None) | RedisReply::Array(Some(_)) => Ok(None),
            other => Err(StoreError::Db(msg::op_unexpected_reply_prefixed(
                "session_cache_get",
                &other,
            ))),
        }
    }

    pub fn session_cache_epochs(
        &self,
        hash_epoch_key: &str,
        user_epoch_key: &str,
    ) -> Result<(String, String), StoreError> {
        match self.eval_reply(
            SESSION_EPOCHS_SCRIPT,
            &[hash_epoch_key, user_epoch_key],
            &[],
        )? {
            RedisReply::Array(Some(items)) if items.len() == 2 => {
                let mut parts = items.into_iter();
                let (Some(RedisReply::Bulk(Some(ke))), Some(RedisReply::Bulk(Some(ue)))) =
                    (parts.next(), parts.next())
                else {
                    return Err(StoreError::Db(msg::SESSION_CACHE_EPOCHS_MALFORMED.into()));
                };
                Ok((
                    String::from_utf8_lossy(&ke).into_owned(),
                    String::from_utf8_lossy(&ue).into_owned(),
                ))
            }
            other => Err(StoreError::Db(msg::op_unexpected_reply_prefixed(
                "session_cache_epochs",
                &other,
            ))),
        }
    }

    /// Atomically bump the per-session epoch, bound its TTL, and delete the
    /// cached entry so a missed delete still invalidates the old envelope.
    pub fn evict_session_cache(
        &self,
        epoch_key: &str,
        session_key: &str,
        ttl_ms: u64,
    ) -> Result<(), StoreError> {
        let ttl = ttl_ms.max(1).to_string();
        let reply = self.eval_reply(
            SESSION_REMOVE_SCRIPT,
            &[epoch_key, session_key],
            &["", &ttl],
        )?;
        match reply {
            RedisReply::Int(_) => Ok(()),
            other => Err(StoreError::Db(msg::op_unexpected_reply_prefixed(
                "evict_session_cache",
                &other,
            ))),
        }
    }

    /// Atomically bump the per-user epoch and evict that user's cached
    /// sessions through their invalidation index.
    pub fn invalidate_user_cache(
        &self,
        user_epoch_key: &str,
        user_index_key: &str,
        session_key_prefix: &str,
        ttl_ms: u64,
    ) -> Result<i64, StoreError> {
        let ttl = ttl_ms.max(1).to_string();
        let reply = self.eval_reply(
            USER_INVALIDATE_SCRIPT,
            &[user_epoch_key, user_index_key],
            &[session_key_prefix, &ttl],
        )?;
        match reply {
            RedisReply::Int(epoch) => Ok(epoch),
            other => Err(StoreError::Db(msg::op_unexpected_reply_prefixed(
                "invalidate_user_cache",
                &other,
            ))),
        }
    }

    fn eval_reply(
        &self,
        script: &str,
        keys: &[&str],
        argv: &[&str],
    ) -> Result<RedisReply, StoreError> {
        let numkeys = keys.len().to_string();
        let mut args: Vec<&str> = Vec::with_capacity(keys.len() + argv.len() + 3);
        args.push("EVAL");
        args.push(script);
        args.push(&numkeys);
        args.extend_from_slice(keys);
        args.extend_from_slice(argv);
        self.request(&args)
    }

    pub fn set_px(&self, key: &str, value: &str, ttl_ms: u64) -> Result<(), StoreError> {
        let ttl = ttl_ms.max(1).to_string();
        let reply = self.request(&["SET", key, value, "PX", &ttl])?;
        expect_redis_ok(reply, "SET")
    }

    pub fn del(&self, key: &str) -> Result<(), StoreError> {
        self.request(&["DEL", key])?;
        Ok(())
    }

    pub fn del_many(&self, keys: &[String]) -> Result<(), StoreError> {
        if keys.is_empty() {
            return Ok(());
        }
        let mut args: Vec<&str> = Vec::with_capacity(keys.len() + 1);
        args.push("DEL");
        for key in keys {
            args.push(key.as_str());
        }
        self.request(&args)?;
        Ok(())
    }

    pub fn sadd(&self, key: &str, member: &str) -> Result<(), StoreError> {
        let reply = self.request(&["SADD", key, member])?;
        match reply {
            RedisReply::Int(_) => Ok(()),
            RedisReply::Simple(_) => Ok(()),
            other => Err(StoreError::Db(msg::op_unexpected_reply_prefixed(
                "SADD", &other,
            ))),
        }
    }

    pub fn smembers(&self, key: &str) -> Result<Vec<String>, StoreError> {
        match self.request(&["SMEMBERS", key])? {
            RedisReply::Array(Some(items)) => items
                .into_iter()
                .map(|item| match item {
                    RedisReply::Bulk(Some(bytes)) => String::from_utf8(bytes)
                        .map_err(|_| StoreError::Db(msg::SMEMBERS_NON_UTF8.into())),
                    other => Err(StoreError::Db(msg::smembers_unexpected_item(&other))),
                })
                .collect(),
            RedisReply::Array(None) => Ok(Vec::new()),
            other => Err(StoreError::Db(msg::op_unexpected_reply_prefixed(
                "SMEMBERS", &other,
            ))),
        }
    }

    pub fn pexpire(&self, key: &str, ttl_ms: u64) -> Result<(), StoreError> {
        let ttl = ttl_ms.max(1).to_string();
        self.request(&["PEXPIRE", key, &ttl])?;
        Ok(())
    }

    pub fn srem(&self, key: &str, member: &str) -> Result<(), StoreError> {
        self.request(&["SREM", key, member])?;
        Ok(())
    }

    fn eval_i64(&self, script: &str, keys: &[&str], argv: &[&str]) -> Result<i64, StoreError> {
        match self.eval_reply(script, keys, argv)? {
            RedisReply::Int(value) => Ok(value),
            other => Err(StoreError::Db(msg::op_unexpected_reply_prefixed(
                "EVAL", &other,
            ))),
        }
    }

    /// Atomic sliding-window allow/deny shared across instances.
    #[allow(clippy::too_many_arguments)]
    pub fn sliding_window_allow(
        &self,
        key: &str,
        now_ms: u64,
        window_ms: u64,
        cap: usize,
        member: &str,
    ) -> Result<bool, StoreError> {
        let now = now_ms.to_string();
        let window = window_ms.to_string();
        let cap = cap.to_string();
        let allowed = self.eval_i64(
            SLIDING_WINDOW_SCRIPT,
            &[key],
            &[&now, &window, &cap, member],
        )?;
        Ok(allowed != 0)
    }
}

fn expect_redis_ok(reply: RedisReply, op: &str) -> Result<(), StoreError> {
    match reply {
        RedisReply::Simple(text) if text == "OK" => Ok(()),
        RedisReply::Error(err) => Err(StoreError::Db(msg::op_error_prefixed(op, &err))),
        other => Err(StoreError::Db(msg::op_unexpected_reply_prefixed(
            op, &other,
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn resp2_replies_parse_simple_error_int_bulk_null_array() {
        let mut cursor = Cursor::new(
            b"+OK\r\n-ERR nope\r\n:42\r\n$5\r\nhello\r\n$-1\r\n*2\r\n$1\r\na\r\n:3\r\n".to_vec(),
        );
        assert_eq!(
            read_reply(&mut cursor, 0).unwrap(),
            RedisReply::Simple("OK".into())
        );
        assert_eq!(
            read_reply(&mut cursor, 0).unwrap(),
            RedisReply::Error("ERR nope".into())
        );
        assert_eq!(read_reply(&mut cursor, 0).unwrap(), RedisReply::Int(42));
        assert_eq!(
            read_reply(&mut cursor, 0).unwrap(),
            RedisReply::Bulk(Some(b"hello".to_vec()))
        );
        assert_eq!(read_reply(&mut cursor, 0).unwrap(), RedisReply::Bulk(None));
        assert_eq!(
            read_reply(&mut cursor, 0).unwrap(),
            RedisReply::Array(Some(vec![
                RedisReply::Bulk(Some(b"a".to_vec())),
                RedisReply::Int(3)
            ]))
        );
    }

    #[test]
    fn redis_settings_validate_scheme_prefix_and_redact_debug() {
        let settings = RedisSettings::parse("redis://:s3cr%40t@127.0.0.1:6379/2", "deck").unwrap();
        assert_eq!(settings.prefix, "deck:");
        let debug = format!("{settings:?}");
        assert!(!debug.contains("s3cr"), "{debug}");
        assert!(!debug.contains("@"), "{debug}");
        assert!(RedisSettings::parse("rediss://token@host:6379", "").is_err());
        assert!(RedisSettings::parse("redis://host/notadb", "").is_err());
        let endpoint = parse_endpoint(&settings.url).unwrap();
        assert_eq!(endpoint.port, 6379);
        assert_eq!(endpoint.db, 2);
        assert_eq!(endpoint.password.as_deref(), Some("s3cr@t"));
    }

    #[test]
    fn redis_settings_reject_query_fragment_and_redact_them() {
        assert!(RedisSettings::parse("redis://127.0.0.1:6379/0?ssl=true", "p").is_err());
        assert!(RedisSettings::parse("redis://127.0.0.1:6379/0#frag", "p").is_err());
        assert!(RedisSettings::parse("rediss://cache.example:6379/0", "p").is_err());
        let settings = RedisSettings::parse("redis://127.0.0.1:6379/0", "p").unwrap();
        assert_eq!(settings.prefix, "p:");
        let settings2 = RedisSettings::parse("redis://127.0.0.1:6379/0", "p:").unwrap();
        assert_eq!(settings2.prefix, "p:");
        let redacted = redact_redis_url("redis://user:secret@cache.internal:6379/0?token=abc#frag");
        assert!(!redacted.contains("secret"));
        assert!(!redacted.contains("token"));
        assert!(!redacted.contains("frag"));
    }

    #[test]
    fn redis_url_redaction_hides_credentials() {
        let text = redact_redis_url("redis://user:secret@cache.internal:6379/0");
        assert!(!text.contains("secret"));
        assert!(!text.contains("user"));
        assert!(text.contains("cache.internal"));
    }
}
