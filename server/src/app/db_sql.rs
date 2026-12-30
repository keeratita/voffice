//! Runtime-selectable SQL engine: one SQLx `Any` query layer over
//! SQLite, PostgreSQL and MySQL, owned by a dedicated database runtime thread.
//!
//! Writes are serialized through one owning worker thread/transaction so the
//! single-writer invariants of the persistence model (atomic updates, caps,
//! snapshot replacements) keep holding on every backend. Reads use a bounded second pool
//! and may run concurrently. All callers stay synchronous; the engine transfers
//! owned closures to its runtime thread and waits for the result.

use std::any::Any as StdAny;
use std::borrow::Cow;
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::str::FromStr;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::Arc;
use std::time::Duration;

use sqlx::any::{install_default_drivers, AnyArguments, AnyConnectOptions, AnyPoolOptions, AnyRow};
use sqlx::pool::PoolConnection;
use sqlx::{Any, AnyPool, Arguments, AssertSqlSafe, Row, Value};
use tokio::sync::mpsc as tokio_mpsc;

use crate::persistence::StoreError;

pub(super) const SQLITE_DB_FILE: &str = "voffice.sqlite3";
type Pool = AnyPool;
type DbConnection = PoolConnection<Any>;
type JobFuture = Pin<Box<dyn Future<Output = Result<Box<dyn StdAny + Send>, StoreError>> + Send>>;
pub(super) type SetupFuture = Pin<Box<dyn Future<Output = Result<(), StoreError>> + Send>>;
pub(super) type SetupJob = Box<dyn FnOnce(AnyPool, Dialect) -> SetupFuture + Send + 'static>;

/// Supported relational persistence backends.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum DatabaseBackend {
    #[default]
    Sqlite,
    Postgres,
    MySql,
}

impl DatabaseBackend {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sqlite => "sqlite",
            Self::Postgres => "postgres",
            Self::MySql => "mysql",
        }
    }

    /// Parse a backend name from configuration. Accepts common aliases.
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "sqlite" | "sqlite3" => Ok(Self::Sqlite),
            "postgres" | "postgresql" | "pg" => Ok(Self::Postgres),
            "mysql" | "mariadb" => Ok(Self::MySql),
            "" => Err("database backend cannot be empty".into()),
            other => Err(format!(
                "unsupported database backend {other:?} (expected sqlite, postgres, or mysql)"
            )),
        }
    }

    /// Infer a backend from a connection URL scheme (no credentials/query
    /// parsing). Recognizes postgres/postgresql, mysql/mariadb, sqlite.
    pub fn from_url_scheme(raw: &str) -> Option<Self> {
        let scheme = raw.split_once(':').map(|(s, _)| s).unwrap_or("");
        match scheme.to_ascii_lowercase().as_str() {
            "postgres" | "postgresql" => Some(Self::Postgres),
            "mysql" | "mariadb" => Some(Self::MySql),
            "sqlite" => Some(Self::Sqlite),
            _ => None,
        }
    }

    #[allow(dead_code)]
    pub fn dialect(self) -> Dialect {
        match self {
            Self::Sqlite => Dialect::Sqlite,
            Self::Postgres => Dialect::Postgres,
            Self::MySql => Dialect::MySql,
        }
    }
}

impl std::fmt::Display for DatabaseBackend {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// SQL dialect selector used for placeholder rendering and migration scripts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Dialect {
    #[default]
    Sqlite,
    Postgres,
    MySql,
}

impl Dialect {
    /// Render positional `?` placeholders into `$1..$N` for PostgreSQL.
    /// Question marks inside quoted strings/comments are left untouched.
    pub(super) fn render(self, sql: &str) -> Cow<'_, str> {
        if self != Self::Postgres || !sql.contains('?') {
            return Cow::Borrowed(sql);
        }
        let mut out = String::with_capacity(sql.len() + 8);
        let mut chars = sql.chars().peekable();
        let mut next_param: usize = 1;
        let mut state = ScanState::Normal;
        while let Some(ch) = chars.next() {
            match state {
                ScanState::Normal => {
                    if ch == '\'' {
                        state = ScanState::SingleQuote;
                        out.push(ch);
                    } else if ch == '"' {
                        state = ScanState::DoubleQuote;
                        out.push(ch);
                    } else if ch == '-' && chars.peek() == Some(&'-') {
                        state = ScanState::LineComment;
                        out.push(ch);
                    } else if ch == '/' && chars.peek() == Some(&'*') {
                        state = ScanState::BlockComment;
                        out.push(ch);
                    } else if ch == '?' {
                        out.push('$');
                        out.push_str(&next_param.to_string());
                        next_param += 1;
                    } else {
                        out.push(ch);
                    }
                }
                ScanState::SingleQuote => {
                    out.push(ch);
                    if ch == '\'' {
                        if chars.peek() == Some(&'\'') {
                            if let Some(escaped) = chars.next() {
                                out.push(escaped);
                            }
                        } else {
                            state = ScanState::Normal;
                        }
                    }
                }
                ScanState::DoubleQuote => {
                    out.push(ch);
                    if ch == '"' {
                        if chars.peek() == Some(&'"') {
                            if let Some(escaped) = chars.next() {
                                out.push(escaped);
                            }
                        } else {
                            state = ScanState::Normal;
                        }
                    }
                }
                ScanState::LineComment => {
                    out.push(ch);
                    if ch == '\n' {
                        state = ScanState::Normal;
                    }
                }
                ScanState::BlockComment => {
                    out.push(ch);
                    if ch == '*' && chars.peek() == Some(&'/') {
                        if let Some(end) = chars.next() {
                            out.push(end);
                        }
                        state = ScanState::Normal;
                    }
                }
            }
        }
        Cow::Owned(out)
    }
}

