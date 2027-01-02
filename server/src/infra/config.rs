//! Environment-only configuration. Fail-fast at boot: a missing
//! `VOFFICE_INVITE` refuses to start, naming the missing variable without
//! its value (never log secrets). Accounts + invitation codes are the only
//! admission gate; the dead `VOFFICE_LINK` gate was deleted.

use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::app::redis::RedisSettings;
use crate::db::{
    DatabaseBackend, DatabaseSettings, DbConfig, ATTACHMENT_TOTAL_MAX_BYTES, CHAT_HISTORY_MAX_TOTAL,
};
use crate::messages::config as msg;

#[derive(Debug)]
pub enum ConfigError {
    Missing(String),
    DataDirOverlap(String),
    Invalid(String),
    Io(String),
}

impl std::fmt::Display for ConfigError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Missing(name) => f.write_str(&msg::missing(name)),
            Self::DataDirOverlap(detail) => f.write_str(&msg::data_dir_overlap(detail)),
            Self::Invalid(detail) => f.write_str(&msg::invalid(detail)),
            Self::Io(detail) => f.write_str(detail),
        }
    }
}

impl std::error::Error for ConfigError {}

pub const SESSION_COOKIE: &str = "vo_session";

/// Optional co-located coturn config: STUN is always served;
/// TURN short-lived REST credentials are added only when host+secret are set
/// and the operator kill-switch (`VOFFICE_TURN_DISABLED`) is off.
#[derive(Clone)]
pub struct TurnSettings {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub tls_port: Option<u16>,
    pub secret: String,
    pub ttl_seconds: u64,
}

impl Default for TurnSettings {
    fn default() -> Self {
        TurnSettings {
            enabled: false,
            host: String::new(),
            port: 3478,
            tls_port: None,
            secret: String::new(),
            ttl_seconds: 3600,
        }
    }
}

impl std::fmt::Debug for TurnSettings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TurnSettings")
            .field("enabled", &self.enabled)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("tls_port", &self.tls_port)
            .field("secret", &"<redacted>")
            .field("ttl_seconds", &self.ttl_seconds)
            .finish()
    }
}

fn env_flag(name: &str) -> Option<bool> {
    std::env::var(name).ok().map(|v| {
        matches!(
            v.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        )
    })
}

impl TurnSettings {
    pub fn from_env() -> Self {
        let default = Self::default();
        let host = std::env::var("VOFFICE_TURN_HOST")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_default();
        let secret = std::env::var("VOFFICE_TURN_SECRET")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_default();
        let port = std::env::var("VOFFICE_TURN_PORT")
            .ok()
            .and_then(|v| v.trim().parse::<u16>().ok())
            .filter(|p| *p > 0)
            .unwrap_or(default.port);
        let tls_port = std::env::var("VOFFICE_TURN_TLS_PORT")
            .ok()
            .and_then(|v| v.trim().parse::<u16>().ok())
            .filter(|p| *p > 0);
        let ttl_seconds = std::env::var("VOFFICE_TURN_TTL_SECONDS")
            .ok()
            .and_then(|v| v.trim().parse::<u64>().ok())
            .map(|ttl| ttl.clamp(60, 86_400))
            .unwrap_or(default.ttl_seconds);
        let kill = env_flag("VOFFICE_TURN_DISABLED").unwrap_or(false);
        let enabled = !kill && !host.is_empty() && !secret.is_empty();
        TurnSettings {
            enabled,
            host,
            port,
            tls_port,
            secret,
            ttl_seconds,
        }
    }
}
pub const SESSION_TTL: Duration = Duration::from_secs(7 * 24 * 3600);

/// Configurable single-VM concurrency and local-storage bounds.
/// Defaults preserve the conservative 1-vCPU / 512 MB stretch-host profile.
#[derive(Debug, Clone)]
pub struct ScaleLimits {
    pub max_participants: usize,
    pub max_ws_connections: u64,
    pub auth_workers: usize,
    pub db_read_pool: usize,
    pub attachment_max_total_bytes: i64,
    pub chat_history_max_total: i64,
}

