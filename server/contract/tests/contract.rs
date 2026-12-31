use voffice_contract::*;

#[test]
fn golden_fixtures_match_committed_fixture_file() {
    let generated = golden_fixtures();
    let committed: WireFixture =
        serde_json::from_str(include_str!("../../tests/wire-fixtures.json")).unwrap();
    assert_eq!(
        serde_json::to_value(&generated).unwrap(),
        serde_json::to_value(&committed).unwrap(),
        "wire fixtures drifted — run `npm run contract:gen`"
    );
}

#[test]
fn every_golden_frame_parses_and_is_valid_utf8() {
    for sample in golden_fixtures().samples {
        let text = serde_json::to_string(&sample).unwrap();
        let parsed = Frame::parse(text.as_bytes()).unwrap();
        assert_eq!(parsed.v, VERSION);
    }
}

#[test]
fn frame_specs_cover_every_frame_kind() {
    for kind in FrameKind::ALL {
        assert!(
            FRAME_SPECS.iter().any(|s| &s.kind == kind),
            "missing FRAME_SPECS for {kind:?}"
        );
        assert!(
            FrameKind::ALL.iter().any(|k| k.as_str() == kind.as_str()),
            "kind string missing"
        );
    }
    assert_eq!(FRAME_SPECS.len(), FrameKind::ALL.len());
}

#[test]
fn unknown_version_and_unknown_kind_are_refused() {
    let v2 = br#"{"v":2,"t":"join","x":0,"y":0}"#;
    assert_eq!(Frame::parse(v2).unwrap_err(), FrameError::UnknownVersion(2));
    let bad_kind = br#"{"v":1,"t":"teleport"}"#;
    assert_eq!(Frame::parse(bad_kind).unwrap_err(), FrameError::BadFrame);
}

#[test]
fn error_codes_are_unique_and_match_snake_case() {
    let mut seen = std::collections::BTreeSet::new();
    for code in WireErrorCode::ALL {
        let s = code.as_str();
        assert!(seen.insert(s), "duplicate error code {s}");
        assert!(s.chars().all(|c| c.is_ascii_lowercase() || c == '_'));
    }
}

#[test]
fn pod_decor_catalog_aligns_with_prop_catalog_and_excludes_reserved_objects() {
    let props = prop_catalog();
    let decor = pod_decor_catalog();
    assert!(!decor.objects.is_empty());
    assert!(!decor.accent_keys.is_empty());
    for forbidden in [
        "desk",
        "fountain",
        "long_table",
        "vending_machine",
        "barista_boy",
        "spawn_corgi",
        "sleeping_cat",
        "window",
        "presentation_screen",
    ] {
        assert!(
            !decor.objects.contains_key(forbidden),
            "{forbidden} must not be decoratable"
        );
    }
    for (id, entry) in &decor.objects {
        let prop = props
            .get(id)
            .unwrap_or_else(|| panic!("pod decor object {id} missing from prop_catalog.json"));
        assert_eq!(entry.surface, prop.surface, "surface mismatch for {id}");
        assert_eq!(entry.solid, prop.solid, "solid mismatch for {id}");
        assert!(entry.w > 0.0 && entry.h > 0.0);
    }
    // Canonical seat anchor derives consistent visual sitY/sitZ and stand vectors.
    let armchair = props.get("armchair").expect("armchair in prop catalog");
    let arm_seat = derive_seat_anchor(200.0, 300.0, "east", &armchair.seats[0], true);
    assert!(
        arm_seat.sit_y < arm_seat.sy,
        "seatSurface lifts sitY upward"
    );
    assert_eq!(arm_seat.sit_z, 1.0, "sitZ = max(0, surface.z - 12)");
    assert!(
        arm_seat.stand_x > arm_seat.sx,
        "front-mode east-facing armchair stands east"
    );
    let chair = props.get("chair").expect("chair in prop catalog");
    let chair_seat = derive_seat_anchor(200.0, 300.0, "east", &chair.seats[0], true);
    assert!(
        chair_seat.stand_x < chair_seat.sx,
        "behind-mode east-facing chair stands west"
    );
}

#[test]
fn fast_inbound_decoder_borrows_plain_moves_and_defers_non_moves() {
    let plain =
        br#"{"v":1,"t":"move","x":123.5,"y":456.25,"dir":"right","run":true,"seat":"pod1_chair-seat"}"#;
    match Frame::parse_inbound_fast(plain).expect("plain move decodes") {
        FastInbound::Move(m) => {
            assert_eq!(m.x, 123.5);
            assert_eq!(m.y, 456.25);
            assert_eq!(m.dir, "right");
            assert!(matches!(m.dir, std::borrow::Cow::Borrowed(_)));
            assert!(m.run);
            assert_eq!(m.seat, "pod1_chair-seat");
        }
        FastInbound::Frame(_) => panic!("expected fast move path"),
    }

    let defaults = br#"{"t":"move","x":1,"y":2,"extra":true}"#;
    match Frame::parse_inbound_fast(defaults).expect("defaults + extra fields accepted") {
        FastInbound::Move(m) => {
            assert_eq!(m.x, 1.0);
            assert_eq!(m.y, 2.0);
            assert_eq!(m.dir, "");
            assert!(!m.run);
            assert_eq!(m.seat, "");
        }
        FastInbound::Frame(_) => panic!("expected fast move path"),
    }

    let escaped = br#"{"v":1,"t":"move","x":1,"y":2,"dir":"ri\u0067ht"}"#;
    match Frame::parse_inbound_fast(escaped).expect("escaped dir accepted") {
        FastInbound::Move(m) => assert_eq!(m.dir, "right"),
        FastInbound::Frame(_) => panic!("expected fast move path"),
    }

    let warp = br#"{"v":1,"t":"move","x":10,"y":20,"warp":true}"#;
    match Frame::parse_inbound_fast(warp).expect("warp move decodes") {
        FastInbound::Move(m) => {
            assert_eq!((m.x, m.y), (10.0, 20.0));
            assert!(m.warp);
        }
        FastInbound::Frame(_) => panic!("expected fast move path"),
    }

    let wrong_v = br#"{"v":2,"t":"move","x":1,"y":2}"#;
    assert_eq!(
        Frame::parse_inbound_fast(wrong_v).unwrap_err(),
        FrameError::UnknownVersion(2)
    );

    let chat = br#"{"v":1,"t":"chat","kind":"nearby","text":"move"}"#;
    match Frame::parse_inbound_fast(chat).expect("chat parses via generic Frame") {
        FastInbound::Frame(f) => assert_eq!(f.kind, FrameKind::Chat),
        FastInbound::Move(_) => panic!("chat must not match fast move path"),
    }
}
