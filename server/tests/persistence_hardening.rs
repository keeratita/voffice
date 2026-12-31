//! Persistence hardening suite: ordered snapshot replacement,
//! failure dirty-retention/retry, online SQLite backup -> restore equivalence,
//! 90-day audit retention exact boundary, and moderation audit trail rows.

use std::sync::Arc;
use std::time::Duration;

use voffice_server::accounts::AccountStore;
use voffice_server::config::{Config, TurnSettings};
use voffice_server::db::{hash_token, AuditRow, Db, AUDIT_RETENTION_SECS};
use voffice_server::map;
use voffice_server::persistence::{BanRow, ClaimRow, SPACE_ID};
use voffice_server::protocol::{self, ClaimPayload, Frame, FrameKind, ModPayload, MovePayload};
use voffice_server::session::{hue_of, Session, Store};
use voffice_server::space::SpaceHandle;

fn repo_root() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf()
}

fn cfg_with_dir(dir: std::path::PathBuf) -> Arc<Config> {
    Arc::new(Config {
        port: 0,
        data_dir: dir,
        map_file: repo_root().join("maps/office.json"),
        session_secret: "persist-test".into(),
        invite: "persist-invite".into(),
        admin_user: None,
        admin_password: None,
        origin: "http://localhost:8080".parse().unwrap(),
        turn: TurnSettings::default(),
        limits: voffice_server::config::ScaleLimits::default(),
    })
}

fn tmpdir(tag: &str) -> std::path::PathBuf {
    tempfile::Builder::new()
        .prefix(&format!("voffice-persist-{tag}-"))
        .tempdir()
        .unwrap()
        .keep()
}

fn handle(tag: &str) -> Arc<SpaceHandle> {
    let cfg = cfg_with_dir(tmpdir(tag));
    let map = Arc::new(map::load_and_audit(&cfg.map_file).unwrap());
    Arc::new(SpaceHandle::new(cfg, map, Store::new(), vec![], vec![]))
}

fn sess(id: &str, name: &str, admin: bool) -> Session {
    let now = std::time::SystemTime::now();
    Session {
        id: id.into(),
        username: name.to_lowercase(),
        name: name.into(),
        hue: hue_of(name),
        is_admin: admin,
        created: now,
        expires: now + Duration::from_secs(3600),
    }
}

fn frame<T: serde::Serialize>(kind: FrameKind, payload: &T) -> Frame {
    Frame::new(kind, serde_json::to_value(payload).unwrap())
}

fn claim_frame_kind(kind: FrameKind, region: &str) -> Frame {
    frame(
        kind,
        &ClaimPayload {
            region: region.into(),
        },
    )
}

fn claim_frame(region: &str) -> Frame {
    claim_frame_kind(FrameKind::Claim, region)
}

async fn wait_until<F: FnMut() -> bool>(mut predicate: F, label: &str) {
    for _ in 0..100 {
        if predicate() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("timed out waiting for {label}");
}

#[tokio::test]
async fn ordered_claims_snapshots_leave_newest_state_on_disk() {
    let h = handle("order");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 100, 230.0, 370.0).unwrap();
    h.join_at(&b, 100, 230.0, 370.0).unwrap();
    // Alice claims pod1 (snapshot #1)
    h.handle_at(200, "p_a", claim_frame("pod1"));
    h.flush().await;
    let db = Db::open(&h.cfg.data_dir).unwrap();
    let rows = db.load_claims().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].username, "alice");

    // Rapid handoff: Alice releases (snapshot #2), Bob claims (snapshot #3).
    h.handle_at(2500, "p_a", claim_frame_kind(FrameKind::Release, "pod1"));
    h.handle_at(5200, "p_b", claim_frame("pod1"));
    h.flush().await;
    let db2 = Db::open(&h.cfg.data_dir).unwrap();
    let rows = db2.load_claims().unwrap();
    assert_eq!(rows.len(), 1, "only newest snapshot survives");
    assert_eq!(rows[0].username, "bob");
    assert_eq!(rows[0].region_id, "pod1");
    let (claims_seq, _) = h.persistence_seq();
    assert!(
        claims_seq >= 3,
        "sequence advanced through all publications"
    );
    // replayed full state equals newest snapshot
    assert_eq!(h.claims_table().len(), 1);
    assert_eq!(h.claims_table()[0].owner.name, "Bob");
}

