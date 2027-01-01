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
    let fixtures = std::fs::read_to_string(root.join("maps/layout-fixtures.json")).ok();
    SpaceHandle::with_db_and_fixtures(
        cfg.clone(),
        map,
        fixtures.as_deref(),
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
            OutEvent::Binary(_) => None,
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
fn shared_out_frame_caches_compression_once_per_broadcast() {
    let frame = OutFrame::new(
        r#"{"v":1,"t":"presence","padding":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}"#,
    );
    let calls = std::sync::atomic::AtomicUsize::new(0);
    let compress = |raw: &[u8]| -> Option<Arc<[u8]>> {
        calls.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        Some(Arc::from(vec![0x02u8; raw.len() / 8]))
    };
    let shared_copy = frame.clone();
    let first = frame.deflated_with(compress).expect("compressed");
    let second = shared_copy
        .deflated_with(compress)
        .expect("cached compressed payload");
    assert!(Arc::ptr_eq(&first, &second), "recipients share one buffer");
    assert_eq!(calls.load(std::sync::atomic::Ordering::Relaxed), 1);

    let incompressible = OutFrame::new("tiny-frame");
    let none_calls = std::sync::atomic::AtomicUsize::new(0);
    let no_compression = |_: &[u8]| -> Option<Arc<[u8]>> {
        none_calls.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        None
    };
    assert!(incompressible.deflated_with(no_compression).is_none());
    assert!(incompressible.deflated_with(no_compression).is_none());
    assert_eq!(
        none_calls.load(std::sync::atomic::Ordering::Relaxed),
        1,
        "negative compression result is cached too"
    );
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
            p.enqueue_raw(format!("ctrl{i}"), false);
        }
        for i in 0..156 {
            p.enqueue_raw(format!("pres{i}"), true);
        }
        assert_eq!(p.outbox.len(), OUTBOX_CAP);
        // persistent backpressure: reliable frames remain, ephemerals shed
        for i in 0..200 {
            p.enqueue_raw(format!("ctrl-n{i}"), false);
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
    assert_eq!(
        h.metrics
            .outbox_frames_dropped
            .load(std::sync::atomic::Ordering::Relaxed),
        200,
        "outbox evictions are counted exactly"
    );
}

#[test]
fn incoming_ephemeral_drops_itself_instead_of_evicting_reliable_frames() {
    let h = test_handle();
    h.join_at(&session(), 100, 400.0, 740.0).unwrap();
    participant_with_empty_outbox(&h);
    {
        let g = h.inner.lock().unwrap();
        let p = g.participants.get("p1").unwrap();
        for i in 0..OUTBOX_CAP {
            p.enqueue_raw(format!("reliable{i}"), false);
        }
        assert_eq!(p.outbox.len(), OUTBOX_CAP);
        p.enqueue_raw("incoming-presence", true);
        assert_eq!(p.outbox.len(), OUTBOX_CAP);
        assert_eq!(p.outbox.ephemeral_count(), 0);
        assert!(p.outbox.needs_resync());
        let items = p.outbox.snapshot_items();
        assert!(items.iter().all(|(eph, _)| !*eph));
        assert!(items.iter().all(|(_, text)| text != "incoming-presence"));
    }
    assert_eq!(
        h.metrics
            .outbox_frames_dropped
            .load(std::sync::atomic::Ordering::Relaxed),
        1
    );
}

#[test]
fn closing_outbox_discards_frames_without_counting_backpressure_drops() {
    let h = test_handle();
    h.join_at(&session(), 100, 400.0, 740.0).unwrap();
    participant_with_empty_outbox(&h);
    {
        let g = h.inner.lock().unwrap();
        let p = g.participants.get("p1").unwrap();
        p.enqueue_raw("queued-one", false);
        p.enqueue_raw("queued-two", true);
        assert_eq!(p.outbox.len(), 2);
        p.outbox.close();
        assert_eq!(p.outbox.len(), 0);
        assert_eq!(p.outbox.bytes(), 0);
    }
    assert!(h.drain("p1").is_none());
    assert_eq!(
        h.metrics
            .outbox_frames_dropped
            .load(std::sync::atomic::Ordering::Relaxed),
        0,
        "routine close-time discard must not inflate backpressure drops"
    );
}

#[test]
fn byte_budget_evicts_oldest_reliable_and_rejects_oversized_reliable() {
    let h = test_handle();
    h.join_at(&session(), 100, 400.0, 740.0).unwrap();
    participant_with_empty_outbox(&h);
    {
        let g = h.inner.lock().unwrap();
        let p = g.participants.get("p1").unwrap();
        let a = "a".repeat(140 * 1024);
        let b = "b".repeat(100 * 1024);
        let c = "c".repeat(40 * 1024);
        p.enqueue_raw(a, false);
        p.enqueue_raw(b, false);
        assert_eq!(p.outbox.len(), 2);
        p.enqueue_raw(c, false);
        assert!(p.outbox.bytes() <= OUTBOX_BYTE_CAP);
        let items = p.outbox.snapshot_items();
        assert_eq!(items.len(), 2);
        assert!(items[0].1.starts_with('b'));
        assert!(items[1].1.starts_with('c'));
        assert!(p.outbox.needs_resync());

        let huge = "z".repeat(OUTBOX_BYTE_CAP + 1);
        p.enqueue_raw(huge, false);
        assert_eq!(p.outbox.len(), 2);
        assert!(p.outbox.bytes() <= OUTBOX_BYTE_CAP);
        assert!(p
            .outbox
            .snapshot_items()
            .iter()
            .all(|(_, text)| !text.starts_with('z')));
    }
    assert_eq!(
        h.metrics
            .outbox_frames_dropped
            .load(std::sync::atomic::Ordering::Relaxed),
        2
    );
}

#[test]
fn resync_snapshot_replaces_ephemerals_and_defers_behind_reliable_backlog() {
    let h = test_handle();
    h.join_at(&session(), 100, 400.0, 740.0).unwrap();
    participant_with_empty_outbox(&h);
    {
        let g = h.inner.lock().unwrap();
        let p = g.participants.get("p1").unwrap();
        p.enqueue_raw("reliable", false);
        p.enqueue_raw("stale-presence", true);
        assert_eq!(p.outbox.ephemeral_count(), 1);
        let frames = vec![
            OutEvent::frame("snap-presence"),
            OutEvent::frame("snap-scope"),
        ];
        assert!(p.outbox.try_enqueue_resync(frames));
        let items = p.outbox.snapshot_items();
        assert_eq!(items.len(), 3);
        assert_eq!(items[0].1, "reliable");
        assert_eq!(items[1].1, "snap-presence");
        assert_eq!(items[2].1, "snap-scope");
        assert!(items.iter().all(|(eph, _)| !*eph));
        assert_eq!(p.outbox.ephemeral_count(), 0);
    }
    let drained = h.drain("p1").unwrap();
    assert_eq!(drained.len(), 3);
    {
        let g = h.inner.lock().unwrap();
        let p = g.participants.get("p1").unwrap();
        for i in 0..OUTBOX_CAP {
            p.enqueue_raw(format!("r{i}"), false);
        }
        p.outbox.set_needs_resync(true);
        let frames = vec![
            OutEvent::frame("snap-presence"),
            OutEvent::frame("snap-scope"),
            OutEvent::frame("snap-claims"),
        ];
        assert!(
            !p.outbox.try_enqueue_resync(frames),
            "snapshot exceeding remaining capacity is deferred, not self-evicted"
        );
        assert!(p.outbox.resync_deferred());
        assert!(p.outbox.needs_resync());
        assert_eq!(p.outbox.len(), OUTBOX_CAP);
    }
    let _ = h.drain("p1").unwrap();
    assert!(!h.outbox("p1").unwrap().resync_deferred());
}

#[test]
fn gone_frames_survive_reliable_outbox_pressure() {
    let h = test_handle();
    h.join_at(&session(), 100, 400.0, 740.0).unwrap();
    let mut bob = session();
    bob.id = "p2".into();
    bob.username = "bob".into();
    bob.name = "Bob".into();
    bob.hue = hue_of("Bob");
    h.join_at(&bob, 100, 1250.0, 520.0).unwrap();
    let _ = (h.drain("p1"), h.drain("p2"));
    {
        let g = h.inner.lock().unwrap();
        let p = g.participants.get("p1").unwrap();
        let filler = "r".repeat(1021);
        for i in 0..OUTBOX_CAP {
            // 3-digit prefix + 1021 bytes = 1024 bytes, hitting the byte cap.
            p.enqueue_raw(format!("{i:03}{filler}"), false);
        }
        assert_eq!(p.outbox.bytes(), OUTBOX_BYTE_CAP);
    }
    h.leave_at(200, "p2");
    {
        let g = h.inner.lock().unwrap();
        let p = g.participants.get("p1").unwrap();
        for i in 0..4 {
            p.outbox.enqueue(
                OutEvent::frame(format!("{i:03}{}", "q".repeat(1021))),
                OutPriority::Reliable,
            );
        }
    }
    let events = h.drain("p1").expect("observer outbox still open");
    let gone = events.iter().any(|event| match event {
        OutEvent::Frame(frame) => crate::protocol::Frame::parse(frame.as_bytes())
            .ok()
            .and_then(|parsed| parsed.payload::<crate::protocol::PresencePayload>().ok())
            .is_some_and(|presence| presence.gone && presence.id == "p2"),
        OutEvent::Binary(_) => false,
    });
    assert!(
        gone,
        "protected removal frame survives byte-cap overflow and later disposables"
    );
}

#[test]
fn protected_frame_evicts_snapshot_before_closing_outbox() {
    let h = test_handle();
    h.join_at(&session(), 100, 400.0, 740.0).unwrap();
    participant_with_empty_outbox(&h);
    {
        let g = h.inner.lock().unwrap();
        let p = g.participants.get("p1").unwrap();
        let snapshots = (0..OUTBOX_CAP)
            .map(|i| OutEvent::frame(format!("s{i}")))
            .collect();
        assert!(p.outbox.try_enqueue_resync(snapshots));
        assert_eq!(p.outbox.len(), OUTBOX_CAP);
        p.enqueue_event(OutEvent::frame("scope"), OutPriority::Protected);
        assert_eq!(p.outbox.len(), OUTBOX_CAP);
    }
    assert!(
        h.drain("p1").is_some(),
        "authority frame displaces rebuildable snapshot instead of closing"
    );
    assert_eq!(
        h.metrics
            .outbox_frames_dropped
            .load(std::sync::atomic::Ordering::Relaxed),
        1
    );
}

#[test]
fn protected_outbox_overflow_closes_instead_of_evicting_state() {
    let h = test_handle();
    h.join_at(&session(), 100, 400.0, 740.0).unwrap();
    participant_with_empty_outbox(&h);
    {
        let g = h.inner.lock().unwrap();
        let p = g.participants.get("p1").unwrap();
        p.enqueue_event(OutEvent::frame("a".repeat(150_000)), OutPriority::Protected);
        p.enqueue_event(OutEvent::frame("b".repeat(150_000)), OutPriority::Protected);
        assert_eq!(p.outbox.len(), 0, "protected overflow clears for reconnect");
    }
    assert!(
        h.drain("p1").is_none(),
        "closed overflow outbox signals the pump to reconnect"
    );
    assert_eq!(
        h.metrics
            .outbox_frames_dropped
            .load(std::sync::atomic::Ordering::Relaxed),
        2,
        "both undeliverable protected frames are accounted"
    );
}

#[test]
fn rejected_move_self_resync_survives_outbox_pressure() {
    let h = test_handle();
    h.join_at(&session(), 100, 400.0, 740.0).unwrap();
    participant_with_empty_outbox(&h);
    {
        let g = h.inner.lock().unwrap();
        let p = g.participants.get("p1").unwrap();
        for i in 0..OUTBOX_CAP {
            p.enqueue_raw(format!("r{i}"), false);
        }
    }
    h.handle_at(
        200,
        "p1",
        crate::protocol::Frame::new(
            FrameKind::Move,
            serde_json::json!({ "x": -10.0, "y": -10.0, "dir": "right", "run": false }),
        ),
    );
    let frames = out_frames(&h, "p1");
    assert!(frames.iter().any(|f| f.kind == FrameKind::Error));
    let self_sync = frames
        .iter()
        .find(|f| f.kind == FrameKind::Presence)
        .expect("authoritative self presence must not be shed as ephemeral")
        .payload::<PresencePayload>()
        .unwrap();
    assert_eq!(self_sync.id, "p1");
    assert!(!self_sync.gone);
    assert_eq!((self_sync.x, self_sync.y), (400.0, 740.0));
}

#[test]
fn newer_resync_snapshot_replaces_older_snapshot_frames() {
    let h = test_handle();
    h.join_at(&session(), 100, 400.0, 740.0).unwrap();
    participant_with_empty_outbox(&h);
    {
        let g = h.inner.lock().unwrap();
        let p = g.participants.get("p1").unwrap();
        assert!(p
            .outbox
            .try_enqueue_resync(vec![OutEvent::frame("old-a"), OutEvent::frame("old-b")]));
        assert!(p
            .outbox
            .try_enqueue_resync(vec![OutEvent::frame("new-snapshot")]));
        let items = p.outbox.snapshot_items();
        assert_eq!(items.len(), 1, "new snapshot supersedes old snapshot");
        assert_eq!(items[0].1, "new-snapshot");
    }
    assert_eq!(
        h.metrics
            .outbox_frames_dropped
            .load(std::sync::atomic::Ordering::Relaxed),
        0,
        "superseding a queued snapshot is not backpressure loss"
    );
}

#[test]
fn deferred_resync_leaves_queued_frames_untouched() {
    let h = test_handle();
    h.join_at(&session(), 100, 400.0, 740.0).unwrap();
    participant_with_empty_outbox(&h);
    {
        let g = h.inner.lock().unwrap();
        let p = g.participants.get("p1").unwrap();
        p.enqueue_raw("reliable", false);
        p.enqueue_raw("presence", true);
        let before = p.outbox.bytes();
        let frames = vec![OutEvent::frame("x".repeat(OUTBOX_BYTE_CAP + 1))];
        assert!(!p.outbox.try_enqueue_resync(frames));
        assert!(p.outbox.resync_deferred());
        assert_eq!(p.outbox.len(), 2);
        assert_eq!(p.outbox.bytes(), before);
        assert_eq!(p.outbox.ephemeral_count(), 1);
    }
}

#[test]
fn leaving_removes_the_closed_outbox_from_the_registry() {
    let h = test_handle();
    h.join_at(&session(), 100, 400.0, 740.0).unwrap();
    assert!(h.outbox("p1").is_some());
    h.leave_at(200, "p1");
    assert!(
        h.outbox("p1").is_none(),
        "closed outbox registry entry is cleaned up on leave"
    );
    assert!(h.drain("p1").is_none());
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
        p.enqueue_raw(big_ctrl.clone(), false);
        for _ in 0..56 {
            p.enqueue_raw(small_pres.clone(), true);
        }
        assert!(p.outbox.len() < OUTBOX_CAP);
        assert!(p.outbox.bytes().saturating_add(4096) > OUTBOX_BYTE_CAP);
        // incoming reliable frame fits after shedding ephemerals only
        p.enqueue_raw("r".repeat(4096), false);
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
    let old_map = h.map_snapshot();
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
        assert_eq!(g.world.map_rev(), 2);
        assert!(Arc::ptr_eq(&g.world.map_doc(), &new_map));
        let p = g.participants.get("p1").unwrap();
        assert_ne!((p.x, p.y), (3000.0, 1400.0));
        assert!(new_map.in_bounds(p.x, p.y));
        assert!(!new_map.blocked(&walls, p.x, p.y, COLLIDER));
        assert!(p.seat.is_empty(), "deleted seat is cleared");
        assert!(g.claims.is_empty(), "removed pod claim released");
        assert!(!g.claims.contains_key(&old_pod));
        assert!(!g.region_sessions.contains_key("phantom_removed_region"));
        assert_eq!(g.world.map_id(), "default");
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
        .and_then(|p| guard.world.region_of(p.x, p.y).map(|r| r.id.clone()));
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
            .any(|ev| matches!(ev, OutEvent::Frame(f) if f.contains("\"p1\""))),
        "nearby peer receives immediate movement delta"
    );
    assert!(
        !cara_frames
            .iter()
            .any(|ev| matches!(ev, OutEvent::Frame(f) if f.contains("\"p1\""))),
        "distant peer is throttled before DISTANT_PRESENCE_MS"
    );

    // Advance past DISTANT_PRESENCE_MS: Cara receives the throttled summary.
    h.step_at(200 + interest::DISTANT_PRESENCE_MS + 10);
    let cara_summary = h.drain("p3").unwrap();
    assert!(
        cara_summary.iter().any(
            |ev| matches!(ev, OutEvent::Frame(f) if f.contains("\"p1\"") && f.contains("410"))
        ),
        "distant peer receives latest position after summary interval"
    );
}