impl Default for ScaleLimits {
    fn default() -> Self {
        Self {
            max_participants: 128,
            max_ws_connections: 256,
            auth_workers: 2,
            db_read_pool: 4,
            attachment_max_total_bytes: ATTACHMENT_TOTAL_MAX_BYTES,
            chat_history_max_total: CHAT_HISTORY_MAX_TOTAL,
        }
    }
}

impl ScaleLimits {
    pub fn db_config(&self) -> DbConfig {
        DbConfig {
            read_pool_size: self.db_read_pool,
            attachment_max_total_bytes: self.attachment_max_total_bytes,
            chat_history_max_total: self.chat_history_max_total,
        }
    }

    pub fn from_env() -> Self {
        let d = Self::default();
        let parse_usize = |name: &str, def: usize, lo: usize, hi: usize| {
            std::env::var(name)
                .ok()
                .and_then(|v| v.trim().parse::<usize>().ok())
                .map(|v| v.clamp(lo, hi))
                .unwrap_or(def)
        };
        let parse_u64 = |name: &str, def: u64, lo: u64, hi: u64| {
            std::env::var(name)
                .ok()
                .and_then(|v| v.trim().parse::<u64>().ok())
                .map(|v| v.clamp(lo, hi))
                .unwrap_or(def)
        };
        let parse_i64 = |name: &str, def: i64, lo: i64, hi: i64| {
            std::env::var(name)
                .ok()
                .and_then(|v| v.trim().parse::<i64>().ok())
                .map(|v| v.clamp(lo, hi))
                .unwrap_or(def)
        };
        Self {
            max_participants: parse_usize(
                "VOFFICE_MAX_PARTICIPANTS",
                d.max_participants,
                16,
                crate::app::space::MAX_DELIVERABLE_PARTICIPANTS,
            ),
            max_ws_connections: parse_u64(
                "VOFFICE_MAX_WS_CONNECTIONS",
                d.max_ws_connections,
                16,
                8_192,
            ),
            auth_workers: parse_usize("VOFFICE_AUTH_WORKERS", d.auth_workers, 1, 16),
            db_read_pool: parse_usize("VOFFICE_DB_READ_POOL", d.db_read_pool, 1, 16),
            attachment_max_total_bytes: parse_i64(
                "VOFFICE_ATTACHMENT_MAX_TOTAL_BYTES",
                d.attachment_max_total_bytes,
                4 * 1024 * 1024,
                10 * 1024 * 1024 * 1024,
            ),
            chat_history_max_total: parse_i64(
                "VOFFICE_CHAT_HISTORY_MAX_TOTAL",
                d.chat_history_max_total,
                500,
                500_000,
            ),
        }
    }
}

#[derive(Clone)]
pub struct Config {
    pub port: u16,
    pub data_dir: PathBuf,
    pub map_file: PathBuf,
    /// Optional pepper for masked log tags (recommended)
    pub session_secret: String,
    /// Invitation code required to create an account (the signup gate)
    pub invite: String,
    /// Optional first-boot admin seeding (username, password)
    pub admin_user: Option<String>,
    pub admin_password: Option<String>,
    pub origin: url::Url,
    pub turn: TurnSettings,
    pub limits: ScaleLimits,
}

impl std::fmt::Debug for Config {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Config")
            .field("port", &self.port)
            .field("data_dir", &self.data_dir)
            .field("map_file", &self.map_file)
            .field("session_secret", &"<redacted>")
            .field("invite", &"<redacted>")
            .field("admin_user", &self.admin_user)
            .field(
                "admin_password",
                &self.admin_password.as_ref().map(|_| "<redacted>"),
            )
            .field("origin", &self.origin)
            .field("turn", &self.turn)
            .field("limits", &self.limits)
            .finish()
    }
}

fn env(name: &str) -> Result<String, ConfigError> {
    std::env::var(name).map_err(|_| ConfigError::Missing(name.to_string()))
}

fn env_or(name: &str, default: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| default.to_string())
}

