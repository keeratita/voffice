//! Non-blocking async RESP2 Redis/Valkey client with TLS (`rediss://`) and
//! Pub/Sub support built directly on `tokio` + `tokio-rustls` + `webpki-roots`
//! (zero new external crate dependencies).
//!
//! Used by `RedisEventBus`, `RedisWhisperInbox`, and async WS revocation
//! checks without calling `block_in_place` or holding synchronous sockets.

use std::fmt;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use tokio::io::{
    AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader,
    ReadBuf,
};
use tokio::net::TcpStream;
use tokio::sync::Mutex;
use tokio_rustls::rustls::pki_types::ServerName;
use tokio_rustls::rustls::{ClientConfig, RootCertStore};
use tokio_rustls::TlsConnector;

use crate::app::redis::{redact_redis_url, RedisReply};
use crate::messages::redis as msg;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const IO_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_LINE_BYTES: usize = 64 * 1024;
const MAX_BULK_BYTES: usize = 8 * 1024 * 1024;
const MAX_ARRAY_LEN: usize = 4096;
const MAX_DEPTH: usize = 16;
const MAX_IDLE_CONNS: usize = 8;

/// Async Redis settings supporting both plaintext `redis://` and TLS `rediss://`.
#[derive(Clone)]
pub struct AsyncRedisSettings {
    pub url: String,
    pub prefix: String,
    pub tls: bool,
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
    pub db: i64,
}

impl fmt::Debug for AsyncRedisSettings {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AsyncRedisSettings")
            .field("url", &redact_redis_url(&self.url))
            .field("prefix", &self.prefix)
            .field("tls", &self.tls)
            .finish()
    }
}

impl AsyncRedisSettings {
    pub fn parse(url: &str, prefix: &str) -> Result<Self, String> {
        let trimmed = url.trim();
        if trimmed.is_empty() {
            return Err(msg::URL_EMPTY.into());
        }
        let parsed = url::Url::parse(trimmed).map_err(|_| msg::URL_INVALID.to_string())?;
        let tls = match parsed.scheme() {
            "redis" => false,
            "rediss" => true,
            other => return Err(msg::url_scheme_unsupported(other)),
        };
        let host = parsed
            .host_str()
            .filter(|h| !h.is_empty())
            .ok_or_else(|| msg::URL_NEEDS_HOST.to_string())?
            .to_string();
        let port = parsed.port().unwrap_or(if tls { 6380 } else { 6379 });
        if port == 0 {
            return Err(msg::PORT_ZERO.into());
        }
        if parsed.query().is_some() || parsed.fragment().is_some() {
            return Err(msg::URL_QUERY_OR_FRAGMENT.into());
        }
        let path = parsed.path().trim_matches('/');
        let db = if path.is_empty() {
            0
        } else {
            path.parse::<i64>()
                .map_err(|_| msg::URL_DB_PATH_INVALID.to_string())?
        };
        if db < 0 {
            return Err(msg::DB_PATH_NEGATIVE.into());
        }
        let username = if parsed.username().is_empty() {
            None
        } else {
            Some(parsed.username().to_string())
        };
        let password = parsed.password().map(ToString::to_string);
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
            url: trimmed.to_string(),
            prefix,
            tls,
            host,
            port,
            username,
            password,
            db,
        })
    }
}

enum RedisStream {
    Plain(TcpStream),
    Tls(Box<tokio_rustls::client::TlsStream<TcpStream>>),
}

impl AsyncRead for RedisStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        match &mut *self {
            Self::Plain(s) => Pin::new(s).poll_read(cx, buf),
            Self::Tls(s) => Pin::new(s).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for RedisStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        match &mut *self {
            Self::Plain(s) => Pin::new(s).poll_write(cx, buf),
            Self::Tls(s) => Pin::new(s).poll_write(cx, buf),
        }
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match &mut *self {
            Self::Plain(s) => Pin::new(s).poll_flush(cx),
            Self::Tls(s) => Pin::new(s).poll_flush(cx),
        }
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match &mut *self {
            Self::Plain(s) => Pin::new(s).poll_shutdown(cx),
            Self::Tls(s) => Pin::new(s).poll_shutdown(cx),
        }
    }
}

struct AsyncConn {
    reader: BufReader<RedisStream>,
}