#[test]
fn pose_bin_codec_round_trips_and_rejects_invalid_or_out_of_range() {
    use crate::protocol::{
        decode_pose_batch_bin, encode_pose_batch_bin, encode_pose_batch_json, PoseDeltaPayload,
        BIN_OPCODE_POSE_BATCH,
    };

    let poses = vec![
        PoseDeltaPayload {
            u: 1,
            x: 0.0,
            y: 0.0,
            d: 1,
            r: false,
        },
        PoseDeltaPayload {
            u: 300, // multi-byte ULEB128
            x: 1234.56,
            y: 567.89,
            d: -1,
            r: true,
        },
        PoseDeltaPayload {
            u: 42,
            x: 10_485.75,
            y: 1_800.0,
            d: 1,
            r: false,
        },
    ];
    let encoded = encode_pose_batch_bin(&poses).expect("in-range poses encode");
    assert_eq!(encoded[0], BIN_OPCODE_POSE_BATCH);
    let json = encode_pose_batch_json(&poses);
    assert!(
        encoded.len() < json.len() / 4,
        "binary batch {}B should be far smaller than JSON {}B",
        encoded.len(),
        json.len()
    );
    let decoded = decode_pose_batch_bin(&encoded).expect("valid binary batch decodes");
    assert_eq!(decoded.len(), poses.len());
    for (got, want) in decoded.iter().zip(&poses) {
        assert_eq!(got.u, want.u);
        assert!((got.x - want.x).abs() < 1e-9);
        assert!((got.y - want.y).abs() < 1e-9);
        assert_eq!(got.d, want.d);
        assert_eq!(got.r, want.r);
    }

    // Out-of-range coordinate returns None so caller falls back to JSON.
    assert!(encode_pose_batch_bin(&[PoseDeltaPayload {
        u: 1,
        x: 10_485.76,
        y: 10.0,
        d: 1,
        r: false,
    }])
    .is_none());
    // Corrupt opcode, reserved bits, truncated body, and trailing garbage fail.
    let mut bad_opcode = encoded.clone();
    bad_opcode[0] = 0x7f;
    assert!(decode_pose_batch_bin(&bad_opcode).is_none());
    let mut bad_reserved = encoded.clone();
    bad_reserved[8] |= 0x04;
    assert!(decode_pose_batch_bin(&bad_reserved).is_none());
    assert!(decode_pose_batch_bin(&encoded[..encoded.len() - 1]).is_none());
    let mut trailing = encoded.clone();
    trailing.push(0x00);
    assert!(decode_pose_batch_bin(&trailing).is_none());
    assert!(decode_pose_batch_bin(&[BIN_OPCODE_POSE_BATCH, 0x00]).is_none());
    // Non-minimal (overlong) ULEB128 uid is rejected in both languages.
    let overlong = [
        BIN_OPCODE_POSE_BATCH,
        0x01,
        0x81,
        0x80,
        0x80,
        0x80,
        0x80,
        0x80,
        0x80,
        0x00,
        0x00,
        0x00,
        0x00,
        0x00,
        0x00,
        0x00,
    ];
    assert!(decode_pose_batch_bin(&overlong).is_none());
}