enum ScanState {
    Normal,
    SingleQuote,
    DoubleQuote,
    LineComment,
    BlockComment,
}

/// Database connection selector parsed from the environment.
/// `Debug` always redacts credentials and query parameters.
#[derive(Clone)]
pub struct DatabaseSettings {
    pub backend: DatabaseBackend,
    /// Explicit connection URL/path for non-default backends.
    pub url: Option<String>,
}

impl std::fmt::Debug for DatabaseSettings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DatabaseSettings")
            .field("backend", &self.backend)
            .field("source", &self.url.as_deref().map(redact_url))
            .finish()
    }
}

impl DatabaseSettings {
    /// Default embedded SQLite settings (used by tests and local defaults).
    pub fn sqlite_default() -> Self {
        Self {
            backend: DatabaseBackend::Sqlite,
            url: None,
        }
    }

    /// Build an explicit backend settings value for tests/embedders.
    pub fn new(backend: DatabaseBackend, url: Option<String>) -> Self {
        Self { backend, url }
    }

    /// Resolve the effective backend URL. SQLite defaults to
    /// `<DATA_DIR>/voffice.sqlite3` with `mode=rwc&cache=private`.
    pub fn resolve_url(&self, data_dir: &Path) -> Result<String, StoreError> {
        match self.backend {
            DatabaseBackend::Sqlite => resolve_sqlite_url(self.url.as_deref(), data_dir),
            DatabaseBackend::Postgres | DatabaseBackend::MySql => {
                let raw = self
                    .url
                    .as_deref()
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .ok_or_else(|| {
                        StoreError::Load(format!(
                            "backend {} requires VOFFICE_DB_URL",
                            self.backend
                        ))
                    })?;
                Ok(normalize_url_scheme(raw))
            }
        }
    }
}

fn percent_decode_path(raw: &str) -> Result<String, StoreError> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(StoreError::Load(
                    "sqlite URL has invalid percent escape".into(),
                ));
            }
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            let (Some(hi), Some(lo)) = (hi, lo) else {
                return Err(StoreError::Load(
                    "sqlite URL has invalid percent escape".into(),
                ));
            };
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    let text = String::from_utf8(out)
        .map_err(|_| StoreError::Load("sqlite URL path is not UTF-8".into()))?;
    if text.contains('\0') {
        return Err(StoreError::Load("sqlite URL path contains NUL".into()));
    }
    Ok(text)
}