#[allow(deprecated)]
fn tls_connector() -> Result<TlsConnector, String> {
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let cfg = ClientConfig::builder_with_provider(Arc::new(
        tokio_rustls::rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .map_err(|e| msg::client_connect_error(&e.to_string()))?
    .with_root_certificates(roots)
    .with_no_client_auth();
    Ok(TlsConnector::from(Arc::new(cfg)))
}

async fn connect_raw(settings: &AsyncRedisSettings) -> Result<AsyncConn, String> {
    let addr = format!("{}:{}", settings.host, settings.port);
    let tcp = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(&addr))
        .await
        .map_err(|_| msg::connect_timeout(&addr))?
        .map_err(|e| msg::connect_addr_error(&addr, &e))?;
    let _ = tcp.set_nodelay(true);
    let stream = if settings.tls {
        let connector = tls_connector()?;
        let server_name = ServerName::try_from(settings.host.clone())
            .map_err(|_| msg::URL_INVALID.to_string())?;
        let tls_stream = tokio::time::timeout(CONNECT_TIMEOUT, connector.connect(server_name, tcp))
            .await
            .map_err(|_| msg::connect_timeout(&addr))?
            .map_err(|e| msg::client_connect_error(&e.to_string()))?;
        RedisStream::Tls(Box::new(tls_stream))
    } else {
        RedisStream::Plain(tcp)
    };
    let mut conn = AsyncConn {
        reader: BufReader::new(stream),
    };
    if let Some(password) = &settings.password {
        let reply = match &settings.username {
            Some(user) => conn.command(&["AUTH", user, password]).await?,
            None => conn.command(&["AUTH", password]).await?,
        };
        expect_ok(reply, "AUTH")?;
    }
    if settings.db != 0 {
        let db_text = settings.db.to_string();
        let reply = conn.command(&["SELECT", &db_text]).await?;
        expect_ok(reply, "SELECT")?;
    }
    Ok(conn)
}

impl AsyncConn {
    async fn write_command(&mut self, args: &[&str]) -> Result<(), String> {
        let mut buf = Vec::with_capacity(64);
        buf.extend_from_slice(format!("*{}\r\n", args.len()).as_bytes());
        for arg in args {
            buf.extend_from_slice(format!("${}\r\n", arg.len()).as_bytes());
            buf.extend_from_slice(arg.as_bytes());
            buf.extend_from_slice(b"\r\n");
        }
        let inner = self.reader.get_mut();
        tokio::time::timeout(IO_TIMEOUT, async {
            inner.write_all(&buf).await?;
            inner.flush().await
        })
        .await
        .map_err(|_| msg::TEMPORARILY_UNAVAILABLE.to_string())?
        .map_err(|e| msg::write_error(&e))
    }

    async fn command(&mut self, args: &[&str]) -> Result<RedisReply, String> {
        self.write_command(args).await?;
        tokio::time::timeout(IO_TIMEOUT, read_reply_async(&mut self.reader, 0))
            .await
            .map_err(|_| msg::TEMPORARILY_UNAVAILABLE.to_string())?
    }
}

fn expect_ok(reply: RedisReply, op: &str) -> Result<(), String> {
    match reply {
        RedisReply::Simple(s) if s == "OK" => Ok(()),
        RedisReply::Error(e) => Err(msg::op_error(op, &e)),
        other => Err(msg::op_unexpected_reply(op, &other)),
    }
}

async fn read_line_async<R: AsyncBufRead + Unpin>(reader: &mut R) -> Result<String, String> {
    let mut line = Vec::new();
    loop {
        let remaining = (MAX_LINE_BYTES + 1).saturating_sub(line.len()) as u64;
        if remaining == 0 {
            return Err(msg::REPLY_LINE_TOO_LONG.into());
        }
        let n = reader
            .take(remaining)
            .read_until(b'\n', &mut line)
            .await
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

fn read_reply_async<'a, R: AsyncBufRead + Unpin + Send>(
    reader: &'a mut R,
    depth: usize,
) -> Pin<Box<dyn std::future::Future<Output = Result<RedisReply, String>> + Send + 'a>> {
    Box::pin(async move {
        if depth > MAX_DEPTH {
            return Err(msg::REPLY_NESTING_TOO_DEEP.into());
        }
        let line = read_line_async(reader).await?;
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
                    .await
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
                    items.push(read_reply_async(reader, depth + 1).await?);
                }
                Ok(RedisReply::Array(Some(items)))
            }
            other => Err(msg::reply_unknown_prefix(other)),
        }
    })
}

/// Cloneable async Redis/Valkey client with bounded idle connection pool.
#[derive(Clone)]
pub struct AsyncRedisClient {
    settings: Arc<AsyncRedisSettings>,
    idle: Arc<Mutex<Vec<AsyncConn>>>,
}

impl fmt::Debug for AsyncRedisClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AsyncRedisClient")
            .field("settings", &self.settings)
            .finish()
    }
}

impl AsyncRedisClient {
    pub fn new(settings: AsyncRedisSettings) -> Self {
        Self {
            settings: Arc::new(settings),
            idle: Arc::new(Mutex::new(Vec::new())),
        }
    }

    pub fn key(&self, suffix: &str) -> String {
        format!("{}{}", self.settings.prefix, suffix)
    }

    pub async fn connect_and_ping(settings: AsyncRedisSettings) -> Result<Self, String> {
        let client = Self::new(settings);
        client.ping().await?;
        Ok(client)
    }

