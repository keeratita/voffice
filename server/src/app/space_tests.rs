use super::*;
use crate::config::TurnSettings;

fn test_handle() -> SpaceHandle {
    let dir = tempfile::Builder::new()
        .prefix("voffice-outbox-")
        .tempdir()
        .unwrap()
        .keep();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf();
    let cfg = Arc::new(Config {
        port: 0,
        data_dir: dir,
        map_file: root.join("maps/office.json"),
        session_secret: "outbox-test".into(),
        invite: "outbox-invite".into(),
        admin_user: None,
        admin_password: None,
        origin: "http://localhost:8080".parse().unwrap(),
        turn: TurnSettings::default(),
        limits: crate::config::ScaleLimits::default(),
    });
    let map = Arc::new(crate::map::load_and_audit(&cfg.map_file).unwrap());
    SpaceHandle::with_db(
        cfg.clone(),
        map,
        Store::new(),
        vec![],
        vec![],
        Db::open(&cfg.data_dir).unwrap(),
    )
}

fn custom_map() -> Arc<MapDoc> {
    // Small custom geometry: no rooms/regions/seats, free spawn at (100,100),
    // so reload_map relocates trapped/out-of-bounds participants and clears
    // every seat/claim from the previous office map.
    Arc::new(MapDoc {
        schema: "voffice-map/3".into(),
        layout_version: Some(3),
        profile: Some("custom".into()),
        size: crate::map::Size { w: 300.0, h: 200.0 },
        wall_thickness: 7.0,
        bars: Vec::new(),
        rooms: Vec::new(),
        wall_segments: Vec::new(),
        regions: Vec::new(),
        solids: Vec::new(),
        seats: Vec::new(),
        spawn: Some(crate::map::Point { x: 100.0, y: 100.0 }),
        collision_cache: std::sync::OnceLock::new(),
        region_grid: std::sync::OnceLock::new(),
    })
}

fn out_frames(h: &SpaceHandle, id: &str) -> Vec<crate::protocol::Frame> {
    h.drain(id)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|e| match e {
            OutEvent::Frame(t) => crate::protocol::Frame::parse(t.as_bytes()).ok(),
        })
        .collect()
}

fn session() -> Session {
    let now = std::time::SystemTime::now();
    Session {
        id: "p1".into(),
        username: "alice".into(),
        name: "Alice".into(),
        hue: hue_of("Alice"),
        is_admin: false,
        created: now,
        expires: now + std::time::Duration::from_secs(3600),
    }
}

fn participant_with_empty_outbox(h: &SpaceHandle) {
    let mut g = h.inner.lock().unwrap();
    let p = g.participants.get_mut("p1").unwrap();
    p.outbox.clear();
}

#[test]
fn prioritized_outbox_drops_presence_before_reliable_frames() {
    let h = test_handle();
    h.join_at(&session(), 100, 1250.0, 520.0).unwrap();
    participant_with_empty_outbox(&h);
    {
        let g = h.inner.lock().unwrap();
        let p = g.participants.get("p1").unwrap();
        for i in 0..100 {
            p.enqueue_raw(std::sync::Arc::from(format!("ctrl{i}")), false);
        }
        for i in 0..156 {
            p.enqueue_raw(std::sync::Arc::from(format!("pres{i}")), true);
        }
        assert_eq!(p.outbox.len(), OUTBOX_CAP);
        // persistent backpressure: reliable frames remain, ephemerals shed
        for i in 0..200 {
            p.enqueue_raw(std::sync::Arc::from(format!("ctrl-n{i}")), false);
        }
        assert!(p.outbox.needs_resync(), "overflow schedules a full resync");
        assert!(p.outbox.len() <= OUTBOX_CAP);
        assert!(p.outbox.bytes() <= OUTBOX_BYTE_CAP);
        let items = p.outbox.snapshot_items();
        let reliable = items
            .iter()
            .filter(|(eph, _)| !*eph)
            .map(|(_, t)| t.clone())
            .collect::<Vec<_>>();
        assert_eq!(reliable.len(), 256, "all capacity held by reliable frames");
        assert_eq!(reliable.first().unwrap(), "ctrl44");
        assert_eq!(reliable.last().unwrap(), "ctrl-n199");
        assert!(items.iter().all(|(eph, _)| !*eph));
    }
}

