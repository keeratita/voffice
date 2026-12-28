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