#[test]
fn space_sends_pose_bin_and_deflated_frames_only_to_capable_peers() {
    use crate::protocol::{decode_pose_batch_bin, BIN_OPCODE_DEFLATE_JSON, BIN_OPCODE_POSE_BATCH};
    use crate::wire_codec::inflate_json_frame;

    let h = test_handle();
    let now = std::time::SystemTime::now();
    let mk_sess = |id: &str, user: &str, name: &str| Session {
        id: id.into(),
        username: user.into(),
        name: name.into(),
        hue: hue_of(user),
        is_admin: false,
        created: now,
        expires: now + std::time::Duration::from_secs(3600),
    };
    let a = mk_sess("p_a", "alice", "Alice");
    let b = mk_sess("p_b", "bob", "Bob");
    let c = mk_sess("p_c", "cara", "Cara");
    let caps = JoinCapabilities {
        pose_batch: true,
        pose_bin: true,
        roster_snapshot: false,
    };
    h.join_at_with_caps(&a, 100, 300.0, 300.0, caps).unwrap();
    h.join_at_with_caps(&b, 100, 320.0, 300.0, caps).unwrap();
    h.join_at(&c, 100, 340.0, 300.0).unwrap();
    h.step_at(150);
    // Capable joiner received welcome advertising inbound ws-deflate.
    let b_initial = h.drain("p_b").unwrap();
    let welcome = b_initial
        .iter()
        .filter_map(|ev| match ev {
            OutEvent::Frame(t) => crate::protocol::Frame::parse(t.as_bytes()).ok(),
            OutEvent::Binary(data) if data.first() == Some(&BIN_OPCODE_DEFLATE_JSON) => {
                inflate_json_frame(&data[1..], crate::protocol::MAX_FRAME_BYTES)
                    .and_then(|raw| crate::protocol::Frame::parse(&raw).ok())
            }
            OutEvent::Binary(_) => None,
        })
        .find(|f| f.kind == FrameKind::Welcome)
        .expect("welcome delivered");
    let wp: WelcomePayload = welcome.payload().unwrap();
    assert!(wp
        .capabilities
        .iter()
        .any(|cap| cap == crate::protocol::WS_DEFLATE_CAPABILITY));
    let _ = h.drain("p_a");
    let _ = h.drain("p_c");

    // Movement-only update: Bob gets binary 0x01 pose-bin; legacy Cara gets JSON presence.
    h.handle_at(
        200,
        "p_a",
        crate::protocol::Frame::new(
            FrameKind::Move,
            serde_json::json!({ "x": 312.34, "y": 300.0, "dir": "right", "run": true }),
        ),
    );
    h.step_at(250);
    let b_move = h.drain("p_b").unwrap();
    let bin_pose = b_move
        .iter()
        .find_map(|ev| match ev {
            OutEvent::Binary(data) if data.first() == Some(&BIN_OPCODE_POSE_BATCH) => {
                decode_pose_batch_bin(data)
            }
            _ => None,
        })
        .expect("capable peer receives binary pose-bin");
    assert_eq!(bin_pose.len(), 1);
    assert!((bin_pose[0].x - 312.34).abs() < 1e-9);
    assert!(bin_pose[0].r);
    let c_move = h.drain("p_c").unwrap();
    assert!(c_move
        .iter()
        .all(|ev| matches!(ev, OutEvent::Frame(t) if t.contains("\"t\":\"presence\""))));

    // Large WebRTC SDP offer stays plain JSON inside the actor outbox (deflate
    // runs off-lock in `infra::ws`), keeping actor ticks free of zlib work.
    let sdp = "a=rtpmap:96 opus/48000/2\r\n".repeat(40);
    h.handle_at(
        300,
        "p_a",
        crate::protocol::Frame::new(
            FrameKind::Offer,
            serde_json::json!({ "target": "p_b", "sdp": sdp, "candidate": "" }),
        ),
    );
    let b_offer = h.drain("p_b").unwrap();
    let offer_frame = b_offer
        .iter()
        .find_map(|ev| match ev {
            OutEvent::Frame(t) => crate::protocol::Frame::parse(t.as_bytes()).ok(),
            _ => None,
        })
        .expect("offer queued for target");
    assert_eq!(offer_frame.kind, FrameKind::Offer);
    let relay: RelayPayload = offer_frame.payload().unwrap();
    assert_eq!(relay.from, "p_a");
    assert_eq!(relay.sdp, sdp);
}