fn resolve_sqlite_url(explicit: Option<&str>, data_dir: &Path) -> Result<String, StoreError> {
    use std::collections::HashMap;
    let explicit = explicit.map(str::trim).filter(|v| !v.is_empty());
    let from_url = explicit.is_some();
    let (path_raw, query_raw) = match explicit {
        Some(raw) => {
            let Some((scheme, after)) = raw.split_once(':') else {
                return Err(StoreError::Load(format!(
                    "sqlite backend URL must start with sqlite:, got {}",
                    redact_url(raw)
                )));
            };
            if !scheme.eq_ignore_ascii_case("sqlite") {
                return Err(StoreError::Load(format!(
                    "sqlite backend URL must start with sqlite:, got {}",
                    redact_url(raw)
                )));
            }
            let rest = after.strip_prefix("//").unwrap_or(after);
            let (path, query) = rest.split_once('?').unwrap_or((rest, ""));
            (path.to_string(), query.to_string())
        }
        None => {
            let path = data_dir.join(SQLITE_DB_FILE);
            let abs = if path.is_absolute() {
                path
            } else {
                std::env::current_dir()
                    .map_err(|e| StoreError::Load(format!("current dir: {e}")))?
                    .join(path)
            };
            (abs.to_string_lossy().into_owned(), String::new())
        }
    };
    let decoded_path = if from_url {
        percent_decode_path(&path_raw)?
    } else {
        path_raw.clone()
    };
    if decoded_path.is_empty() || decoded_path == ":memory:" {
        return Err(StoreError::Load(
            "in-memory SQLite is not supported (persistence needs a file)".into(),
        ));
    }
    let mut opts: HashMap<String, String> = url::form_urlencoded::parse(query_raw.as_bytes())
        .into_owned()
        .collect();
    if opts.get("mode").map(String::as_str) == Some("memory") {
        return Err(StoreError::Load(
            "in-memory SQLite is not supported (persistence needs a file)".into(),
        ));
    }
    opts.entry("mode".into()).or_insert_with(|| "rwc".into());
    opts.entry("cache".into())
        .or_insert_with(|| "private".into());
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    let mut ordered: Vec<(String, String)> = opts.into_iter().collect();
    ordered.sort();
    serializer.extend_pairs(ordered);
    let query = serializer.finish();
    // Build a sqlite:// URL from the (percent-encoded) filesystem path.
    let encoded_path = match url::Url::from_file_path(&decoded_path) {
        Ok(file_url) => file_url
            .as_str()
            .strip_prefix("file:")
            .unwrap_or(&decoded_path)
            .to_string(),
        Err(_) => decoded_path.clone(),
    };
    Ok(format!("sqlite:{encoded_path}?{query}"))
}

fn normalize_url_scheme(raw: &str) -> String {
    if let Some((scheme, rest)) = raw.split_once(':') {
        match scheme.to_ascii_lowercase().as_str() {
            "postgresql" => return format!("postgres:{rest}"),
            "mariadb" => return format!("mysql:{rest}"),
            _ => {}
        }
    }
    raw.to_string()
}

