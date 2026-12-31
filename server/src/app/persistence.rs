//! Persistence row models, error type, and legacy boot loader.
//! Live tables are owned by SQL (`crate::db::Db`); Space write scheduling lives
//! inside `crate::space::persist`.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::messages::db as msg;

#[derive(Debug)]
pub enum StoreError {
    Load(String),
    Write(String),
    Db(String),
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Load(detail) => f.write_str(&msg::store_load(detail)),
            Self::Write(detail) => f.write_str(&msg::store_write(detail)),
            Self::Db(detail) => f.write_str(&msg::store_db(detail)),
        }
    }
}

impl std::error::Error for StoreError {}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BanRow {
    /// Space sentinel so a shared DATA_DIR cannot cross spaces; defaults to
    /// the sentinel so pre-spaceId store files load unchanged.
    #[serde(rename = "spaceId", default = "default_space_id")]
    pub space_id: String,
    /// Durable account username — the ban key (a rename cannot evade it).
    #[serde(default)]
    pub username: String,
    /// Display name at ban time (shown in the Filing Cabinet).
    pub name: String,
    pub hue: String,
    #[serde(rename = "bannedAt")]
    pub banned_at: u64,
}

fn default_space_id() -> String {
    SPACE_ID.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClaimRow {
    #[serde(rename = "spaceId")]
    pub space_id: String,
    /// Durable account username — the claim key (a rename keeps the Home pod).
    #[serde(default)]
    pub username: String,
    /// Display name at claim time (shown on the plaque).
    pub name: String,
    /// Owner hue at claim time (empty on legacy rows).
    #[serde(default)]
    pub hue: String,
    #[serde(rename = "regionId")]
    pub region_id: String,
    #[serde(rename = "claimedAt")]
    pub claimed_at: u64,
    /// Lock state persisted with the claim (legacy rows default false).
    #[serde(default)]
    pub locked: bool,
}

/// Loaded at boot; corrupt legacy files refuse to boot rather than wiping data.
#[derive(Debug, Clone, Default)]
pub struct Stores {
    pub bans: Vec<BanRow>,
    pub claims: Vec<ClaimRow>,
}

/// Space sentinel keying rows by (Space, identity) across invite rotations.
pub const SPACE_ID: &str = "voffice-v1";

pub fn load(dir: &Path) -> Result<Stores, StoreError> {
    let db = crate::db::Db::open(dir)?;
    Ok(Stores {
        bans: db.load_bans()?,
        claims: db.load_claims()?,
    })
}

/// Test-only atomic JSON writer for exercising legacy JSON-to-SQLite migration.
#[cfg(test)]
pub async fn write_json<T: Serialize>(
    dir: std::path::PathBuf,
    name: &str,
    payload: &T,
) -> Result<(), StoreError> {
    let body = serde_json::to_vec_pretty(payload).map_err(|e| StoreError::Write(e.to_string()))?;
    let value = if body.is_empty() {
        b"[]\n".to_vec()
    } else {
        body
    };
    let name_owned = name.to_string();
    tokio::task::spawn_blocking(move || write_blocking(&dir, &name_owned, &value))
        .await
        .map_err(|e| StoreError::Write(e.to_string()))?
}

#[cfg(test)]
fn write_blocking(dir: &Path, name: &str, body: &[u8]) -> Result<(), StoreError> {
    let target = dir.join(name);
    let tmp = dir.join(format!("{name}.tmp"));
    {
        let mut f = std::fs::File::create(&tmp).map_err(|e| StoreError::Write(e.to_string()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            f.set_permissions(std::fs::Permissions::from_mode(0o600))
                .map_err(|e| StoreError::Write(e.to_string()))?;
        }
        use std::io::Write;
        f.write_all(body)
            .map_err(|e| StoreError::Write(e.to_string()))?;
        f.sync_all().map_err(|e| StoreError::Write(e.to_string()))?;
    }
    std::fs::rename(&tmp, &target).map_err(|e| StoreError::Write(e.to_string()))?;
    #[cfg(unix)]
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn tmpdir(name: &str) -> PathBuf {
        tempfile::Builder::new()
            .prefix(&format!("voffice-{name}-"))
            .tempdir()
            .unwrap()
            .keep()
    }

    #[test]
    fn missing_files_load_empty() {
        let d = tmpdir("missing");
        let s = load(&d).unwrap();
        assert!(s.bans.is_empty() && s.claims.is_empty());
    }

    #[test]
    fn corrupt_store_refuses_to_boot() {
        let d = tmpdir("corrupt");
        std::fs::write(d.join("bans.json"), b"{not json").unwrap();
        assert!(matches!(load(&d), Err(StoreError::Load(_))));
    }

    #[test]
    fn atomic_write_roundtrip() {
        let d = tmpdir("rw");
        let rt = tokio::runtime::Runtime::new().unwrap();
        let rows = vec![BanRow {
            space_id: SPACE_ID.to_string(),
            username: "x".into(),
            name: "X".into(),
            hue: "hsl(0,0%,0%)".into(),
            banned_at: 1,
        }];
        rt.block_on(write_json(d.clone(), "bans.json", &rows))
            .unwrap();
        let again = load(&d).unwrap();
        assert_eq!(again.bans.len(), 1);
        assert!(!d.join("bans.json.tmp").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(d.join("bans.json"))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }
}