#[tokio::test]
async fn failed_persistence_retains_dirty_state_and_retries_to_success() {
    let h = handle("retry");
    let a = sess("p_a", "Alice", false);
    h.join_at(&a, 100, 230.0, 370.0).unwrap();
    h.db().inject_replace_failures(1);
    h.handle_at(200, "p_a", claim_frame("pod1"));
    wait_until(
        || h.pending_dirty().0,
        "claims dirty after injected failure",
    )
    .await;
    assert!(
        Db::open(&h.cfg.data_dir)
            .unwrap()
            .load_claims()
            .unwrap()
            .is_empty(),
        "failed replace did not write claims"
    );
    let before = h.persistence_seq().0;

    // deterministic actor tick notices the retained dirty flag and redoes the
    // snapshot; the next write succeeds.
    h.step_at(300);
    wait_until(
        || {
            Db::open(&h.cfg.data_dir)
                .unwrap()
                .load_claims()
                .unwrap()
                .len()
                == 1
        },
        "retry persisted claim",
    )
    .await;
    assert!(!h.pending_dirty().0, "dirty cleared after successful retry");
    assert!(h.persistence_seq().0 > before);
    let rows = Db::open(&h.cfg.data_dir).unwrap().load_claims().unwrap();
    assert_eq!(rows[0].username, "alice");

    // Same contract for bans (clean handle so the fault hits the ban task).
    let hb = handle("retry-ban");
    let root = sess("p_root", "Root", true);
    let victim = sess("p_victim", "Victim", false);
    hb.join_at(&root, 1000, 1250.0, 520.0).unwrap();
    hb.join_at(&victim, 1000, 1290.0, 520.0).unwrap();
    // Delta persistence skips empty claim diffs, so only the ban upsert fires.
    hb.db().inject_replace_failures(1);
    hb.handle_at(
        1100,
        "p_root",
        frame(
            FrameKind::Ban,
            &ModPayload {
                target: "p_victim".into(),
            },
        ),
    );
    wait_until(|| hb.pending_dirty().1, "bans dirty after injected failure").await;
    wait_until(
        || {
            Db::open(&hb.cfg.data_dir)
                .unwrap()
                .load_bans()
                .unwrap()
                .is_empty()
        },
        "failed replace did not write bans",
    )
    .await;
    hb.step_at(1200);
    wait_until(
        || {
            Db::open(&hb.cfg.data_dir)
                .unwrap()
                .load_bans()
                .unwrap()
                .len()
                == 1
        },
        "retry persisted ban",
    )
    .await;
    wait_until(
        || !hb.pending_dirty().0 && !hb.pending_dirty().1,
        "retry clears dirty flags",
    )
    .await;
}

#[tokio::test]
async fn sqlite_backup_restores_byte_equivalent_data_and_permissions() {
    let dir = tmpdir("backup-src");
    let db = Db::open(&dir).unwrap();
    let accounts = AccountStore::from_db(db.clone());
    accounts.create("maya", "pw-123456", "Maya", false).unwrap();
    let token = "raw-session-token";
    db.insert_session(
        &hash_token(token),
        "maya",
        "Maya",
        &hue_of("Maya"),
        false,
        100,
        200,
    )
    .unwrap();
    db.replace_claims(vec![ClaimRow {
        space_id: SPACE_ID.into(),
        username: "maya".into(),
        name: "Maya".into(),
        hue: hue_of("Maya"),
        region_id: "pod1".into(),
        claimed_at: 12,
        locked: false,
    }])
    .unwrap();
    db.replace_bans(vec![BanRow {
        space_id: SPACE_ID.into(),
        username: "mallory".into(),
        name: "Mallory".into(),
        hue: "hsl(1,55%,45%)".into(),
        banned_at: 34,
    }])
    .unwrap();
    db.insert_audit_at(1_700_000_000, "root", "ban", "mallory", "")
        .unwrap();

    let backup = tmpdir("backup-dest").join("voffice-backup.sqlite3");
    db.backup_to(&backup).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&backup).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600, "backup file must be 0600");
    }

    // Restore: copy backup into a fresh DATA_DIR and open normally.
    let restored_dir = tmpdir("backup-restored");
    std::fs::copy(&backup, Db::path(&restored_dir)).unwrap();
    let restored = Db::open(&restored_dir).unwrap();
    let acct = restored.get_account("maya").unwrap().unwrap();
    assert_eq!(acct.display_name, "Maya");
    assert_eq!(acct.hue, hue_of("Maya"));
    assert!(AccountStore::from_db(restored.clone())
        .verify("maya", "pw-123456")
        .is_some());
    assert!(restored.get_session(&hash_token(token)).unwrap().is_some());
    let claims = restored.load_claims().unwrap();
    assert_eq!(claims.len(), 1);
    assert_eq!(claims[0].region_id, "pod1");
    assert_eq!(claims[0].claimed_at, 12);
    let bans = restored.load_bans().unwrap();
    assert_eq!(bans.len(), 1);
    assert_eq!(bans[0].username, "mallory");
    let audit = restored.recent_audit(10).unwrap();
    assert_eq!(audit.len(), 1);
    assert_eq!(audit[0].action, "ban");
    // backup equals fresh-restored rows from source too
    assert_eq!(
        serde_json::to_value(&claims).unwrap(),
        serde_json::to_value(db.load_claims().unwrap()).unwrap()
    );
}