fn pod_member(id: &str, username: &str, is_admin: bool) -> Session {
    let now = std::time::SystemTime::now();
    Session {
        id: id.into(),
        username: username.into(),
        name: username.into(),
        hue: "hsl(20,55%,45%)".into(),
        is_admin,
        created: now,
        expires: now + std::time::Duration::from_secs(3600),
    }
}

#[tokio::test]
async fn pod_decor_lifecycle_auth_bounds_collision_seats_and_persistence() {
    let h = test_handle();
    let alice = pod_member("p_alice", "alice", false);
    let bob = pod_member("p_bob", "bob", false);
    let keeper = pod_member("p_keeper", "keeper", true);
    let guest_pass = h
        .db()
        .create_guest_pass("Guest", "keeper", crate::db::now_secs() + 3600, 1, &[])
        .unwrap();
    let mut guest = pod_member("p_guest", "g1", false);
    guest.username = format!("guest:{}:g1", guest_pass.id);

    // Join inside pod1 walkable center (room x=120..272, y=240..408, northFace=40 -> floor y=280..408).
    h.join_at(&alice, 10, 184.0, 355.0).unwrap();
    h.join_at(&bob, 10, 320.0, 355.0).unwrap();
    h.join_at(&keeper, 10, 340.0, 355.0).unwrap();
    h.join_at(&guest, 10, 360.0, 355.0).unwrap();

    // Alice claims pod1.
    h.handle_at(
        20,
        "p_alice",
        crate::protocol::Frame::new(FrameKind::Claim, serde_json::json!({ "region": "pod1" })),
    );
    let _ = out_frames(&h, "p_alice");
    let _ = out_frames(&h, "p_bob");
    let _ = out_frames(&h, "p_keeper");
    let _ = out_frames(&h, "p_guest");

    // Verify pod1_plant base solid initially blocks (pod1_plant center is ~252,380).
    let (plant_x, plant_y) = {
        let g = h.inner.lock().unwrap();
        let rect = g.world.pod_base_plant_rect("pod1").unwrap();
        (rect.x + rect.w / 2.0, rect.y + rect.h / 2.0)
    };
    assert!(h.inner.lock().unwrap().world.blocked(plant_x, plant_y));

    let valid_decor = serde_json::json!({
        "v": 1,
        "floorTheme": "sage",
        "rug": { "pattern": "border", "theme": "coral", "x": 16, "y": 96, "w": 80, "h": 56 },
        "baseChairAccent": "coral",
        "basePlantVariant": "snake:celadon",
        "hideBaseWallArt": true,
        "hideBasePlant": true,
        "wall": [{ "id": "w1", "object": "framed_print", "variant": "botanical", "x": 18, "y": 6 }],
        "tabletop": [{ "id": "t1", "object": "mug", "variant": "sage", "support": "pod1_desk", "dx": -14, "dy": 2 }],
        "ground": [
            { "id": "lamp1", "object": "floor_lamp", "variant": "linen", "x": 28, "y": 148 },
            { "id": "arm1", "object": "armchair", "accent": "amber", "facing": "east", "x": 28, "y": 112 }
        ]
    });

    // Non-owner, Keeper, and Guest are all refused (no Keeper override in v1).
    for sid in ["p_bob", "p_keeper", "p_guest"] {
        h.handle_at(
            30,
            sid,
            crate::protocol::Frame::new(
                FrameKind::PodDecorSet,
                serde_json::json!({ "region": "pod1", "expectedRev": 0, "decor": valid_decor }),
            ),
        );
        let frames = out_frames(&h, sid);
        assert!(
            frames.iter().any(|f| f.kind == FrameKind::Error),
            "{sid} must be rejected"
        );
    }

    // Owner commits live update (rev 0 -> 1).
    h.handle_at(
        40,
        "p_alice",
        crate::protocol::Frame::new(
            FrameKind::PodDecorSet,
            serde_json::json!({ "region": "pod1", "expectedRev": 0, "decor": valid_decor }),
        ),
    );
    let bob_frames = out_frames(&h, "p_bob");
    let pushed = bob_frames
        .iter()
        .find(|f| f.kind == FrameKind::PodDecor)
        .expect("bob receives live pod-decor broadcast");
    let payload: crate::protocol::PodDecorPayload = pushed.payload().unwrap();
    assert_eq!(payload.region, "pod1");
    assert_eq!(payload.rev, 1);
    assert!(payload.decor.is_some());

    // Hidden pod1_plant no longer collides; placed lamp1 (local 28,148 -> global 148,388) collides.
    {
        let g = h.inner.lock().unwrap();
        assert!(
            !g.world.blocked(plant_x, plant_y),
            "hidden base plant must not collide"
        );
        assert!(g.world.blocked(148.0, 388.0), "placed lamp must collide");
    }

    // Late joiner receives sparse pod-decor-sync.
    let cara = pod_member("p_cara", "cara", false);
    h.join_at(&cara, 50, 380.0, 355.0).unwrap();
    let cara_frames = out_frames(&h, "p_cara");
    let sync = cara_frames
        .iter()
        .find(|f| f.kind == FrameKind::PodDecorSync)
        .expect("late joiner receives pod-decor-sync");
    let sync_payload: crate::protocol::PodDecorSyncPayload = sync.payload().unwrap();
    assert_eq!(sync_payload.pods.len(), 1);
    assert_eq!(sync_payload.pods[0].region, "pod1");

    // Stale expectedRev returns pod_decor_conflict.
    let _ = out_frames(&h, "p_alice");
    h.handle_at(
        60,
        "p_alice",
        crate::protocol::Frame::new(
            FrameKind::PodDecorSet,
            serde_json::json!({ "region": "pod1", "expectedRev": 0, "decor": valid_decor }),
        ),
    );
    let alice_err = out_frames(&h, "p_alice");
    assert!(alice_err
        .iter()
        .any(|f| f.kind == FrameKind::Error
            && f.extract_str_field("code") == Some("pod_decor_conflict")));

    // Invalid placement: past walkable south wall base (beyond room.h + southExt = 208),
    // forbidden object (fountain), and past east side wall.
    for bad in [
        serde_json::json!({ "v": 1, "rug": { "pattern": "border", "theme": "coral", "x": 16, "y": 180, "w": 64, "h": 40 } }),
        serde_json::json!({ "v": 1, "ground": [{ "id": "f1", "object": "fountain", "x": 60, "y": 100 }] }),
        serde_json::json!({ "v": 1, "ground": [{ "id": "l2", "object": "floor_lamp", "x": 140, "y": 80 }] }),
    ] {
        h.handle_at(
            70,
            "p_alice",
            crate::protocol::Frame::new(
                FrameKind::PodDecorSet,
                serde_json::json!({ "region": "pod1", "expectedRev": 1, "decor": bad }),
            ),
        );
        let frames = out_frames(&h, "p_alice");
        assert!(
            frames.iter().any(|f| f.kind == FrameKind::Error),
            "invalid payload must fail: {bad}"
        );
    }

    // Dynamic seat minted by added armchair accepts Move; removing armchair unseats Alice.
    let seat_id = "pd_pod1_arm1-seat";
    assert!(h.inner.lock().unwrap().world.seat(seat_id).is_some());
    h.handle_at(
        80,
        "p_alice",
        crate::protocol::Frame::new(
            FrameKind::Move,
            serde_json::json!({ "x": 166.0, "y": 353.0, "dir": "left", "run": false }),
        ),
    );
    h.handle_at(
        140,
        "p_alice",
        crate::protocol::Frame::new(
            FrameKind::Move,
            serde_json::json!({ "x": 148.0, "y": 352.0, "dir": "right", "run": false, "seat": seat_id }),
        ),
    );
    assert_eq!(
        h.inner.lock().unwrap().participants["p_alice"].seat,
        seat_id
    );

    // Move a solid onto Alice -> pod_decor_occupied (use new lamp at Alice's x,y).
    let occupied_decor = serde_json::json!({
        "v": 1,
        "hideBasePlant": true,
        "ground": [{ "id": "occ", "object": "floor_lamp", "variant": "linen", "x": 28, "y": 112 }]
    });
    h.handle_at(
        160,
        "p_alice",
        crate::protocol::Frame::new(
            FrameKind::PodDecorSet,
            serde_json::json!({ "region": "pod1", "expectedRev": 1, "decor": occupied_decor }),
        ),
    );
    let occ_err = out_frames(&h, "p_alice");
    assert!(occ_err
        .iter()
        .any(|f| f.kind == FrameKind::Error
            && f.extract_str_field("code") == Some("pod_decor_occupied")));

    // Release pod1 after the 2s claim rate-limit window: decor MUST persist (Gather.town behavior).
    h.handle_at(
        2100,
        "p_alice",
        crate::protocol::Frame::new(FrameKind::Release, serde_json::json!({ "region": "pod1" })),
    );
    assert!(!h.inner.lock().unwrap().claims.contains_key("pod1"));
    assert!(h
        .inner
        .lock()
        .unwrap()
        .world
        .pod_decor_rev("pod1")
        .is_some());

    // Bob claims pod1 (walk through pod1's east doorway at y=330, clear of jambs 292..356).
    h.handle_at(
        2150,
        "p_bob",
        crate::protocol::Frame::new(
            FrameKind::Move,
            serde_json::json!({ "x": 320.0, "y": 330.0, "dir": "left", "run": false }),
        ),
    );
    for (i, bx) in [300.0, 280.0, 260.0, 240.0, 220.0, 200.0]
        .into_iter()
        .enumerate()
    {
        h.handle_at(
            2210 + (i as u64) * 60,
            "p_bob",
            crate::protocol::Frame::new(
                FrameKind::Move,
                serde_json::json!({ "x": bx, "y": 330.0, "dir": "left", "run": false }),
            ),
        );
    }
    h.handle_at(
        2600,
        "p_bob",
        crate::protocol::Frame::new(FrameKind::Claim, serde_json::json!({ "region": "pod1" })),
    );
    assert_eq!(h.inner.lock().unwrap().claims["pod1"].username, "bob");
    let no_chair = serde_json::json!({ "v": 1, "floorTheme": "amber" });
    h.handle_at(
        2620,
        "p_bob",
        crate::protocol::Frame::new(
            FrameKind::PodDecorSet,
            serde_json::json!({ "region": "pod1", "expectedRev": 1, "decor": no_chair }),
        ),
    );
    assert_eq!(h.inner.lock().unwrap().world.pod_decor_rev("pod1"), Some(2));
    assert!(h.inner.lock().unwrap().participants["p_alice"]
        .seat
        .is_empty());

    // Keeper map edit deleting pod1 prunes pod_decor and broadcasts null.
    h.reload_map(custom_map(), "default", 2);
    assert!(h
        .inner
        .lock()
        .unwrap()
        .world
        .pod_decor_rev("pod1")
        .is_none());
    let _ = h.flush().await;
}

