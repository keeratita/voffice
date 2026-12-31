//! Architecture dependency gates: the physical domain/app/
//! infra split must remain real — pure domain has no transport/IO crates or
//! app/infra imports, app has no HTTP/WS transport crates, and infra keeps
//! the route wrappers. Like the client's no-RxJS gate this is a failing test.

use std::fs;
use std::path::{Path, PathBuf};

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).to_path_buf()
}

fn rs_files(dir: &str) -> Vec<(String, String)> {
    fn walk(base: &Path, path: &Path, acc: &mut Vec<(String, String)>) {
        for entry in fs::read_dir(path).unwrap() {
            let full = entry.unwrap().path();
            if full.is_dir() {
                walk(base, &full, acc);
            } else if full.extension().and_then(|e| e.to_str()) == Some("rs") {
                let rel = full.strip_prefix(base).unwrap().display().to_string();
                acc.push((rel, fs::read_to_string(&full).unwrap()));
            }
        }
    }
    let dir_path = root().join("src").join(dir);
    let mut acc = Vec::new();
    walk(&dir_path, &dir_path, &mut acc);
    acc.sort_by(|a, b| a.0.cmp(&b.0));
    acc
}

fn code_lines(src: &str) -> impl Iterator<Item = &str> {
    src.lines().filter(|line| {
        let trimmed = line.trim_start();
        !trimmed.starts_with("//") && !trimmed.starts_with("/*") && !trimmed.starts_with('*')
    })
}

fn scan(dir: &str, forbidden: &[&str]) -> Vec<String> {
    let mut hits = Vec::new();
    for (file, text) in rs_files(dir) {
        for (n, line) in code_lines(&text).enumerate() {
            for token in forbidden {
                if line.contains(token) {
                    hits.push(format!("{dir}/{file}:{}: {token} ← {}", n + 1, line.trim()));
                }
            }
        }
    }
    hits
}

#[test]
fn domain_layer_is_pure_deterministic_rules_only() {
    let files = rs_files("domain");
    let names: Vec<&str> = files.iter().map(|(f, _)| f.as_str()).collect();
    for expected in [
        "mod.rs",
        "collision.rs",
        "identity.rs",
        "rate.rs",
        "voice_policy.rs",
        "generated_layout_rules.rs",
    ] {
        assert!(
            names.contains(&expected),
            "missing domain module {expected}"
        );
    }
    let hits = scan(
        "domain",
        &[
            "axum::",
            "use axum",
            "tokio::",
            "use tokio",
            "serde::",
            "use serde",
            "rusqlite",
            "sqlx",
            "std::fs",
            "std::net",
            "reqwest",
            "hyper",
            "tracing::",
            "crate::app",
            "crate::infra",
            "std::thread",
        ],
    );
    assert!(
        hits.is_empty(),
        "domain dependency leak:\n{}",
        hits.join("\n")
    );
}

#[test]
fn app_layer_has_no_http_or_ws_transport_crates() {
    let files = rs_files("app");
    let names: Vec<&str> = files.iter().map(|(f, _)| f.as_str()).collect();
    for expected in [
        "mod.rs",
        "accounts.rs",
        "db.rs",
        "limits.rs",
        "persistence.rs",
        "session.rs",
        "space.rs",
    ] {
        assert!(names.contains(&expected), "missing app module {expected}");
    }
    let hits = scan(
        "app",
        &[
            "axum::",
            "use axum",
            "tower_http",
            "use tower",
            "hyper::",
            "cookie::",
            "use cookie",
            "crate::infra",
            "crate::auth",
            "crate::invites",
            "crate::ws",
            "crate::rtc",
        ],
    );
    assert!(hits.is_empty(), "app transport leak:\n{}", hits.join("\n"));
}