/// SESSION_SECRET is the no-PII log-masking pepper — a well-known default
/// ("dev-pepper") would make every masked log tag an offline dictionary
/// attack. When unset, generate a random one per boot (masking still works;
/// only cross-restart log correlation is lost). A failed read is a boot
/// error — an all-zero pepper would make masks deterministic across boots.
fn random_secret() -> Result<String, ConfigError> {
    let mut bytes = [0u8; 16];
    let mut f = std::fs::File::open("/dev/urandom")
        .map_err(|e| ConfigError::Io(msg::random_secret_io(&e)))?;
    use std::io::Read;
    f.read_exact(&mut bytes)
        .map_err(|e| ConfigError::Io(msg::random_secret_io(&e)))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        let port: u16 = env_or("PORT", "8080")
            .parse()
            .map_err(|e| ConfigError::Io(msg::port_invalid(&e)))?;
        let origin: url::Url = env_or("VOFFICE_ORIGIN", "http://localhost:8080")
            .parse()
            .map_err(|e| ConfigError::Io(msg::origin_invalid(&e)))?;

        let data_dir = PathBuf::from(env_or("DATA_DIR", "./data"));
        let map_file = PathBuf::from(env_or("VOFFICE_MAP", "maps/office.json"));

        let session_secret = match std::env::var("SESSION_SECRET") {
            Ok(s) if !s.trim().is_empty() => s,
            _ => random_secret()?,
        };
        let admin_user = std::env::var("VOFFICE_ADMIN_USER")
            .ok()
            .filter(|s| !s.is_empty());
        let admin_password = std::env::var("VOFFICE_ADMIN_PASSWORD")
            .ok()
            .filter(|s| !s.is_empty());
        let cfg = Config {
            port,
            data_dir,
            map_file,
            session_secret,
            invite: env("VOFFICE_INVITE")?,
            admin_user,
            admin_password,
            origin,
            turn: TurnSettings::from_env(),
            limits: ScaleLimits::from_env(),
        };
        cfg.check_data_dir()?;
        Ok(cfg)
    }

    /// DATA_DIR must sit OUTSIDE the served tree (a data file under the webroot
    /// would be downloadable — the name/claim store). Candidates
    /// resolve against the CWD (runtime) and the repo root (tests/dev).
    fn check_data_dir(&self) -> Result<(), ConfigError> {
        // create first so a fresh DATA_DIR survives canonicalization
        std::fs::create_dir_all(&self.data_dir)
            .map_err(|e| ConfigError::Io(msg::data_dir_io(&e)))?;
        set_mode_0700(&self.data_dir)?;
        let data = canon(&self.data_dir)?;
        let mut servers = vec![PathBuf::from("client/dist"), PathBuf::from("maps")];
        if let Some(root) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
            servers.push(root.join("client/dist"));
            servers.push(root.join("maps"));
        }
        for served in servers {
            if let Ok(s) = canon(&served) {
                if data.starts_with(&s) || s.starts_with(&data) {
                    return Err(ConfigError::DataDirOverlap(msg::data_dir_overlap_detail(
                        &self.data_dir.display(),
                        &served.display(),
                    )));
                }
            }
        }
        Ok(())
    }

    pub fn https(&self) -> bool {
        self.origin.scheme() == "https"
    }
}

fn canon(p: &Path) -> Result<PathBuf, ConfigError> {
    std::fs::canonicalize(p).map_err(|e| ConfigError::Io(msg::path_io(&p.display(), &e)))
}

fn nonempty_env(name: &str) -> Option<String> {
    std::env::var(name).ok().and_then(|value| {
        let trimmed = value.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    })
}

fn reject_legacy_env_aliases(aliases: &[(&str, &str)]) -> Result<(), ConfigError> {
    let found: Vec<String> = aliases
        .iter()
        .filter_map(|(legacy, canonical)| {
            nonempty_env(legacy).map(|_| msg::legacy_env_alias_entry(legacy, canonical))
        })
        .collect();
    if found.is_empty() {
        Ok(())
    } else {
        Err(ConfigError::Invalid(msg::legacy_env_aliases(
            &found.join(", "),
        )))
    }
}