#[test]
fn pod8_north_door_allows_wall_items_and_doorway_furniture() {
    let h = test_handle();
    let g = h.inner.lock().unwrap();
    // A plaque spans the centered pod8 north doorway and still fits the wall band.
    let spanning_wall: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "wall": [{ "id": "wpl1", "object": "wall_plaque", "variant": "focus", "x": 54, "y": 2 }]
    }))
    .unwrap();
    assert!(g.world.validate_pod_decor("pod8", &spanning_wall).is_ok());

    // A whiteboard now fits at y=2 inside pod8's 40px wall band, while placing
    // it past the wall base (y=12, bottom=40) is still refused for bounds.
    let fit_doc: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "wall": [{ "id": "wb1", "object": "whiteboard", "variant": "plan", "x": 10, "y": 2 }]
    }))
    .unwrap();
    assert!(g.world.validate_pod_decor("pod8", &fit_doc).is_ok());

    let tall_doc: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "wall": [{ "id": "wb2", "object": "whiteboard", "variant": "plan", "x": 10, "y": 12 }]
    }))
    .unwrap();
    assert!(g.world.validate_pod_decor("pod8", &tall_doc).is_err());

    let doorway_furniture: crate::protocol::PodDecorDoc =
        serde_json::from_value(serde_json::json!({
            "v": 1,
            "hideBasePlant": true,
            "ground": [{ "id": "lamp-door", "object": "floor_lamp", "x": 120, "y": 84 }]
        }))
        .unwrap();
    assert!(g
        .world
        .validate_pod_decor("pod1", &doorway_furniture)
        .is_ok());

    // Floor decor extends behind outward south walls (pod10) and shared lower
    // north walls (pod7 above pod10) up to the base collision slab (y <= 192).
    for pod_id in ["pod10", "pod7"] {
        let south_strip_ok: crate::protocol::PodDecorDoc =
            serde_json::from_value(serde_json::json!({
                "v": 1,
                "ground": [{ "id": "p-south", "object": "plant_small", "x": 32, "y": 175 }]
            }))
            .unwrap();
        assert!(
            g.world.validate_pod_decor(pod_id, &south_strip_ok).is_ok(),
            "{pod_id} allows floor decor behind the south wall"
        );
        let past_south_wall: crate::protocol::PodDecorDoc =
            serde_json::from_value(serde_json::json!({
                "v": 1,
                "ground": [{ "id": "p-over", "object": "plant_small", "x": 32, "y": 200 }]
            }))
            .unwrap();
        assert!(
            g.world
                .validate_pod_decor(pod_id, &past_south_wall)
                .is_err(),
            "{pod_id} rejects floor decor past the walkable south wall base"
        );
    }
}

