//! Regression: the browser Map Editor adapts `maps/layout-v2.json` to a
//! v3 spec before calling `/admin/maps/default/validate`. The authoritative
//! Rust compiler must accept that upgraded spec with zero diagnostics.

use serde_json::{json, Value};

#[test]
fn upgraded_office_v3_spec_compiles_without_diagnostics() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../maps/layout-v2.json");
    let raw = std::fs::read_to_string(path).expect("committed layout-v2 source");
    let mut spec: Value = serde_json::from_str(&raw).unwrap();
    let root = spec.as_object_mut().unwrap();
    root.insert("schema".into(), json!("voffice-layout/3"));
    root.insert("version".into(), json!(3));
    root.insert(
        "meta".into(),
        json!({
            "mapId": "default",
            "revision": 1,
            "name": "vOffice Office",
            "profile": "custom"
        }),
    );
    // Mirror upgradeSpecV2toV3: legacy `door`/`doorW` become a `doors` array.
    for room in root["rooms"].as_array_mut().unwrap() {
        let r = room.as_object_mut().unwrap();
        let kind = r
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let doors = if let Some(arr) = r.get("doors").and_then(Value::as_array) {
            arr.clone()
        } else if let Some(door) = r.remove("door") {
            let width = r
                .remove("doorW")
                .or_else(|| door.get("width").cloned())
                .unwrap_or_else(|| json!(64));
            let side = door.get("side").cloned().unwrap_or_else(|| json!("south"));
            let mut d = json!({ "side": side, "width": width });
            if kind == "coffee" {
                d["connecting"] = json!(true);
            }
            vec![d]
        } else {
            Vec::new()
        };
        r.remove("doorW");
        r.insert("doors".into(), Value::Array(doors));
    }

    let compiled = voffice_server::map_compiler::compile_spec_json(&spec.to_string())
        .unwrap_or_else(|diags| panic!("office v3 spec rejected: {diags:?}"));
    assert_eq!(compiled.summary["rooms"], 43);
    assert!(
        compiled.summary["seats"].as_u64().unwrap_or(0) > 0,
        "office chairs should produce seats"
    );
}