#[test]
fn byte_budget_prunes_ephemeral_presence_and_keeps_reliable() {
    let h = test_handle();
    h.join_at(&session(), 100, 1250.0, 520.0).unwrap();
    participant_with_empty_outbox(&h);
    let big_ctrl = "c".repeat(200 * 1024);
    let small_pres = "p".repeat(1024);
    {
        let g = h.inner.lock().unwrap();
        let p = g.participants.get("p1").unwrap();
        p.enqueue_raw(std::sync::Arc::from(big_ctrl.clone()), false);
        for _ in 0..56 {
            p.enqueue_raw(std::sync::Arc::from(small_pres.clone()), true);
        }
        assert!(p.outbox.len() < OUTBOX_CAP);
        assert!(p.outbox.bytes().saturating_add(4096) > OUTBOX_BYTE_CAP);
        // incoming reliable frame fits after shedding ephemerals only
        p.enqueue_raw(std::sync::Arc::from("r".repeat(4096)), false);
        assert!(p.outbox.len() <= OUTBOX_CAP);
        assert!(p.outbox.bytes() <= OUTBOX_BYTE_CAP);
        assert!(p
            .outbox
            .snapshot_items()
            .iter()
            .any(|(eph, t)| !*eph && t.len() == 200 * 1024));
    }
}

#[tokio::test]
async fn reload_map_relocates_clears_seats_releases_claims_and_broadcasts_update() {
    let h = test_handle();
    let old_map = h.map.clone();
    let alice = session();
    h.join_at(&alice, 100, 1330.0, 520.0).unwrap();
    let _ = out_frames(&h, "p1");
    let old_seat = old_map.seats[0].id.clone();
    let old_pod = old_map
        .regions
        .iter()
        .find(|r| r.kind == "pod")
        .expect("office has pods")
        .id
        .clone();
    {
        let mut g = h.inner.lock().unwrap();
        let p = g.participants.get_mut("p1").unwrap();
        p.seat = old_seat.clone();
        // Coordinates now outside the 560x340 custom map.
        p.x = 3000.0;
        p.y = 1400.0;
        g.claims.insert(
            old_pod.clone(),
            ClaimRow {
                space_id: crate::persistence::SPACE_ID.into(),
                username: "alice".into(),
                name: "Alice".into(),
                hue: hue_of("Alice"),
                region_id: old_pod.clone(),
                claimed_at: 100,
                locked: false,
            },
        );
        g.region_sessions
            .insert("phantom_removed_region".into(), VecDeque::new());
    }

    let new_map = custom_map();
    h.reload_map(new_map.clone(), "default", 2);

    let frames = out_frames(&h, "p1");
    let updates: Vec<crate::protocol::MapUpdatePayload> = frames
        .iter()
        .filter(|f| f.kind == FrameKind::MapUpdate)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(updates.len(), 1);
    let update = &updates[0];
    assert_eq!(update.map_id, "default");
    assert_eq!(update.map_rev, 2);
    assert_eq!(update.map_ref, "/maps/default/2/office.json");
    assert_eq!(update.fixtures_ref, "/maps/default/2/fixtures.json");

    let walls = new_map.derive_collision();
    {
        let g = h.inner.lock().unwrap();
        assert_eq!(g.map_rev, 2);
        assert!(Arc::ptr_eq(&g.map, &new_map));
        let p = g.participants.get("p1").unwrap();
        assert_ne!((p.x, p.y), (3000.0, 1400.0));
        assert!(new_map.in_bounds(p.x, p.y));
        assert!(!new_map.blocked(&walls, p.x, p.y, COLLIDER));
        assert!(p.seat.is_empty(), "deleted seat is cleared");
        assert!(g.claims.is_empty(), "removed pod claim released");
        assert!(!g.claims.contains_key(&old_pod));
        assert!(!g.region_sessions.contains_key("phantom_removed_region"));
        assert_eq!(g.map_id, "default");
    }
    assert!(h.claims_table().is_empty());

    // Audit trail records the automatic claim release.
    h.flush().await;
    let db = Db::open(&h.cfg.data_dir).unwrap();
    let audits = db.recent_audit(10).unwrap();
    let released = audits
        .iter()
        .find(|a| a.action == "claim_released_map_edit")
        .expect("claim release audited");
    assert_eq!(released.actor, "system");
    assert_eq!(released.target, "alice");
    assert_eq!(released.detail, old_pod);

    // Joining after reload sees the versioned Welcome refs for rev 2.
    let bob = Session {
        id: "p2".into(),
        username: "bob".into(),
        name: "Bob".into(),
        hue: hue_of("Bob"),
        is_admin: false,
        created: alice.created,
        expires: alice.expires,
    };
    let welcome = h.join_at(&bob, 200, 260.0, 310.0).unwrap();
    assert_eq!(welcome.map_id.as_deref(), Some("default"));
    assert_eq!(welcome.map_rev, Some(2));
    assert_eq!(welcome.map_ref, "/maps/default/2/office.json");
    assert_eq!(
        welcome.fixtures_ref.as_deref(),
        Some("/maps/default/2/fixtures.json")
    );
}