/// When optional Redis is enabled, session-cache HMAC signing requires an
/// explicit, non-placeholder `SESSION_SECRET` shared by every process using
/// that cache (the per-boot random fallback cannot verify other writers).
pub fn validate_redis_session_secret() -> Result<(), ConfigError> {
    let Some(secret) = nonempty_env("SESSION_SECRET") else {
        return Err(ConfigError::Invalid(
            msg::REDIS_SESSION_SECRET_REQUIRED.into(),
        ));
    };
    if matches!(
        secret.as_str(),
        "change-me-32-hex-bytes" | "change-me" | "changeme" | "secret"
    ) || secret.len() < 32
    {
        return Err(ConfigError::Invalid(msg::REDIS_SESSION_SECRET_WEAK.into()));
    }
    Ok(())
}

/// Parse SQL backend selection from canonical `VOFFICE_DB_*` env vars.
pub fn database_settings_from_env() -> Result<DatabaseSettings, ConfigError> {
    reject_legacy_env_aliases(&[
        ("VOFFICE_DB_DRIVER", "VOFFICE_DB_BACKEND"),
        ("VOFFICE_DATABASE_URL", "VOFFICE_DB_URL"),
        ("DATABASE_URL", "VOFFICE_DB_URL"),
        ("DB_BACKEND", "VOFFICE_DB_BACKEND"),
    ])?;
    let backend_raw = nonempty_env("VOFFICE_DB_BACKEND");
    let url = nonempty_env("VOFFICE_DB_URL");
    let backend = if let Some(raw) = backend_raw {
        let lower = raw.to_ascii_lowercase();
        if lower == "redis" || lower == "rediss" {
            return Err(ConfigError::Invalid(msg::REDIS_NOT_PRIMARY_BACKEND.into()));
        }
        DatabaseBackend::parse(&raw).map_err(ConfigError::Invalid)?
    } else if let Some(raw) = url.as_deref() {
        match DatabaseBackend::from_url_scheme(raw) {
            Some(inferred) => inferred,
            None if raw.to_ascii_lowercase().starts_with("redis") => {
                return Err(ConfigError::Invalid(msg::REDIS_NOT_PRIMARY_BACKEND.into()));
            }
            None => {
                return Err(ConfigError::Invalid(msg::DB_BACKEND_INFER_FAILED.into()));
            }
        }
    } else {
        DatabaseBackend::Sqlite
    };
    if let Some(raw) = url.as_deref() {
        if DatabaseBackend::from_url_scheme(raw) != Some(backend) {
            return Err(ConfigError::Invalid(msg::db_url_scheme_mismatch(&backend)));
        }
    } else if backend != DatabaseBackend::Sqlite {
        return Err(ConfigError::Invalid(msg::db_backend_requires_url(&backend)));
    }
    Ok(DatabaseSettings::new(backend, url))
}

/// Parse optional Redis cache/rate-limit settings from canonical env vars.
pub fn redis_settings_from_env() -> Result<Option<RedisSettings>, ConfigError> {
    reject_legacy_env_aliases(&[("REDIS_URL", "VOFFICE_REDIS_URL")])?;
    let Some(url) = nonempty_env("VOFFICE_REDIS_URL") else {
        return Ok(None);
    };
    let prefix = nonempty_env("VOFFICE_REDIS_KEY_PREFIX").unwrap_or_else(|| "voffice:".to_string());
    let settings = RedisSettings::parse(&url, &prefix)
        .map_err(|e| ConfigError::Invalid(msg::redis_config(&e)))?;
    Ok(Some(settings))
}

pub fn bind_addr_from_env() -> Result<std::net::IpAddr, ConfigError> {
    let Some(raw) = nonempty_env("VOFFICE_BIND") else {
        return Ok(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST));
    };
    raw.parse::<std::net::IpAddr>()
        .map_err(|e| ConfigError::Invalid(msg::bind_invalid(&raw, &e)))
}

/// Persistence dir created 0700, loadable by the rest of the server.
pub fn ensure_data_dir(cfg: &Config) -> Result<(), ConfigError> {
    std::fs::create_dir_all(&cfg.data_dir).map_err(|e| ConfigError::Io(msg::data_dir_io(&e)))?;
    set_mode_0700(&cfg.data_dir)?;
    Ok(())
}