#[test]
fn pod_decor_validates_hidden_base_props() {
    let h = test_handle();
    let g = h.inner.lock().unwrap();

    let ok_doc: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "hiddenBaseProps": ["pod1_desk_mug"]
    }))
    .unwrap();
    assert!(g.world.validate_pod_decor("pod1", &ok_doc).is_ok());

    let foreign_doc: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "hiddenBaseProps": ["pod2_desk_mug"]
    }))
    .unwrap();
    assert!(g.world.validate_pod_decor("pod1", &foreign_doc).is_err());

    let dup_doc: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "hiddenBaseProps": ["pod1_desk_mug", "pod1_desk_mug"]
    }))
    .unwrap();
    assert!(g.world.validate_pod_decor("pod1", &dup_doc).is_err());
}

#[test]
fn pod_decor_base_chair_move_is_additive_and_safe_for_old_docs() {
    let h = test_handle();
    let g = h.inner.lock().unwrap();

    // Legacy rows omit the additive field; serde defaults it to false and the
    // serialized form stays byte-compatible for unchanged pods.
    let legacy: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "floorTheme": "sage"
    }))
    .unwrap();
    assert!(!legacy.hide_base_chair);
    assert!(g.world.validate_pod_decor("pod1", &legacy).is_ok());
    let legacy_json = serde_json::to_string(&legacy).unwrap();
    assert!(!legacy_json.contains("hideBaseChair"));

    // Leaving the fixed fixture chair in place blocks a ground chair at the same spot.
    let blocked: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "ground": [{ "id": "chair1", "object": "chair", "accent": "coral", "facing": "north", "x": 64, "y": 87 }]
    }))
    .unwrap();
    assert!(g.world.validate_pod_decor("pod1", &blocked).is_err());

    // Additive hideBaseChair opts into the movable custom chair and serializes only when true.
    let moved: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "hideBaseChair": true,
        "ground": [{ "id": "chair1", "object": "chair", "accent": "coral", "facing": "north", "x": 64, "y": 87 }]
    }))
    .unwrap();
    assert!(g.world.validate_pod_decor("pod1", &moved).is_ok());
    let moved_json = serde_json::to_string(&moved).unwrap();
    assert!(moved_json.contains("\"hideBaseChair\":true"));

    // Hiding the default chair alone is also a valid intermediate state.
    let hid_only: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "hideBaseChair": true
    }))
    .unwrap();
    assert!(g.world.validate_pod_decor("pod1", &hid_only).is_ok());
}