/// Redact credentials and query values from a connection URL for logs/debug.
pub fn redact_url(raw: &str) -> String {
    match url::Url::parse(raw) {
        Ok(mut parsed) => {
            // Hide userinfo (operator identity / secrets) and query values.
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
        Err(_) => "<invalid database url>".into(),
    }
}

/// Typed bind value understood by the dynamic `Any` SQLx driver.
#[derive(Debug, Clone)]
pub(super) enum SqlVal {
    Int(i64),
    Text(String),
    Bytes(Vec<u8>),
    NullInt,
    NullText,
    NullBytes,
}

impl From<i64> for SqlVal {
    fn from(v: i64) -> Self {
        Self::Int(v)
    }
}
impl From<u32> for SqlVal {
    fn from(v: u32) -> Self {
        Self::Int(i64::from(v))
    }
}
impl From<usize> for SqlVal {
    fn from(v: usize) -> Self {
        Self::Int(v as i64)
    }
}
impl From<bool> for SqlVal {
    fn from(v: bool) -> Self {
        Self::Int(i64::from(v))
    }
}
impl From<&str> for SqlVal {
    fn from(v: &str) -> Self {
        Self::Text(v.to_string())
    }
}
impl From<String> for SqlVal {
    fn from(v: String) -> Self {
        Self::Text(v)
    }
}
impl From<&String> for SqlVal {
    fn from(v: &String) -> Self {
        Self::Text(v.clone())
    }
}
impl From<Vec<u8>> for SqlVal {
    fn from(v: Vec<u8>) -> Self {
        Self::Bytes(v)
    }
}
impl From<&[u8]> for SqlVal {
    fn from(v: &[u8]) -> Self {
        Self::Bytes(v.to_vec())
    }
}
impl From<Option<i64>> for SqlVal {
    fn from(v: Option<i64>) -> Self {
        match v {
            Some(n) => Self::Int(n),
            None => Self::NullInt,
        }
    }
}
impl From<Option<String>> for SqlVal {
    fn from(v: Option<String>) -> Self {
        match v {
            Some(s) => Self::Text(s),
            None => Self::NullText,
        }
    }
}
impl From<Option<&str>> for SqlVal {
    fn from(v: Option<&str>) -> Self {
        match v {
            Some(s) => Self::Text(s.to_string()),
            None => Self::NullText,
        }
    }
}
impl From<Option<Vec<u8>>> for SqlVal {
    fn from(v: Option<Vec<u8>>) -> Self {
        match v {
            Some(b) => Self::Bytes(b),
            None => Self::NullBytes,
        }
    }
}

fn build_args(params: &[SqlVal]) -> Result<AnyArguments, StoreError> {
    let mut args = AnyArguments::default();
    for param in params {
        let result = match param {
            SqlVal::Int(v) => args.add(*v),
            SqlVal::Text(v) => args.add(v.clone()),
            SqlVal::Bytes(v) => args.add(v.clone()),
            SqlVal::NullInt => args.add(Option::<i64>::None),
            SqlVal::NullText => args.add(Option::<String>::None),
            SqlVal::NullBytes => args.add(Option::<Vec<u8>>::None),
        };
        result.map_err(|e| StoreError::Db(format!("bind parameter: {e}")))?;
    }
    Ok(args)
}

/// One decoded row from the runtime SQL backend.
pub(super) struct SqlRow {
    row: AnyRow,
}

impl SqlRow {
    fn value(&self, idx: usize) -> Result<&sqlx::any::AnyValue, StoreError> {
        self.row
            .values
            .get(idx)
            .ok_or_else(|| StoreError::Db(format!("row missing column {idx}")))
    }

    fn kind(&self, idx: usize) -> Result<sqlx::any::AnyTypeInfoKind, StoreError> {
        let value = self.value(idx)?;
        Ok(value.type_info().kind())
    }

    pub(super) fn i64(&self, idx: usize) -> Result<i64, StoreError> {
        use sqlx::any::AnyTypeInfoKind as K;
        let value = self.value(idx)?;
        if value.is_null() {
            return Err(StoreError::Db(format!("null integer in column {idx}")));
        }
        match self.kind(idx)? {
            K::Bool => self
                .row
                .try_get::<bool, _>(idx)
                .map(i64::from)
                .map_err(|_| StoreError::Db(format!("invalid integer in column {idx}"))),
            K::SmallInt => self
                .row
                .try_get::<i16, _>(idx)
                .map(i64::from)
                .map_err(|_| StoreError::Db(format!("invalid integer in column {idx}"))),
            K::Integer => self
                .row
                .try_get::<i32, _>(idx)
                .map(i64::from)
                .map_err(|_| StoreError::Db(format!("invalid integer in column {idx}"))),
            K::BigInt => self
                .row
                .try_get::<i64, _>(idx)
                .map_err(|_| StoreError::Db(format!("invalid integer in column {idx}"))),
            K::Text => self
                .text(idx)?
                .parse::<i64>()
                .map_err(|_| StoreError::Db(format!("invalid integer in column {idx}"))),
            _ => Err(StoreError::Db(format!("invalid integer in column {idx}"))),
        }
    }

    pub(super) fn opt_i64(&self, idx: usize) -> Result<Option<i64>, StoreError> {
        if self.value(idx)?.is_null() {
            Ok(None)
        } else {
            Ok(Some(self.i64(idx)?))
        }
    }

    pub(super) fn text(&self, idx: usize) -> Result<String, StoreError> {
        let value = self.value(idx)?;
        if value.is_null() {
            return Err(StoreError::Db(format!("null text in column {idx}")));
        }
        self.row
            .try_get::<String, _>(idx)
            .map_err(|_| StoreError::Db(format!("invalid text in column {idx}")))
    }

    pub(super) fn opt_text(&self, idx: usize) -> Result<Option<String>, StoreError> {
        if self.value(idx)?.is_null() {
            Ok(None)
        } else {
            Ok(Some(self.text(idx)?))
        }
    }

    pub(super) fn bytes(&self, idx: usize) -> Result<Vec<u8>, StoreError> {
        let value = self.value(idx)?;
        if value.is_null() {
            return Err(StoreError::Db(format!("null blob in column {idx}")));
        }
        self.row
            .try_get::<Vec<u8>, _>(idx)
            .or_else(|_| self.text(idx).map(String::into_bytes))
            .map_err(|_| StoreError::Db(format!("invalid blob in column {idx}")))
    }

    pub(super) fn bool(&self, idx: usize) -> Result<bool, StoreError> {
        Ok(self.i64(idx)? != 0)
    }
}

/// One checked-out connection (or transaction session) on the owning runtime.
/// Cloning is safe: statements serialize behind the connection mutex.
#[derive(Clone)]
pub(super) struct SqlSession {
    conn: Arc<tokio::sync::Mutex<Option<DbConnection>>>,
    dialect: Dialect,
}

impl SqlSession {
    fn new(conn: DbConnection, dialect: Dialect) -> Self {
        Self {
            conn: Arc::new(tokio::sync::Mutex::new(Some(conn))),
            dialect,
        }
    }

    pub(super) async fn acquire(pool: Pool, dialect: Dialect) -> Result<Self, StoreError> {
        let conn = pool
            .acquire()
            .await
            .map_err(|e| StoreError::Db(format!("database acquire: {e}")))?;
        Ok(Self::new(conn, dialect))
    }

    async fn lock_conn(
        &self,
    ) -> Result<tokio::sync::MutexGuard<'_, Option<DbConnection>>, StoreError> {
        let guard = self.conn.lock().await;
        if guard.is_none() {
            return Err(StoreError::Db("database connection was discarded".into()));
        }
        Ok(guard)
    }

    pub(super) async fn execute(&self, sql: &str, params: &[SqlVal]) -> Result<u64, StoreError> {
        let args = build_args(params)?;
        let rendered = self.dialect.render(sql);
        let mut guard = self.lock_conn().await?;
        let conn = guard.as_mut().expect("checked above");
        let result = sqlx::query_with(AssertSqlSafe(rendered.as_ref()), args)
            .execute(&mut **conn)
            .await
            .map_err(|e| StoreError::Db(format!("database execute: {e}")))?;
        Ok(result.rows_affected())
    }

    pub(super) async fn fetch_all(
        &self,
        sql: &str,
        params: &[SqlVal],
    ) -> Result<Vec<SqlRow>, StoreError> {
        let args = build_args(params)?;
        let rendered = self.dialect.render(sql);
        let mut guard = self.lock_conn().await?;
        let conn = guard.as_mut().expect("checked above");
        let rows = sqlx::query_with(AssertSqlSafe(rendered.as_ref()), args)
            .fetch_all(&mut **conn)
            .await
            .map_err(|e| StoreError::Db(format!("database query: {e}")))?;
        Ok(rows.into_iter().map(|row| SqlRow { row }).collect())
    }

    pub(super) async fn fetch_optional(
        &self,
        sql: &str,
        params: &[SqlVal],
    ) -> Result<Option<SqlRow>, StoreError> {
        let args = build_args(params)?;
        let rendered = self.dialect.render(sql);
        let mut guard = self.lock_conn().await?;
        let conn = guard.as_mut().expect("checked above");
        let row = sqlx::query_with(AssertSqlSafe(rendered.as_ref()), args)
            .fetch_optional(&mut **conn)
            .await
            .map_err(|e| StoreError::Db(format!("database query: {e}")))?;
        Ok(row.map(|row| SqlRow { row }))
    }

    pub(super) async fn execute_raw(&self, sql: &str) -> Result<(), StoreError> {
        let mut guard = self.lock_conn().await?;
        let conn = guard.as_mut().expect("checked above");
        sqlx::raw_sql(AssertSqlSafe(sql))
            .execute(&mut **conn)
            .await
            .map_err(|e| StoreError::Db(format!("database execute: {e}")))?;
        Ok(())
    }

    pub(super) async fn begin(&self) -> Result<(), StoreError> {
        self.execute_raw("BEGIN").await
    }

    pub(super) async fn commit(&self) -> Result<(), StoreError> {
        self.execute_raw("COMMIT").await
    }

    pub(super) async fn rollback(&self) -> Result<(), StoreError> {
        self.execute_raw("ROLLBACK").await
    }

    /// Take and close the underlying connection so a poisoned transaction can
    /// never be returned to the single write pool.
    pub(super) async fn discard(&self) {
        let mut guard = self.conn.lock().await;
        if let Some(conn) = guard.take() {
            if let Err(e) = conn.close().await {
                tracing::warn!(err = %e, "database connection close after rollback failure failed");
            }
        }
    }
}