#[cfg(unix)]
fn set_mode_0700(p: &Path) -> Result<(), ConfigError> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o700))
        .map_err(|e| ConfigError::Io(msg::chmod_data_dir(&e)))
}

#[cfg(not(unix))]
fn set_mode_0700(_p: &Path) -> Result<(), ConfigError> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// env-mutating tests share one process env — serialize them; a panicking
    /// sibling must not poison the gate for the rest.
    static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    fn lock_env() -> std::sync::MutexGuard<'static, ()> {
        ENV_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn clear() {
        for k in [
            "PORT",
            "VOFFICE_BIND",
            "DATA_DIR",
            "VOFFICE_MAP",
            "VOFFICE_ORIGIN",
            "SESSION_SECRET",
            "VOFFICE_INVITE",
            "VOFFICE_ADMIN_USER",
            "VOFFICE_ADMIN_PASSWORD",
            "VOFFICE_TURN_HOST",
            "VOFFICE_TURN_PORT",
            "VOFFICE_TURN_TLS_PORT",
            "VOFFICE_TURN_SECRET",
            "VOFFICE_TURN_TTL_SECONDS",
            "VOFFICE_TURN_DISABLED",
            "VOFFICE_MAX_PARTICIPANTS",
            "VOFFICE_MAX_WS_CONNECTIONS",
            "VOFFICE_AUTH_WORKERS",
            "VOFFICE_DB_READ_POOL",
            "VOFFICE_ATTACHMENT_MAX_TOTAL_BYTES",
            "VOFFICE_CHAT_HISTORY_MAX_TOTAL",
            "VOFFICE_DB_BACKEND",
            "VOFFICE_DB_DRIVER",
            "VOFFICE_DB_URL",
            "VOFFICE_DATABASE_URL",
            "DATABASE_URL",
            "DB_BACKEND",
            "VOFFICE_REDIS_URL",
            "REDIS_URL",
            "VOFFICE_REDIS_KEY_PREFIX",
        ] {
            std::env::remove_var(k);
        }
    }

    #[test]
    fn missing_link_env_is_irrelevant() {
        let _g = lock_env();
        clear();
        // The removed VOFFICE_LINK variable must not be required (and a
        // stale value in an operator.env is harmless).
        std::env::set_var("VOFFICE_LINK", "obsolete");
        std::env::set_var("VOFFICE_INVITE", "tok");
        std::env::set_var("DATA_DIR", "./target/config-test-no-link");
        let cfg = Config::from_env().unwrap();
        assert_eq!(cfg.invite, "tok");
        std::fs::remove_dir_all(&cfg.data_dir).ok();
    }

    #[test]
    fn turn_tls_port_zero_disables_turns_url() {
        let _g = lock_env();
        clear();
        std::env::set_var("VOFFICE_TURN_HOST", "turn.example.com");
        std::env::set_var("VOFFICE_TURN_PORT", "3478");
        std::env::set_var("VOFFICE_TURN_TLS_PORT", "0");
        std::env::set_var("VOFFICE_TURN_SECRET", "turn-secret-value");
        std::env::set_var("VOFFICE_TURN_DISABLED", "0");
        let settings = TurnSettings::from_env();
        assert!(settings.enabled);
        assert_eq!(settings.port, 3478);
        assert_eq!(settings.tls_port, None);
        let rtc = crate::rtc::build_rtc_config(&settings, "user-mask", 10_000);
        let urls = &rtc.ice_servers[1].urls;
        assert_eq!(urls.len(), 1);
        assert_eq!(urls[0], "turn:turn.example.com:3478?transport=udp");
        assert!(urls.iter().all(|url| !url.starts_with("turns:")));

        // Supplying a real port advertises turns: again.
        std::env::set_var("VOFFICE_TURN_TLS_PORT", "5349");
        let settings = TurnSettings::from_env();
        assert_eq!(settings.tls_port, Some(5349));
        let rtc = crate::rtc::build_rtc_config(&settings, "user-mask", 10_000);
        assert!(rtc.ice_servers[1]
            .urls
            .iter()
            .any(|url| url.starts_with("turns:")));
        clear();
    }

    #[test]
    fn missing_invite_fails_boot() {
        let _g = lock_env();
        clear();
        assert!(matches!(
            Config::from_env(),
            Err(ConfigError::Missing(name)) if name == "VOFFICE_INVITE"
        ));
    }

    #[test]
    fn data_dir_overlap_refused() {
        let _g = lock_env();
        clear();
        std::env::set_var("VOFFICE_INVITE", "tok");
        std::env::set_var("DATA_DIR", "../client"); // inside the served tree (exists)
        assert!(matches!(
            Config::from_env(),
            Err(ConfigError::DataDirOverlap(_))
        ));
    }

    #[test]
    fn bind_addr_defaults_to_loopback_and_parses_ip() {
        let _g = lock_env();
        clear();
        assert_eq!(
            bind_addr_from_env().unwrap(),
            std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)
        );
        std::env::set_var("VOFFICE_BIND", "0.0.0.0");
        assert_eq!(
            bind_addr_from_env().unwrap(),
            std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED)
        );
        std::env::set_var("VOFFICE_BIND", "::1");
        assert_eq!(
            bind_addr_from_env().unwrap(),
            std::net::IpAddr::V6(std::net::Ipv6Addr::LOCALHOST)
        );
        std::env::set_var("VOFFICE_BIND", "not-an-ip");
        assert!(matches!(bind_addr_from_env(), Err(ConfigError::Invalid(_))));
        clear();
    }

    #[test]
    fn valid_minimal_env_parses() {
        let _g = lock_env();
        clear();
        std::env::set_var("VOFFICE_INVITE", "inv");
        std::env::set_var("DATA_DIR", "./target/config-test-valid");
        let cfg = Config::from_env().unwrap();
        assert_eq!(cfg.port, 8080);
        assert!(!cfg.https());
        assert_eq!(cfg.invite, "inv");
        assert!(cfg.admin_user.is_none());
        std::fs::remove_dir_all(&cfg.data_dir).ok();
    }

    #[test]
    fn scale_limits_parse_and_clamp_from_env() {
        let _g = lock_env();
        clear();
        std::env::set_var("VOFFICE_MAX_PARTICIPANTS", "5000"); // clamped to outbox resync cap
        std::env::set_var("VOFFICE_MAX_WS_CONNECTIONS", "1024");
        std::env::set_var("VOFFICE_AUTH_WORKERS", "99"); // clamped to 16
        std::env::set_var("VOFFICE_DB_READ_POOL", "0"); // clamped to 1
        std::env::set_var("VOFFICE_ATTACHMENT_MAX_TOTAL_BYTES", "67108864");
        std::env::set_var("VOFFICE_CHAT_HISTORY_MAX_TOTAL", "50000");
        let limits = ScaleLimits::from_env();
        assert_eq!(
            limits.max_participants,
            crate::app::space::MAX_DELIVERABLE_PARTICIPANTS
        );
        assert_eq!(limits.max_ws_connections, 1024);
        assert_eq!(limits.auth_workers, 16);
        assert_eq!(limits.db_read_pool, 1);
        assert_eq!(limits.attachment_max_total_bytes, 67_108_864);
        assert_eq!(limits.chat_history_max_total, 50_000);
        clear();
    }

    #[test]
    fn database_settings_default_infer_and_validate() {
        let _g = lock_env();
        clear();
        let default = database_settings_from_env().unwrap();
        assert_eq!(default.backend, DatabaseBackend::Sqlite);
        assert!(default.url.is_none());

        std::env::set_var("VOFFICE_DB_URL", "postgresql://u:p@db.example/voffice");
        let inferred = database_settings_from_env().unwrap();
        assert_eq!(inferred.backend, DatabaseBackend::Postgres);
        assert_eq!(
            inferred.url.as_deref(),
            Some("postgresql://u:p@db.example/voffice")
        );

        std::env::set_var("VOFFICE_DB_BACKEND", "mysql");
        assert!(matches!(
            database_settings_from_env(),
            Err(ConfigError::Invalid(_))
        ));
        std::env::set_var("VOFFICE_DB_URL", "mysql://u:p@db.example/voffice");
        assert_eq!(
            database_settings_from_env().unwrap().backend,
            DatabaseBackend::MySql
        );

        std::env::set_var("VOFFICE_DB_BACKEND", "redis");
        assert!(matches!(
            database_settings_from_env(),
            Err(ConfigError::Invalid(_))
        ));
        clear();
        std::env::set_var("VOFFICE_DB_BACKEND", "postgres");
        assert!(matches!(
            database_settings_from_env(),
            Err(ConfigError::Invalid(_))
        ));
        std::env::set_var("VOFFICE_DB_URL", "postgres://u:p@db.example/voffice");
        let explicit = database_settings_from_env().unwrap();
        assert_eq!(explicit.backend, DatabaseBackend::Postgres);
        clear();
    }

    #[test]
    fn legacy_db_and_redis_env_aliases_fail_fast_instead_of_being_ignored() {
        let _g = lock_env();
        for (legacy, canonical) in [
            ("DATABASE_URL", "VOFFICE_DB_URL"),
            ("VOFFICE_DATABASE_URL", "VOFFICE_DB_URL"),
            ("VOFFICE_DB_DRIVER", "VOFFICE_DB_BACKEND"),
            ("DB_BACKEND", "VOFFICE_DB_BACKEND"),
        ] {
            clear();
            std::env::set_var(legacy, "mysql://u:p@h/legacy");
            let err = database_settings_from_env().unwrap_err().to_string();
            assert!(err.contains(legacy), "{err}");
            assert!(err.contains(canonical), "{err}");
        }
        clear();
        std::env::set_var("REDIS_URL", "redis://127.0.0.1:6379/1");
        let err = redis_settings_from_env().unwrap_err().to_string();
        assert!(
            err.contains("REDIS_URL") && err.contains("VOFFICE_REDIS_URL"),
            "{err}"
        );
        // Canonical vars still work, but pairing them with a stale alias is
        // also refused so persistence cannot be misdirected silently.
        std::env::set_var("VOFFICE_REDIS_URL", "redis://127.0.0.1:6379/0");
        assert!(redis_settings_from_env().is_err());
        clear();
        std::env::set_var("VOFFICE_DB_BACKEND", "postgres");
        std::env::set_var("VOFFICE_DB_URL", "postgres://u:p@h/voffice");
        assert_eq!(
            database_settings_from_env().unwrap().backend,
            DatabaseBackend::Postgres
        );
        clear();
    }

    #[test]
    fn redis_requires_explicit_non_placeholder_session_secret() {
        let _g = lock_env();
        clear();
        assert!(validate_redis_session_secret().is_err());
        std::env::set_var("SESSION_SECRET", "change-me-32-hex-bytes");
        assert!(validate_redis_session_secret().is_err());
        std::env::set_var("SESSION_SECRET", "too-short");
        assert!(validate_redis_session_secret().is_err());
        std::env::set_var("SESSION_SECRET", "0123456789abcdef0123456789abcdef");
        assert!(validate_redis_session_secret().is_ok());
        clear();
    }

    #[test]
    fn redis_settings_parse_only_when_configured_and_redact() {
        let _g = lock_env();
        clear();
        assert!(redis_settings_from_env().unwrap().is_none());
        std::env::set_var("VOFFICE_REDIS_URL", "redis://:secret@127.0.0.1:6379/0");
        std::env::set_var("VOFFICE_REDIS_KEY_PREFIX", "deck");
        let settings = redis_settings_from_env().unwrap().unwrap();
        assert_eq!(settings.prefix, "deck:");
        assert!(!format!("{settings:?}").contains("secret"));
        std::env::set_var("VOFFICE_REDIS_URL", "rediss://cache.example:6379");
        assert!(matches!(
            redis_settings_from_env(),
            Err(ConfigError::Invalid(_))
        ));
        std::env::set_var("VOFFICE_REDIS_URL", "redis://cache.example:6379/0?tls=true");
        assert!(matches!(
            redis_settings_from_env(),
            Err(ConfigError::Invalid(_))
        ));
        clear();
    }
}
