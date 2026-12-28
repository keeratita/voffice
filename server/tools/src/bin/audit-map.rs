//! Standalone Rust map/golden verifier replacing `scripts/geometry.py`.
//!
//! Calls `voffice_server:map` directly so the pipeline audit and server
//! boot gate share a single authoritative geometry engine, while also
//! verifying logical region disjointness and golden summary totals.

use anyhow::{bail, Context, Result};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use voffice_server::map::{assert_matches_golden, audit_with, AuditProfile, MapDoc};

fn rects_overlap(a: [f64; 4], b: [f64; 4]) -> bool {
    let [ax, ay, aw, ah] = a;
    let [bx, by, bw, bh] = b;
    ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by
}

fn check_regions_disjoint(doc: &MapDoc, failures: &mut Vec<String>) {
    for i in 0..doc.regions.len() {
        for j in (i + 1)..doc.regions.len() {
            let a = &doc.regions[i];
            let b = &doc.regions[j];
            if rects_overlap([a.x, a.y, a.w, a.h], [b.x, b.y, b.w, b.h]) {
                failures.push(format!("FAIL region_disjoint_{}_{}", a.id, b.id));
            }
        }
    }
}

fn check_golden_totals(
    doc: &MapDoc,
    map_path: &Path,
    golden_path: &Path,
    failures: &mut Vec<String>,
) -> Result<()> {
    let raw = fs::read_to_string(golden_path)
        .with_context(|| format!("read golden {}", golden_path.display()))?;
    let golden: Value = serde_json::from_str(&raw).context("parse golden JSON")?;
    let Some(gt) = golden.get("totals").and_then(Value::as_object) else {
        return Ok(());
    };

    let mut kind_counts: HashMap<&str, usize> = HashMap::new();
    let mut doors_count = 0usize;
    let mut connecting_doors = 0usize;
    for r in &doc.rooms {
        *kind_counts.entry(r.kind.as_str()).or_insert(0) += 1;
        if !r.doors.is_empty() {
            for d in &r.doors {
                doors_count += 1;
                if d.connecting {
                    connecting_doors += 1;
                }
            }
        } else if !r.door.is_empty() {
            doors_count += 1;
            if r.kind == "coffee" {
                connecting_doors += 1;
            }
        }
    }

    let open_regions = doc.regions.iter().filter(|rg| rg.kind == "open").count();
    let mut computed: HashMap<&str, usize> = HashMap::new();
    computed.insert("rooms", doc.rooms.len());
    computed.insert("large", kind_counts.get("large").copied().unwrap_or(0));
    computed.insert("meeting", kind_counts.get("meeting").copied().unwrap_or(0));
    computed.insert("pod", kind_counts.get("pod").copied().unwrap_or(0));
    computed.insert("booth", kind_counts.get("booth").copied().unwrap_or(0));
    computed.insert("coffee", kind_counts.get("coffee").copied().unwrap_or(0));
    computed.insert("doors", doors_count);
    computed.insert("connectingDoors", connecting_doors);
    computed.insert("solids", doc.solids.len());
    computed.insert("regions", doc.regions.len());
    computed.insert("openRegions", open_regions);

    // Optional sibling layout-fixtures.json gives prop/seat totals when present.
    let fixtures_path = map_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("layout-fixtures.json");
    if fixtures_path.is_file() {
        if let Ok(fix_raw) = fs::read_to_string(&fixtures_path) {
            if let Ok(fix) = serde_json::from_str::<Value>(&fix_raw) {
                if let Some(props) = fix.get("props").and_then(Value::as_array) {
                    let ground_props = props
                        .iter()
                        .filter(|p| p.get("surface").and_then(Value::as_str) == Some("ground"))
                        .count();
                    computed.insert("groundProps", ground_props);
                }
                if let Some(seats) = fix.get("seats").and_then(Value::as_array) {
                    computed.insert("seats", seats.len());
                }
            }
        }
    }

    for (key, want) in computed {
        if let Some(got_val) = gt.get(key) {
            let got = got_val.as_u64().map(|v| v as usize);
            if got != Some(want) {
                failures.push(format!("FAIL golden_total_{key}: {got_val} vs {want}"));
            }
        }
    }
    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() {
        bail!("usage: audit-map <map.json> [--golden <golden.json>]");
    }
    let map_path = PathBuf::from(&args[0]);
    let mut golden_path: Option<PathBuf> = None;
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--golden" => {
                let next = args
                    .get(i + 1)
                    .context("--golden requires a path argument")?;
                golden_path = Some(PathBuf::from(next));
                i += 2;
            }
            other => bail!("unknown argument: {other}"),
        }
    }

    let doc = MapDoc::load(&map_path).with_context(|| format!("load {}", map_path.display()))?;
    let mut failures = Vec::new();
    check_regions_disjoint(&doc, &mut failures);

    let profile = AuditProfile::from_doc(&doc);
    if let Err(err) = audit_with(&doc, profile) {
        failures.push(format!("FAIL map_audit: {err}"));
    }

    if let Some(ref gp) = golden_path {
        if let Err(err) = assert_matches_golden(&doc, gp) {
            failures.push(format!("FAIL golden_parity: {err}"));
        }
        check_golden_totals(&doc, &map_path, gp, &mut failures)?;
    }

    if !failures.is_empty() {
        for line in &failures {
            println!("{line}");
        }
        bail!("audit-map failed with {} error(s)", failures.len());
    }

    println!(
        "audit-map ok: {} rooms, {} regions, {} solids, {} walls",
        doc.rooms.len(),
        doc.regions.len(),
        doc.solids.len(),
        doc.derive_walls().len()
    );
    Ok(())
}