const JOB_QUEUED: u8 = 0;
const JOB_STARTED: u8 = 1;
const JOB_CANCELLED: u8 = 2;

struct Queued {
    job: Box<dyn FnOnce(AnyPool) -> JobFuture + Send + 'static>,
    done: SyncSender<Result<Box<dyn StdAny + Send>, StoreError>>,
    state: Arc<AtomicU8>,
}

impl Queued {
    async fn execute(self, pool: AnyPool) {
        let result = if self
            .state
            .compare_exchange(JOB_QUEUED, JOB_STARTED, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            Err(StoreError::Db(
                "database operation cancelled before execution".into(),
            ))
        } else {
            (self.job)(pool).await
        };
        let _ = self.done.send(result);
    }
}

/// Cloneable handle to the dedicated database owner runtime.
#[derive(Clone)]
pub(super) struct EngineHandle {
    write_tx: tokio_mpsc::Sender<Queued>,
    read_tx: tokio_mpsc::Sender<Queued>,
    dialect: Dialect,
    backend: DatabaseBackend,
}

impl EngineHandle {
    fn submit<T: Send + 'static>(
        &self,
        is_read: bool,
        job: Box<dyn FnOnce(AnyPool) -> JobFuture + Send + 'static>,
    ) -> Result<T, StoreError> {
        let (done_tx, done_rx) = mpsc::sync_channel(1);
        let state = Arc::new(AtomicU8::new(JOB_QUEUED));
        let queued = Queued {
            job,
            done: done_tx,
            state: state.clone(),
        };
        let sender = if is_read {
            &self.read_tx
        } else {
            &self.write_tx
        };
        sender.try_send(queued).map_err(|e| match e {
            tokio_mpsc::error::TrySendError::Full(_) => {
                StoreError::Db("database queue full; try again shortly".into())
            }
            tokio_mpsc::error::TrySendError::Closed(_) => {
                StoreError::Db("database worker unavailable".into())
            }
        })?;
        let boxed = wait_submit_recv(&done_rx, &state)??;
        boxed
            .downcast::<T>()
            .map(|value| *value)
            .map_err(|_| StoreError::Db("internal result type mismatch".into()))
    }

    fn submit_job<T, F, Fut>(
        &self,
        is_read: bool,
        transactional: bool,
        f: F,
    ) -> Result<T, StoreError>
    where
        T: Send + 'static,
        F: FnOnce(SqlSession) -> Fut + Send + 'static,
        Fut: Future<Output = Result<T, StoreError>> + Send + 'static,
    {
        let dialect = self.dialect;
        let job: Box<dyn FnOnce(AnyPool) -> JobFuture + Send + 'static> = Box::new(move |pool| {
            Box::pin(async move {
                let session = SqlSession::acquire(pool, dialect).await?;
                if !transactional {
                    let value = f(session).await?;
                    return Ok(Box::new(value) as Box<dyn StdAny + Send>);
                }
                session.begin().await?;
                match f(session.clone()).await {
                    Ok(value) => match session.commit().await {
                        Ok(()) => Ok(Box::new(value) as Box<dyn StdAny + Send>),
                        Err(err) => {
                            if session.rollback().await.is_err() {
                                session.discard().await;
                            }
                            Err(err)
                        }
                    },
                    Err(err) => {
                        if session.rollback().await.is_err() {
                            session.discard().await;
                        }
                        Err(err)
                    }
                }
            })
        });
        self.submit(is_read, job)
    }

    pub(super) fn submit_write<T, F, Fut>(&self, f: F) -> Result<T, StoreError>
    where
        T: Send + 'static,
        F: FnOnce(SqlSession) -> Fut + Send + 'static,
        Fut: Future<Output = Result<T, StoreError>> + Send + 'static,
    {
        self.submit_job(false, true, f)
    }

    pub(super) fn submit_write_no_tx<T, F, Fut>(&self, f: F) -> Result<T, StoreError>
    where
        T: Send + 'static,
        F: FnOnce(SqlSession) -> Fut + Send + 'static,
        Fut: Future<Output = Result<T, StoreError>> + Send + 'static,
    {
        self.submit_job(false, false, f)
    }

    pub(super) fn submit_read<T, F, Fut>(&self, f: F) -> Result<T, StoreError>
    where
        T: Send + 'static,
        F: FnOnce(SqlSession) -> Fut + Send + 'static,
        Fut: Future<Output = Result<T, StoreError>> + Send + 'static,
    {
        self.submit_job(true, false, f)
    }

    pub(super) fn backend(&self) -> DatabaseBackend {
        self.backend
    }
}