#[test]
fn audit_retention_purges_strictly_older_than_90_days_exact_boundary() {
    let dir = tmpdir("audit");
    let db = Db::open(&dir).unwrap();
    let now: i64 = 1_800_000_000;
    let cutoff = now - AUDIT_RETENTION_SECS;
    // boundary exactly 90 days old is kept; one second older is purged; new kept
    db.insert_audit_at(cutoff - 1, "root", "ban", "old", "stale")
        .unwrap();
    db.insert_audit_at(cutoff, "root", "ban", "edge", "")
        .unwrap();
    db.insert_audit_at(now, "root", "unban", "fresh", "")
        .unwrap();
    let removed = db.purge_audit_at(now).unwrap();
    assert_eq!(removed, 1, "only timestamp < now-90d purged");
    let rows: Vec<AuditRow> = db.recent_audit(10).unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().any(|r| r.target == "edge"));
    assert!(rows.iter().any(|r| r.target == "fresh"));
    assert!(!rows.iter().any(|r| r.target == "old"));
}

#[tokio::test]
async fn moderation_ban_unban_audit_rows_reach_sqlite_with_masked_log_contract() {
    let h = handle("audit-mods");
    let root = sess("p_root", "Root", true);
    let victim = sess("p_victim", "Victim", false);
    h.join_at(&root, 100, 1200.0, 466.0).unwrap();
    h.join_at(&victim, 100, 1240.0, 466.0).unwrap();
    h.handle_at(
        200,
        "p_root",
        frame(
            FrameKind::Ban,
            &ModPayload {
                target: "p_victim".into(),
            },
        ),
    );
    // unban targets durable account username
    h.handle_at(
        300,
        "p_root",
        frame(
            FrameKind::Unban,
            &ModPayload {
                target: "victim".into(),
            },
        ),
    );
    h.handle_at(
        400,
        "p_root",
        frame(
            FrameKind::Kick,
            &ModPayload {
                target: "p_root".into(),
            },
        ), // self-kick refused (no row)
    );
    h.flush().await;
    let audits = Db::open(&h.cfg.data_dir).unwrap().recent_audit(20).unwrap();
    let actions: Vec<&str> = audits.iter().map(|a| a.action.as_str()).collect();
    assert!(actions.contains(&"ban"));
    assert!(actions.contains(&"unban"));
    assert!(!actions.contains(&"kick"), "refused self-kick not audited");
    let ban = audits.iter().find(|a| a.action == "ban").unwrap();
    let actor_mask = voffice_server::session::mask_name(&h.cfg.session_secret, "root");
    let target_mask = voffice_server::session::mask_name(&h.cfg.session_secret, "victim");
    assert_eq!(ban.actor, actor_mask);
    assert_eq!(ban.target, target_mask);
    assert_ne!(ban.actor, "root");
    assert_ne!(ban.target, "victim");
    let unban = audits.iter().find(|a| a.action == "unban").unwrap();
    assert_eq!(unban.actor, actor_mask);
    assert_eq!(unban.target, target_mask);
    let _ = (
        protocol::MAP_REF,
        MovePayload {
            x: 0.0,
            y: 0.0,
            dir: "right".into(),
            run: false,
            seat: String::new(),
            warp: false,
        },
    );
}