#[test]
fn pod_decor_base_desk_move_validates_and_updates_solids() {
    let h = test_handle();
    let mut g = h.inner.lock().unwrap();

    // Omitted when unset for byte-compatible legacy docs.
    let legacy: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "floorTheme": "sand"
    }))
    .unwrap();
    assert!(legacy.base_desk_pos.is_none());
    assert!(legacy.base_desk_facing.is_none());
    assert!(legacy.base_desk_style.is_none());
    let legacy_json = serde_json::to_string(&legacy).unwrap();
    assert!(!legacy_json.contains("baseDeskPos"));
    assert!(!legacy_json.contains("baseDeskFacing"));
    assert!(!legacy_json.contains("baseDeskStyle"));

    // A whitelisted desk finish validates; an unknown finish is rejected.
    let bad_style: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "baseDeskStyle": "unobtanium"
    }))
    .unwrap();
    assert!(g.world.validate_pod_decor("pod6", &bad_style).is_err());
    let styled: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "baseDeskStyle": "walnut"
    }))
    .unwrap();
    assert!(g.world.validate_pod_decor("pod6", &styled).is_ok());

    // A desk may cover the doorway approach (auto-travel warp covers trapped
    // access), while chair overlap is still rejected.
    let doorway_covered: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "baseDeskPos": { "x": 100, "y": 60 }
    }))
    .unwrap();
    assert!(g.world.validate_pod_decor("pod6", &doorway_covered).is_ok());

    let chair_blocked: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "baseDeskPos": { "x": 64, "y": 76 }
    }))
    .unwrap();
    assert!(g.world.validate_pod_decor("pod6", &chair_blocked).is_err());

    // Valid move removes the original desk solid and blocks the new desk spot.
    let moved: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "baseDeskPos": { "x": 64, "y": 140 }
    }))
    .unwrap();
    assert!(g.world.blocked(184.0, 1169.0));
    assert!(!g.world.blocked(184.0, 1255.0));
    g.world
        .apply_pod_decor("pod6", "alice", 0, moved, &[])
        .unwrap();
    assert!(!g.world.blocked(184.0, 1169.0));
    assert!(g.world.blocked(184.0, 1255.0));

    // Invalid facings are refused; a rotated desk at an in-bounds clear slot
    // validates with the swapped tabletop support envelope.
    let bad_facing: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "baseDeskFacing": "diagonal"
    }))
    .unwrap();
    assert!(g.world.validate_pod_decor("pod6", &bad_facing).is_err());
    let unplaced_rotation: crate::protocol::PodDecorDoc =
        serde_json::from_value(serde_json::json!({
            "v": 1,
            "baseDeskFacing": "west"
        }))
        .unwrap();
    assert!(g
        .world
        .validate_pod_decor("pod6", &unplaced_rotation)
        .is_err());
    let rotated: crate::protocol::PodDecorDoc = serde_json::from_value(serde_json::json!({
        "v": 1,
        "baseDeskPos": { "x": 94, "y": 76 },
        "baseDeskFacing": "west"
    }))
    .unwrap();
    assert!(g.world.validate_pod_decor("pod6", &rotated).is_ok());
}

#[tokio::test]
async fn pod_decor_moving_base_chair_swaps_its_seat_and_reset_restores_it() {
    let h = test_handle();
    let alice = pod_member("p_alice", "alice", false);
    h.join_at(&alice, 10, 184.0, 355.0).unwrap();
    h.handle_at(
        20,
        "p_alice",
        crate::protocol::Frame::new(FrameKind::Claim, serde_json::json!({ "region": "pod1" })),
    );
    let _ = out_frames(&h, "p_alice");

    let decor = serde_json::json!({
        "v": 1,
        "hideBaseChair": true,
        "ground": [{ "id": "chair1", "object": "chair", "accent": "coral", "facing": "north", "x": 64, "y": 87 }]
    });
    h.handle_at(
        40,
        "p_alice",
        crate::protocol::Frame::new(
            FrameKind::PodDecorSet,
            serde_json::json!({ "region": "pod1", "expectedRev": 0, "decor": decor }),
        ),
    );
    let frames = out_frames(&h, "p_alice");
    assert!(
        !frames.iter().any(|f| f.kind == FrameKind::Error),
        "moving the base chair must validate without errors"
    );
    {
        let g = h.inner.lock().unwrap();
        assert_eq!(g.world.pod_decor_rev("pod1"), Some(1));
        assert!(
            g.world.seat("pod1_chair-seat").is_none(),
            "the fixture chair seat is removed when the base chair is hidden"
        );
        assert!(
            g.world.seat("pd_pod1_chair1-seat").is_some(),
            "the movable chair publishes its own seat"
        );
    }

    h.handle_at(
        50,
        "p_alice",
        crate::protocol::Frame::new(
            FrameKind::PodDecorReset,
            serde_json::json!({ "region": "pod1", "expectedRev": 1 }),
        ),
    );
    let _ = out_frames(&h, "p_alice");
    {
        let g = h.inner.lock().unwrap();
        assert!(
            g.world.seat("pod1_chair-seat").is_some(),
            "reset restores the fixture chair seat"
        );
        assert!(g.world.seat("pd_pod1_chair1-seat").is_none());
    }
}