/// Bounded wait for owner-runtime startup (connect + migrations/import) so a
/// stalled backend cannot hang boot indefinitely without an error.
pub(super) fn wait_recv<T>(rx: &Receiver<T>) -> Result<T, StoreError> {
    let wait = || {
        rx.recv_timeout(Duration::from_secs(120))
            .map_err(|e| match e {
                mpsc::RecvTimeoutError::Timeout => {
                    StoreError::Load("database startup timed out".into())
                }
                mpsc::RecvTimeoutError::Disconnected => {
                    StoreError::Load("database worker stopped during startup".into())
                }
            })
    };
    match tokio::runtime::Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread => {
            tokio::task::block_in_place(wait)
        }
        _ => wait(),
    }
}

/// Bounded wait for an ordinary DB request (30 s) so a stalled backend
/// cannot park callers indefinitely.
fn wait_submit_recv<T>(rx: &Receiver<T>, state: &AtomicU8) -> Result<T, StoreError> {
    let wait = || {
        rx.recv_timeout(Duration::from_secs(30))
            .map_err(|err| match err {
                mpsc::RecvTimeoutError::Timeout => {
                    if state
                        .compare_exchange(
                            JOB_QUEUED,
                            JOB_CANCELLED,
                            Ordering::AcqRel,
                            Ordering::Acquire,
                        )
                        .is_ok()
                    {
                        StoreError::Db(
                            "database queue wait timed out; operation was not executed".into(),
                        )
                    } else {
                        StoreError::Db(
                            "database operation timed out; outcome is indeterminate".into(),
                        )
                    }
                }
                mpsc::RecvTimeoutError::Disconnected => {
                    StoreError::Db("database worker stopped".into())
                }
            })
    };
    match tokio::runtime::Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread => {
            tokio::task::block_in_place(wait)
        }
        _ => wait(),
    }
}