#[test]
fn set_map_revision_updates_welcome_refs_and_snapshot() {
    let h = test_handle();
    h.set_map_revision("default", 9);
    let s = Session {
        id: "p9".into(),
        username: "carol".into(),
        name: "Carol".into(),
        hue: hue_of("Carol"),
        is_admin: false,
        created: std::time::SystemTime::now(),
        expires: std::time::SystemTime::now() + std::time::Duration::from_secs(3600),
    };
    let welcome = h.join_at(&s, 100, 1330.0, 520.0).unwrap();
    assert_eq!(welcome.map_ref, "/maps/default/9/office.json");
    assert_eq!(welcome.map_id.as_deref(), Some("default"));
    assert_eq!(welcome.map_rev, Some(9));
    assert_eq!(
        welcome.fixtures_ref.as_deref(),
        Some("/maps/default/9/fixtures.json")
    );
    assert_eq!(h.map_snapshot().rooms.len(), 43);
}

#[test]
fn outbox_drains_and_snapshots_read_without_locking_space_inner() {
    let h = test_handle();
    let s = session();
    h.join_at(&s, 100, 400.0, 740.0).unwrap();
    h.seed_ban("banned_user");
    // Hold the actor Mutex exclusively while invoking every decoupled path.
    let guard = h.inner.lock().unwrap();
    let expected_region = guard
        .participants
        .get(&s.id)
        .and_then(|p| guard.map.region_of(p.x, p.y).map(|r| r.id.clone()));
    assert!(!h.drain(&s.id).unwrap().is_empty());
    if let Some(region_id) = expected_region {
        assert_eq!(h.occupancy(&region_id), 1);
    }
    assert!(h.is_banned("banned_user"));
    assert!(h.online_usernames().contains(&s.username));
    assert_eq!(h.map_snapshot().rooms.len(), 43);
}

#[test]
fn spatial_interest_sends_near_immediately_and_throttles_distant_moves() {
    let h = test_handle();
    let alice = session();
    let bob = Session {
        id: "p2".into(),
        username: "bob".into(),
        name: "Bob".into(),
        hue: hue_of("Bob"),
        is_admin: false,
        created: std::time::SystemTime::now(),
        expires: std::time::SystemTime::now() + std::time::Duration::from_secs(3600),
    };
    let cara = Session {
        id: "p3".into(),
        username: "cara".into(),
        name: "Cara".into(),
        hue: hue_of("Cara"),
        is_admin: false,
        created: std::time::SystemTime::now(),
        expires: std::time::SystemTime::now() + std::time::Duration::from_secs(3600),
    };
    // Alice & Bob in West Lounge (near); Cara far away in Coffee Lounge.
    h.join_at(&alice, 100, 400.0, 740.0).unwrap();
    h.join_at(&bob, 100, 430.0, 740.0).unwrap();
    h.join_at(&cara, 100, 2800.0, 1200.0).unwrap();
    let _ = h.drain("p2");
    let _ = h.drain("p3");

    // Pure movement inside West Lounge (same state signature).
    {
        let mut g = h.inner.lock().unwrap();
        let a = g.participants.get_mut("p1").unwrap();
        a.x = 410.0;
        a.dirty = true;
    }
    h.step_at(200);
    let bob_frames = h.drain("p2").unwrap();
    let cara_frames = h.drain("p3").unwrap();
    assert!(
        bob_frames
            .iter()
            .any(|OutEvent::Frame(f)| f.contains("\"p1\"")),
        "nearby peer receives immediate movement delta"
    );
    assert!(
        !cara_frames
            .iter()
            .any(|OutEvent::Frame(f)| f.contains("\"p1\"")),
        "distant peer is throttled before DISTANT_PRESENCE_MS"
    );

    // Advance past DISTANT_PRESENCE_MS: Cara receives the throttled summary.
    h.step_at(200 + interest::DISTANT_PRESENCE_MS + 10);
    let cara_summary = h.drain("p3").unwrap();
    assert!(
        cara_summary
            .iter()
            .any(|OutEvent::Frame(f)| f.contains("\"p1\"") && f.contains("410")),
        "distant peer receives latest position after summary interval"
    );
}