#[tokio::test]
async fn flush_persists_queued_pod_decor_and_reload_respects_decor_and_sfu_revokes() {
    let h = test_handle();
    let revoked: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let revoked_sink = revoked.clone();
    h.set_sfu_revoker(Arc::new(move |_cfg, targets| {
        revoked_sink.lock().unwrap().extend(targets);
    }));

    let alice = pod_member("p_alice", "alice", false);
    h.join_at(&alice, 10, 184.0, 355.0).unwrap();
    h.handle_at(
        20,
        "p_alice",
        crate::protocol::Frame::new(FrameKind::Claim, serde_json::json!({ "region": "pod1" })),
    );
    let decor = serde_json::json!({
        "v": 1,
        "floorTheme": "sage",
        "hideBasePlant": true,
        "ground": [
            { "id": "lamp1", "object": "floor_lamp", "variant": "linen", "x": 28, "y": 148 },
            { "id": "arm1", "object": "armchair", "accent": "amber", "facing": "east", "x": 28, "y": 112 }
        ]
    });
    h.handle_at(
        40,
        "p_alice",
        crate::protocol::Frame::new(
            FrameKind::PodDecorSet,
            serde_json::json!({ "region": "pod1", "expectedRev": 0, "decor": decor }),
        ),
    );
    // Simulate a queued pod_decor write stranded under retry backoff before shutdown flush.
    {
        let mut g = h.inner.lock().unwrap();
        g.pending_pod_decor
            .push(pod_decor::PendingPodDecorWrite::Upsert(
                crate::db::PodDecorRow {
                    region_id: "pod1".into(),
                    updated_by: "alice".into(),
                    revision: 99,
                    decor_json: serde_json::to_string(&decor).unwrap(),
                    updated_at: crate::db::now_secs(),
                },
            ));
    }
    h.flush().await;
    let rows = Db::open(&h.cfg.data_dir).unwrap().load_pod_decor().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].revision, 99, "flush() persists pending_pod_decor");

    // Sit Alice on the custom pod_decor armchair via the fast inbound move path.
    let seat_id = "pd_pod1_arm1-seat";
    let step1 = br#"{"v":1,"t":"move","x":166.0,"y":353.0,"dir":"left","run":false}"#;
    h.handle_inbound_at(80, "p_alice", Frame::parse_inbound_fast(step1).unwrap());
    let sit = br#"{"v":1,"t":"move","x":148.0,"y":352.0,"dir":"right","run":false,"seat":"pd_pod1_arm1-seat"}"#;
    h.handle_inbound_at(140, "p_alice", Frame::parse_inbound_fast(sit).unwrap());
    assert_eq!(
        h.inner.lock().unwrap().participants["p_alice"].seat,
        seat_id
    );

    // Reloading an equivalent map keeps Alice seated on her valid pod_decor chair
    // and prunes a last_position inside the custom placed lamp solid.
    {
        let mut g = h.inner.lock().unwrap();
        g.last_positions.insert("ghost".into(), (148.0, 388.0));
        g.sfu = Some(crate::sfu::SfuConfig {
            url: "ws://127.0.0.1:7880".into(),
            api_url: "http://127.0.0.1:7880".into(),
            api_key: "key".into(),
            api_secret: "secret-secret-secret-secret-1234".into(),
            ttl_seconds: 600,
            opt_in_scopes: vec!["pod1".to_string()],
        });
        g.pending_sfu_revokes
            .push(("room-old".into(), "alice-old".into()));
    }
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf();
    let fixtures = std::fs::read_to_string(root.join("maps/layout-fixtures.json")).unwrap();
    h.reload_map_with_fixtures(h.map_snapshot(), Some(&fixtures), "default", 2);
    {
        let g = h.inner.lock().unwrap();
        assert_eq!(
            g.participants["p_alice"].seat, seat_id,
            "reload preserves valid Home pod decor seat"
        );
        assert!(
            !g.last_positions.contains_key("ghost"),
            "reload prunes last_positions inside Home pod decor solids"
        );
        assert!(
            g.pending_sfu_revokes.is_empty(),
            "reload drains pending_sfu_revokes"
        );
    }
    assert!(
        revoked
            .lock()
            .unwrap()
            .iter()
            .any(|(r, id)| r == "room-old" && id == "alice-old"),
        "reload dispatches SFU revocations through the adapter"
    );
}

#[test]
fn outbox_coalesces_stale_poses_per_uid_into_single_latest_batch() {
    let h = test_handle();
    h.join_at(&session(), 100, 1250.0, 520.0).unwrap();
    participant_with_empty_outbox(&h);
    {
        let g = h.inner.lock().unwrap();
        let p = g.participants.get("p1").unwrap();
        for step in 0..5 {
            p.outbox.enqueue_pose(
                crate::protocol::PoseDeltaPayload {
                    u: 42,
                    x: 100.0 + step as f64,
                    y: 200.0,
                    d: 1,
                    r: true,
                },
                true,
            );
        }
        p.outbox.enqueue_pose(
            crate::protocol::PoseDeltaPayload {
                u: 99,
                x: 300.0,
                y: 400.0,
                d: -1,
                r: false,
            },
            true,
        );
    }
    assert_eq!(
        h.metrics
            .outbox_poses_coalesced
            .load(std::sync::atomic::Ordering::Relaxed),
        4
    );
    let drained = h.drain("p1").unwrap();
    assert_eq!(drained.len(), 1, "all coalesced poses pack into one batch");
    let OutEvent::Binary(bytes) = &drained[0] else {
        panic!("expected binary pose batch");
    };
    let decoded = crate::protocol::decode_pose_batch_bin(bytes).expect("valid pose-bin");
    assert_eq!(decoded.len(), 2);
    let p42 = decoded.iter().find(|p| p.u == 42).unwrap();
    assert_eq!(p42.x, 104.0);
}

#[test]
fn roster_snapshot_join_breaks_legacy_per_frame_ceiling() {
    let mut cfg = (*test_handle().cfg).clone();
    cfg.limits.max_participants = 300;
    let h = {
        let map = Arc::new(crate::map::MapDoc::load(&cfg.map_file).unwrap());
        let db = crate::db::Db::open(&cfg.data_dir).unwrap();
        let sessions = Store::from_db(db.clone());
        Arc::new(SpaceHandle::with_db(
            Arc::new(cfg),
            map,
            sessions,
            vec![],
            vec![],
            db,
        ))
    };
    let now = std::time::SystemTime::now();
    let mk = |i: usize| Session {
        id: format!("p_{i}"),
        username: format!("user{i}"),
        name: format!("User {i}"),
        hue: "hsl(30,55%,45%)".into(),
        is_admin: false,
        created: now,
        expires: now + std::time::Duration::from_secs(3600),
    };
    let caps = JoinCapabilities {
        pose_batch: true,
        pose_bin: true,
        roster_snapshot: true,
    };
    for i in 0..140 {
        h.join_at_with_caps(&mk(i), 100 + i as u64, 1250.0, 520.0, caps)
            .unwrap();
        let _ = h.drain(&format!("p_{i}"));
    }
    h.join_at_with_caps(&mk(140), 500, 1250.0, 520.0, caps)
        .unwrap();
    let drained = h.drain("p_140").unwrap();
    let snaps: Vec<crate::protocol::RosterSnapshotPayload> = drained
        .iter()
        .filter_map(|ev| match ev {
            OutEvent::Frame(t) => {
                let f = crate::protocol::Frame::parse(t.as_bytes()).ok()?;
                (f.kind == FrameKind::RosterSnapshot)
                    .then(|| f.payload::<crate::protocol::RosterSnapshotPayload>().ok())?
            }
            _ => None,
        })
        .collect();
    assert!(snaps.len() >= 3, "140 peers split across 64-peer chunks");
    let total_peers: usize = snaps.iter().map(|s| s.peers.len()).sum();
    assert_eq!(total_peers, 140);
    assert!(snaps.last().unwrap().complete);
}

#[test]
fn delta_claims_and_bans_persist_without_full_table_replace() {
    let h = test_handle();
    h.seed_ban("banned_user");
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(h.flush());
    let loaded = h.db().load_bans().unwrap();
    assert!(loaded.iter().any(|b| b.username == "banned_user"));
    h.db()
        .delete_ban(crate::persistence::SPACE_ID, "banned_user")
        .unwrap();
    assert!(h.db().load_bans().unwrap().is_empty());
}