    async fn request(&self, args: &[&str]) -> Result<RedisReply, String> {
        for attempt in 0..2 {
            let mut conn = { self.idle.lock().await.pop() };
            if conn.is_none() {
                conn = Some(connect_raw(&self.settings).await?);
            }
            let mut conn = conn.expect("connected");
            match conn.command(args).await {
                Ok(reply) => {
                    let mut pool = self.idle.lock().await;
                    if pool.len() < MAX_IDLE_CONNS {
                        pool.push(conn);
                    }
                    return Ok(reply);
                }
                Err(_) if attempt == 0 => continue,
                Err(e) => return Err(e),
            }
        }
        Err(msg::REQUEST_FAILED_AFTER_RECONNECT.into())
    }

    pub async fn ping(&self) -> Result<(), String> {
        match self.request(&["PING"]).await? {
            RedisReply::Simple(s) if s == "PONG" => Ok(()),
            other => Err(msg::op_unexpected_reply("PING", &other)),
        }
    }

    pub async fn publish(&self, channel: &str, payload: &str) -> Result<i64, String> {
        match self.request(&["PUBLISH", channel, payload]).await? {
            RedisReply::Int(n) => Ok(n),
            other => Err(msg::op_unexpected_reply("PUBLISH", &other)),
        }
    }

    pub async fn eval_i64(
        &self,
        script: &str,
        keys: &[&str],
        args: &[&str],
    ) -> Result<i64, String> {
        let num_keys = keys.len().to_string();
        let mut cmd: Vec<&str> = Vec::with_capacity(3 + keys.len() + args.len());
        cmd.push("EVAL");
        cmd.push(script);
        cmd.push(&num_keys);
        cmd.extend_from_slice(keys);
        cmd.extend_from_slice(args);
        match self.request(&cmd).await? {
            RedisReply::Int(n) => Ok(n),
            RedisReply::Error(e) => Err(msg::op_error("EVAL", &e)),
            other => Err(msg::op_unexpected_reply("EVAL", &other)),
        }
    }

    pub async fn eval_bulk_list(
        &self,
        script: &str,
        keys: &[&str],
        args: &[&str],
    ) -> Result<Vec<Vec<u8>>, String> {
        let num_keys = keys.len().to_string();
        let mut cmd: Vec<&str> = Vec::with_capacity(3 + keys.len() + args.len());
        cmd.push("EVAL");
        cmd.push(script);
        cmd.push(&num_keys);
        cmd.extend_from_slice(keys);
        cmd.extend_from_slice(args);
        match self.request(&cmd).await? {
            RedisReply::Array(Some(items)) => {
                let mut out = Vec::with_capacity(items.len());
                for item in items {
                    if let RedisReply::Bulk(Some(bytes)) = item {
                        out.push(bytes);
                    }
                }
                Ok(out)
            }
            RedisReply::Array(None) => Ok(Vec::new()),
            RedisReply::Error(e) => Err(msg::op_error("EVAL", &e)),
            other => Err(msg::op_unexpected_reply("EVAL", &other)),
        }
    }

    /// Open a dedicated Pub/Sub connection and stream messages until disconnect.
    pub async fn subscribe_loop(
        &self,
        channels: &[String],
        mut on_connected: impl FnMut(),
        mut on_message: impl FnMut(&str, &[u8]),
    ) -> Result<(), String> {
        let mut conn = connect_raw(&self.settings).await?;
        let mut cmd: Vec<&str> = Vec::with_capacity(1 + channels.len());
        cmd.push("SUBSCRIBE");
        for ch in channels {
            cmd.push(ch.as_str());
        }
        conn.write_command(&cmd).await?;
        on_connected();
        loop {
            let reply = read_reply_async(&mut conn.reader, 0).await?;
            if let RedisReply::Array(Some(items)) = reply {
                if items.len() == 3 {
                    if let (
                        RedisReply::Bulk(Some(kind)),
                        RedisReply::Bulk(Some(ch)),
                        RedisReply::Bulk(Some(payload)),
                    ) = (&items[0], &items[1], &items[2])
                    {
                        if kind == b"message" {
                            if let Ok(ch_str) = std::str::from_utf8(ch) {
                                on_message(ch_str, payload);
                            }
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_redis_and_rediss_urls() {
        let plain = AsyncRedisSettings::parse("redis://127.0.0.1:6379/2", "vo").unwrap();
        assert!(!plain.tls);
        assert_eq!(plain.port, 6379);
        assert_eq!(plain.db, 2);
        assert_eq!(plain.prefix, "vo:");

        let tls = AsyncRedisSettings::parse("rediss://cache.example.test", "prod:").unwrap();
        assert!(tls.tls);
        assert_eq!(tls.port, 6380);
        assert_eq!(tls.prefix, "prod:");
    }
}