#[test]
fn infra_layer_owns_http_ws_adapters_and_shared_routes() {
    let files = rs_files("infra");
    let names: Vec<&str> = files.iter().map(|(f, _)| f.as_str()).collect();
    for expected in [
        "mod.rs",
        "auth.rs",
        "config.rs",
        "invites.rs",
        "map.rs",
        "metrics.rs",
        "rtc.rs",
        "ws.rs",
    ] {
        assert!(names.contains(&expected), "missing infra module {expected}");
    }
    // Thin edges: the actual Axum routers/WS pump live here, not app/domain.
    let auth = fs::read_to_string(root().join("src/infra/auth.rs")).unwrap();
    let ws = fs::read_to_string(root().join("src/infra/ws.rs")).unwrap();
    assert!(auth.contains("pub async fn signup"));
    assert!(auth.contains("axum::"));
    assert!(ws.contains("WebSocketUpgrade"));
}

#[test]
fn generated_layout_rules_are_consumed_by_pipeline_derivations() {
    let rules = fs::read_to_string(root().join("src/domain/generated_layout_rules.rs")).unwrap();
    assert!(rules.contains("pub const VOICE_MAX_SCOPE: usize = 10;"));
    assert!(rules.contains("pub const EXPECTED_POD: usize = 30;"));
    assert!(rules.contains("pub const DOOR_WIDTHS"));
    // server consumers use the generated module rather than literals
    let map = fs::read_to_string(root().join("src/infra/map.rs")).unwrap();
    assert!(map.contains("use crate::domain::generated_layout_rules as rules;"));
    assert!(map.contains("rules::DOOR_WIDTHS"));
    assert!(map.contains("rules::north_face_height"));
    let compiler = fs::read_to_string(root().join("src/infra/map_compiler.rs")).unwrap();
    assert!(compiler.contains("use crate::domain::generated_layout_rules as rules;"));
    assert!(!compiler.contains("const SOUTH_CUTAWAY"));
    assert!(!compiler.contains("const COLLIDER_R"));
    assert!(!compiler.contains("const R_CLEAR"));
    let voice = fs::read_to_string(root().join("src/domain/voice_policy.rs")).unwrap();
    assert!(voice.contains("generated_layout_rules::VOICE_MAX_SCOPE"));
    // JS layout compiler consumes the generated TS table; Rust `audit-map`
    // replaces the removed Python audit and reuses `voffice_server:map`.
    let repo = root().parent().unwrap().to_path_buf();
    let layout_facade = fs::read_to_string(repo.join("scripts/lib/layout.mjs")).unwrap();
    assert!(layout_facade.contains("client/src/map/compiler/layout.ts"));
    let layout = fs::read_to_string(repo.join("client/src/map/compiler/layout.ts")).unwrap();
    assert!(layout.contains("../contracts/layout-rules.generated.ts"));
    assert!(layout.contains("ROOM_DOOR_WIDTHS"));
    assert!(!repo.join("scripts/geometry.py").exists());
    assert!(!repo.join("scripts/generated_rules.py").exists());
    let audit_rs = fs::read_to_string(repo.join("server/tools/src/bin/audit-map.rs")).unwrap();
    assert!(audit_rs.contains("voffice_server::map::"));
    let ts =
        fs::read_to_string(repo.join("client/src/contracts/layout-rules.generated.ts")).unwrap();
    assert!(ts.contains("VOICE_POLICY"));
    assert!(ts.contains("EXPECTED_ROOM_COUNTS"));
    let client_geom = fs::read_to_string(repo.join("client/src/map/geometry.ts")).unwrap();
    assert!(client_geom.contains("validateRoomRules"));
    assert!(client_geom.contains("../contracts/layout-rules.generated"));
}

#[test]
fn runtime_errors_use_the_single_server_error_catalog() {
    // All HTTP/WS error codes/messages live in `server/src/messages.rs`
    // (codes backed by the contract `WireErrorCode` enum). Catch raw literals
    // creeping back into application/infrastructure code.
    let mut hits = Vec::new();
    for dir in ["app", "infra"] {
        for (file, text) in rs_files(dir) {
            for (n, line) in code_lines(&text).enumerate() {
                for token in [
                    "err(\"",
                    "err_frame(\"",
                    "\"error\": \"",
                    "\"message\": \"",
                    "unprocessable(\"",
                ] {
                    if line.contains(token) {
                        hits.push(format!("{dir}/{file}:{}: {token} ← {}", n + 1, line.trim()));
                    }
                }
            }
        }
    }
    assert!(
        hits.is_empty(),
        "raw runtime error literals:\n{}",
        hits.join("\n")
    );
}