/// Start the owner runtime and return a cloneable handle after pools are
/// connected, migrations/import ran successfully, and the executor is ready.
pub(super) fn start_engine(
    url: String,
    backend: DatabaseBackend,
    dialect: Dialect,
    read_pool_size: usize,
    setup: SetupJob,
) -> Result<EngineHandle, StoreError> {
    let (write_tx, write_rx) = tokio_mpsc::channel::<Queued>(256);
    let (read_tx, mut read_rx) = tokio_mpsc::channel::<Queued>(1024);
    let (init_tx, init_rx) = mpsc::sync_channel::<Result<(), StoreError>>(1);

    std::thread::Builder::new()
        .name("voffice-db".into())
        .spawn(move || {
            let runtime = match tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            {
                Ok(runtime) => runtime,
                Err(err) => {
                    let _ = init_tx.send(Err(StoreError::Load(format!("database runtime: {err}"))));
                    return;
                }
            };
            runtime.block_on(async move {
                install_default_drivers();
                let established = connect_pools(&url, backend, dialect, read_pool_size).await;
                let (write_pool, read_pool) = match established {
                    Ok(pools) => pools,
                    Err(err) => {
                        let _ = init_tx.send(Err(err));
                        return;
                    }
                };
                if let Err(err) = setup(write_pool.clone(), dialect).await {
                    let _ = init_tx.send(Err(err));
                    return;
                }
                if init_tx.send(Ok(())).is_err() {
                    return;
                }
                // Keep write serialization in its own task so read dispatch
                // continues while a write/backup transaction is in flight.
                let writer_pool = write_pool.clone();
                let writer_task = tokio::spawn(async move {
                    let mut write_rx = write_rx;
                    while let Some(queued) = write_rx.recv().await {
                        queued.execute(writer_pool.clone()).await;
                    }
                });
                while let Some(queued) = read_rx.recv().await {
                    let pool = read_pool.clone();
                    tokio::spawn(async move {
                        queued.execute(pool).await;
                    });
                }
                let _ = writer_task.await;
            });
        })
        .map_err(|e| StoreError::Load(format!("database worker thread: {e}")))?;

    wait_recv(&init_rx)??;
    Ok(EngineHandle {
        write_tx,
        read_tx,
        dialect,
        backend,
    })
}

fn sqlite_pool_options(options: AnyPoolOptions, enabled: bool) -> AnyPoolOptions {
    if !enabled {
        return options;
    }
    // Apply invariants to every new connection (including replacements after
    // discard and all read-pool connections), not just the boot connection.
    options.after_connect(|conn, _meta| {
        Box::pin(async move {
            sqlx::raw_sql(
                "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=10000; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-4000",
            )
            .execute(&mut *conn)
            .await?;
            Ok(())
        })
    })
}

