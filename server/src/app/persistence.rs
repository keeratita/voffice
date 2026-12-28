//! Persistence: bans and claims data in DATA_DIR, fail-closed load, and
//! atomic temp+rename writes on a blocking task (the space actor never does
//! file I/O). The SQL store owns the live tables; this module owns the files.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum StoreError {
    #[error("store load {0}")]
    Load(String),
    #[error("store write {0}")]
    Write(String),
    #[error("database {0}")]
    Db(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BanRow {
    /// the Space sentinel — bans are keyed like claims so a
    /// shared DATA_DIR can never cross spaces; defaults to the sentinel so
    /// pre-spaceId store files load unchanged
    #[serde(rename = "spaceId", default = "default_space_id")]
    pub space_id: String,
    /// the account username — the ban key (durable: a rename can't evade)
    #[serde(default)]
    pub username: String,
    /// the display name at ban time (what the cabinet shows)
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
    /// the account username — the claim key (a rename keeps the pod)
    #[serde(default)]
    pub username: String,
    /// the display name at claim time (what the plaque shows)
    pub name: String,
    /// owner hue at claim time (stable across renames; empty on legacy rows)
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

/// Loaded at boot; corrupt files refuse to boot (never silently wipe).
#[derive(Debug, Clone, Default)]
pub struct Stores {
    pub bans: Vec<BanRow>,
    pub claims: Vec<ClaimRow>,
}

/// The spaceId sentinel: rows are keyed by (Space, name) so the
/// sentinel survives link rotation. Load filters rows from other spaces —
/// the sentinel is a guard, not decoration.
pub const SPACE_ID: &str = "voffice-v1";

pub fn load(dir: &Path) -> Result<Stores, StoreError> {
    // SQLite is the live store; Db::open imports legacy JSON once
    // (with a safety backup) before serving these rows.
    let db = crate::db::Db::open(dir)?;
    Ok(Stores {
        bans: db.load_bans()?,
        claims: db.load_claims()?,
    })
}

/// The one write path (serialized, blocking
/// task, temp + chmod 0600 + fsync + rename + dir fsync.
pub async fn write_json<T: Serialize>(
    dir: PathBuf,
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

/// Synchronous write for low-frequency stores that can't await (accounts —
/// signup/rename/password are rare; the space actor keeps its async path).
/// Same atomic temp+rename discipline as the async one.
pub fn write_json_sync<T: Serialize>(
    dir: &Path,
    name: &str,
    payload: &T,
) -> Result<(), StoreError> {
    let body = serde_json::to_vec_pretty(payload).map_err(|e| StoreError::Write(e.to_string()))?;
    let value = if body.is_empty() {
        b"[]\n".to_vec()
    } else {
        body
    };
    write_blocking(dir, name, &value)
}

/// Spawn-blocking takes owned inputs only (no borrowed data can escape).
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
    FileLedger::sync_dir(dir);
    Ok(())
}

struct FileLedger;
impl FileLedger {
    fn sync_dir(dir: &Path) {
        #[cfg(unix)]
        if let Ok(d) = std::fs::File::open(dir) {
            let _ = d.sync_all();
        }
    }
}

/// Single-writer async mutex so claim/ban writes never interleave.
/// Async (tokio) so the guard can be held across `write_json`'s await inside
/// a spawned task without tripping the `Send` bound.
/// Monotonic publication gate for snapshot-replace tables (claims/bans).
/// Allocating a sequence before spawning and refusing to write an older
/// sequence after a newer one landed guarantees an out-of-order task can
/// never overwrite newer disk state.
#[derive(Clone, Default)]
pub struct SequenceGate {
    next: Arc<AtomicU64>,
    written: Arc<AtomicU64>,
}

impl SequenceGate {
    pub fn allocate(&self) -> u64 {
        self.next.fetch_add(1, Ordering::SeqCst) + 1
    }
    pub fn accepts(&self, seq: u64) -> bool {
        seq > self.written.load(Ordering::SeqCst)
    }
    pub fn mark_written(&self, seq: u64) {
        self.written.fetch_max(seq, Ordering::SeqCst);
    }
    pub fn written(&self) -> u64 {
        self.written.load(Ordering::SeqCst)
    }
}

#[derive(Default)]
pub struct WriteLock(pub tokio::sync::Mutex<()>);

#[cfg(test)]
mod tests {
    use super::*;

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
        // 0600 on unix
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

    #[test]
    fn sequence_gate_newer_snapshot_always_wins() {
        let gate = SequenceGate::default();
        let s1 = gate.allocate();
        let s2 = gate.allocate();
        assert!(s1 < s2);
        // Normal order: write both.
        assert!(gate.accepts(s1));
        gate.mark_written(s1);
        assert!(gate.accepts(s2));
        gate.mark_written(s2);
        assert!(
            !gate.accepts(s1),
            "stale snapshot refused after newer landed"
        );
        // Reverse completion order: newer writes first, older skipped.
        let gate = SequenceGate::default();
        let s1 = gate.allocate();
        let s2 = gate.allocate();
        assert!(gate.accepts(s2));
        gate.mark_written(s2);
        assert!(!gate.accepts(s1));
        assert_eq!(gate.written(), s2);
    }
}