async fn connect_pools(
    url: &str,
    backend: DatabaseBackend,
    dialect: Dialect,
    read_pool_size: usize,
) -> Result<(AnyPool, AnyPool), StoreError> {
    let options = AnyConnectOptions::from_str(url)
        .map_err(|_e| StoreError::Load(format!("{backend} connection URL: {}", redact_url(url))))?;
    let sqlite = dialect == Dialect::Sqlite;
    let write_pool = sqlite_pool_options(
        AnyPoolOptions::new()
            .max_connections(1)
            .acquire_timeout(Duration::from_secs(10)),
        sqlite,
    )
    .connect_with(options.clone())
    .await
    .map_err(|e| StoreError::Load(format!("{backend} connect failed: {e}")))?;
    let read_pool = sqlite_pool_options(
        AnyPoolOptions::new()
            .max_connections(read_pool_size.clamp(1, 16) as u32)
            .acquire_timeout(Duration::from_secs(10)),
        sqlite,
    )
    .connect_with(options)
    .await
    .map_err(|e| StoreError::Load(format!("{backend} read pool connect failed: {e}")))?;
    Ok((write_pool, read_pool))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn postgres_placeholders_number_sequentially_and_skip_literals() {
        let sql = "SELECT * FROM t WHERE a = ? AND b = '?'; -- ?\nAND c = ?";
        let rendered = Dialect::Postgres.render(sql);
        assert_eq!(
            rendered,
            "SELECT * FROM t WHERE a = $1 AND b = '?'; -- ?\nAND c = $2"
        );
        assert_eq!(Dialect::Sqlite.render(sql), Cow::Borrowed(sql));
        assert_eq!(Dialect::MySql.render(sql), Cow::Borrowed(sql));
    }

    #[test]
    fn database_backend_aliases_parse() {
        assert_eq!(
            DatabaseBackend::parse("PostgreSQL").unwrap(),
            DatabaseBackend::Postgres
        );
        assert_eq!(
            DatabaseBackend::parse("mariadb").unwrap(),
            DatabaseBackend::MySql
        );
        assert_eq!(
            DatabaseBackend::parse("sqlite3").unwrap(),
            DatabaseBackend::Sqlite
        );
        assert!(DatabaseBackend::parse("oracle").is_err());
    }

    #[test]
    fn url_schemes_are_normalized_case_insensitively() {
        assert_eq!(
            DatabaseBackend::from_url_scheme("PostgreSQL://u@h/db"),
            Some(DatabaseBackend::Postgres)
        );
        let settings = DatabaseSettings::new(
            DatabaseBackend::Postgres,
            Some("POSTGRESQL://u@h/db".into()),
        );
        let url = settings.resolve_url(std::path::Path::new("/tmp")).unwrap();
        assert!(url.starts_with("postgres://"), "{url}");

        let dir = std::env::temp_dir().join("voffice-db-url-case-test");
        let sqlite = DatabaseSettings::new(
            DatabaseBackend::Sqlite,
            Some(format!(
                "SQLITE://{}?cache=shared",
                dir.join("upper.sqlite3").display()
            )),
        );
        let url = sqlite.resolve_url(&dir).unwrap();
        assert!(url.starts_with("sqlite:"), "{url}");
        assert!(url.contains("upper.sqlite3"), "{url}");
    }

    #[test]
    fn resolve_sqlite_url_handles_encoding_query_options_and_memory() {
        let base = std::env::temp_dir().join(format!(
            "voffice-db-url-encode-{}-{}",
            std::process::id(),
            crate::session::new_id()
        ));
        let path = base.join("space #1 %name.sqlite3");
        let file_url = url::Url::from_file_path(&path).unwrap().to_string();
        let explicit = format!(
            "sqlite://{}?cache=shared",
            file_url.strip_prefix("file://").unwrap()
        );
        let resolved = resolve_sqlite_url(Some(&explicit), &base).unwrap();
        assert!(resolved.starts_with("sqlite:"), "{resolved}");
        assert!(resolved.contains("cache=shared"), "{resolved}");
        assert!(resolved.contains("mode=rwc"), "{resolved}");
        // Opening through the settings resolver creates the decoded path.
        let settings = DatabaseSettings::new(DatabaseBackend::Sqlite, Some(explicit));
        let db = crate::app::db::Db::open_from_settings(
            &base,
            crate::app::db::DbConfig::default(),
            &settings,
        )
        .unwrap();
        assert_eq!(db.backend(), DatabaseBackend::Sqlite);
        assert!(path.is_file(), "decoded path {}", path.display());
        drop(db);
        let _ = std::fs::remove_dir_all(&base);

        let dir = Path::new("/tmp");
        assert!(resolve_sqlite_url(Some("sqlite:///%ZZ"), dir).is_err());
        for memory in [
            "sqlite::memory:",
            "sqlite://:memory:",
            "sqlite:///tmp/x.sqlite3?mode=memory",
            "sqlite://?mode=memory",
        ] {
            let err = resolve_sqlite_url(Some(memory), dir)
                .unwrap_err()
                .to_string();
            assert!(err.contains("in-memory"), "{memory}: {err}");
        }
        // Whitespace-only explicit URL falls back to DATA_DIR without trying
        // to percent-decode it.
        let resolved = resolve_sqlite_url(Some("   "), dir).unwrap();
        assert!(resolved.contains("voffice.sqlite3"), "{resolved}");
    }

    #[test]
    fn redacted_url_hides_credentials_and_query_values() {
        let text = redact_url("postgres://alice:secret@db.example:5432/voffice?sslmode=require");
        assert!(!text.contains("secret"), "{text}");
        assert!(!text.contains("alice"), "{text}");
        assert!(!text.contains("sslmode"), "{text}");
        assert!(text.contains("db.example"), "{text}");
        let frag = redact_url("postgres://u:p@db.example/voffice#secretfrag");
        assert!(!frag.contains("secretfrag"), "{frag}");
        assert_eq!(redact_url("not a url"), "<invalid database url>");
    }

    #[test]
    fn sqlite_settings_resolve_data_dir_default() {
        let dir = std::env::temp_dir().join("voffice-db-url-test");
        let settings = DatabaseSettings::sqlite_default();
        let url = settings.resolve_url(&dir).unwrap();
        assert!(url.starts_with("sqlite://"), "{url}");
        assert!(url.contains("mode=rwc"), "{url}");
        assert!(url.contains(SQLITE_DB_FILE), "{url}");
    }
}
