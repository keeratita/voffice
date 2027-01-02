//! Deterministic contract emitter: generates the client TS types/runtime
//! validators (`client/src/wire.ts`) and the golden wire fixtures from the
//! Rust contract types. `--check` exits non-zero on drift.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde_json::{json, Map, Value};
use voffice_contract::*;

fn schemas() -> Vec<(&'static str, Value)> {
    macro_rules! s {
        ($name:ident) => {
            serde_json::to_value(schemars::schema_for!($name)).unwrap()
        };
    }
    vec![
        ("JoinPayload", s!(JoinPayload)),
        ("JoinResumePayload", s!(JoinResumePayload)),
        ("RosterSnapshotPayload", s!(RosterSnapshotPayload)),
        ("DrainingPayload", s!(DrainingPayload)),
        ("HbPayload", s!(HbPayload)),
        ("WelcomePayload", s!(WelcomePayload)),
        ("MapUpdatePayload", s!(MapUpdatePayload)),
        ("MovePayload", s!(MovePayload)),
        ("PresencePayload", s!(PresencePayload)),
        ("PoseBatchPayload", s!(PoseBatchPayload)),
        ("PoseDeltaPayload", s!(PoseDeltaPayload)),
        ("ScopePayload", s!(ScopePayload)),
        ("TeardownPayload", s!(TeardownPayload)),
        ("AttachmentWire", s!(AttachmentWire)),
        ("ChatPayload", s!(ChatPayload)),
        ("ChatOutPayload", s!(ChatOutPayload)),
        ("WhisperPayload", s!(WhisperPayload)),
        ("WhisperOutPayload", s!(WhisperOutPayload)),
        ("ChatAckPayload", s!(ChatAckPayload)),
        ("ChatEditPayload", s!(ChatEditPayload)),
        ("ChatEditOutPayload", s!(ChatEditOutPayload)),
        ("ChatDeletePayload", s!(ChatDeletePayload)),
        ("ChatDeleteOutPayload", s!(ChatDeleteOutPayload)),
        ("ReactionPayload", s!(ReactionPayload)),
        ("ReactionOutPayload", s!(ReactionOutPayload)),
        ("ChatSearchPayload", s!(ChatSearchPayload)),
        ("ChatSearchResultsPayload", s!(ChatSearchResultsPayload)),
        ("HistoryRequestPayload", s!(HistoryRequestPayload)),
        ("HistoryPagePayload", s!(HistoryPagePayload)),
        ("DmThreadWire", s!(DmThreadWire)),
        ("DmThreadsRequestPayload", s!(DmThreadsRequestPayload)),
        ("DmThreadsPayload", s!(DmThreadsPayload)),
        ("DmHistoryRequestPayload", s!(DmHistoryRequestPayload)),
        ("DmHistoryPagePayload", s!(DmHistoryPagePayload)),
        ("TypingPayload", s!(TypingPayload)),
        ("TypingOutPayload", s!(TypingOutPayload)),
        ("PokePayload", s!(PokePayload)),
        ("PokeOutPayload", s!(PokeOutPayload)),
        ("ClaimPayload", s!(ClaimPayload)),
        ("ClaimsPayload", s!(ClaimsPayload)),
        ("PodLockPayload", s!(PodLockPayload)),
        ("KnockPayload", s!(KnockPayload)),
        ("KnockOutPayload", s!(KnockOutPayload)),
        ("KnockResultPayload", s!(KnockResultPayload)),
        ("PodGuestPayload", s!(PodGuestPayload)),
        ("PodRugWire", s!(PodRugWire)),
        ("PodWallItemWire", s!(PodWallItemWire)),
        ("PodTabletopItemWire", s!(PodTabletopItemWire)),
        ("PodGroundItemWire", s!(PodGroundItemWire)),
        ("PodDecorDoc", s!(PodDecorDoc)),
        ("PodDecorSetPayload", s!(PodDecorSetPayload)),
        ("PodDecorResetPayload", s!(PodDecorResetPayload)),
        ("PodDecorPayload", s!(PodDecorPayload)),
        ("PodDecorEntryWire", s!(PodDecorEntryWire)),
        ("PodDecorSyncPayload", s!(PodDecorSyncPayload)),
        ("RelayPayload", s!(RelayPayload)),
        ("MediaStatePayload", s!(MediaStatePayload)),
        ("StatusPayload", s!(StatusPayload)),
        ("StageActionPayload", s!(StageActionPayload)),
        ("StagePayload", s!(StagePayload)),
        ("ShareRequestPayload", s!(ShareRequestPayload)),
        ("ShareEventPayload", s!(ShareEventPayload)),
        ("SfuGrantPayload", s!(SfuGrantPayload)),
        ("AvatarPayload", s!(AvatarPayload)),
        ("ModPayload", s!(ModPayload)),
        ("BansPayload", s!(BansPayload)),
        ("BansRequestPayload", s!(BansRequestPayload)),
        ("RolePayload", s!(RolePayload)),
        ("RolesPayload", s!(RolesPayload)),
        ("ModActionPayload", s!(ModActionPayload)),
        ("ModerationPayload", s!(ModerationPayload)),
        ("ErrorPayload", s!(ErrorPayload)),
    ]
}

fn ts_literal(v: &Value) -> String {
    serde_json::to_string(v).unwrap()
}

fn is_ident(s: &str) -> bool {
    let mut chars = s.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_' || c == '$')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$')
}

fn prop_name(s: &str) -> String {
    if is_ident(s) {
        s.to_string()
    } else {
        ts_literal(&Value::String(s.to_string()))
    }
}

fn union(parts: Vec<String>) -> String {
    let mut out = parts;
    out.sort();
    out.dedup();
    out.join(" | ")
}

fn ts_type(v: &Value) -> String {
    if let Some(r) = v.get("$ref").and_then(Value::as_str) {
        return r.rsplit('/').next().unwrap_or(r).to_string();
    }
    if let Some(list) = v.get("enum").and_then(Value::as_array) {
        if list.is_empty() {
            return "never".into();
        }
        return list.iter().map(ts_literal).collect::<Vec<_>>().join(" | ");
    }
    if let Some(c) = v.get("const") {
        return ts_literal(c);
    }
    for kw in ["oneOf", "anyOf"] {
        if let Some(list) = v.get(kw).and_then(Value::as_array) {
            let parts: Vec<String> = list
                .iter()
                .map(ts_type)
                .map(|t| {
                    if t.contains(" | ") && !t.starts_with('(') {
                        format!("({t})")
                    } else {
                        t
                    }
                })
                .collect();
            return union(parts);
        }
    }
    if let Some(list) = v.get("allOf").and_then(Value::as_array) {
        if list.len() == 1 {
            return ts_type(&list[0]);
        }
        let parts: Vec<String> = list.iter().map(ts_type).collect();
        return parts.join(" & ");
    }
    match v.get("type") {
        Some(Value::String(t)) => match t.as_str() {
            "string" => "string".into(),
            "number" | "integer" => "number".into(),
            "boolean" => "boolean".into(),
            "null" => "null".into(),
            "array" => {
                let inner = v
                    .get("items")
                    .map(ts_type)
                    .unwrap_or_else(|| "unknown".into());
                if inner.contains(" | ") {
                    format!("({inner})[]")
                } else {
                    format!("{inner}[]")
                }
            }
            "object" => {
                if let Some(props) = v.get("properties").and_then(Value::as_object) {
                    let required: Vec<&str> = v
                        .get("required")
                        .and_then(Value::as_array)
                        .map(|a| a.iter().filter_map(Value::as_str).collect())
                        .unwrap_or_default();
                    let fields: Vec<String> = props
                        .iter()
                        .map(|(k, pv)| {
                            let opt = if required.contains(&k.as_str()) {
                                ""
                            } else {
                                "?"
                            };
                            format!("{}{}: {}", prop_name(k), opt, ts_type(pv))
                        })
                        .collect();
                    format!("{{ {} }}", fields.join("; "))
                } else if let Some(ap) = v.get("additionalProperties") {
                    if let Some(ap) = ap.as_object() {
                        format!("Record<string, {}>", ts_type(&Value::Object(ap.clone())))
                    } else {
                        "Record<string, unknown>".into()
                    }
                } else {
                    "Record<string, unknown>".into()
                }
            }
            other => {
                if let Some(list) = v.get("type").and_then(Value::as_array) {
                    let _ = list;
                }
                let _ = other;
                "unknown".into()
            }
        },
        Some(Value::Array(types)) => {
            let parts: Vec<String> = types
                .iter()
                .filter_map(Value::as_str)
                .map(|t| ts_type(&json!({"type": t})))
                .collect();
            union(parts)
        }
        _ => "unknown".into(),
    }
}

fn ts_optional(type_name: &str, field: &str) -> bool {
    matches!(
        (type_name, field),
        ("JoinPayload", "dir")
            | ("JoinPayload", "resume")
            | ("JoinResumePayload", "mapRev")
            | ("JoinResumePayload", "scopeVersion")
            | ("RosterSnapshotPayload", "complete")
            | ("DrainingPayload", "reason")
            | ("HbPayload", "pong")
            | ("WelcomePayload", "capabilities")
            | ("WelcomePayload", "mine")
            | ("WelcomePayload", "style")
            | ("WelcomePayload", "isModerator")
            | ("WelcomePayload", "mapId")
            | ("WelcomePayload", "mapRev")
            | ("WelcomePayload", "fixturesRef")
            | ("ClaimsPayload", "mine")
            | ("ClaimWire", "locked")
            | ("ClaimWire", "admitted")
            | ("PresencePayload", "style")
            | ("PresencePayload", "username")
            | ("PresencePayload", "status")
            | ("PresencePayload", "status_text")
            | ("PresencePayload", "gone")
            | ("PresencePayload", "seat")
            | ("MovePayload", "seat")
            | ("MovePayload", "warp")
            | ("PresencePayload", "muted")
            | ("PresencePayload", "timed_out")
            | ("ScopePayload", "full")
            | ("ScopePayload", "listen_only")
            | ("ScopePayload", "role")
            | ("RelayPayload", "from")
            | ("RelayPayload", "candidate")
            | ("StagePayload", "active")
            | ("StagePayload", "speakers")
            | ("StagePayload", "queue")
            | ("StagePayload", "max_speakers")
            | ("ShareRequestPayload", "target")
            | ("RoleWire", "name")
            | ("RoleWire", "hue")
            | ("ModActionPayload", "duration_s")
            | ("ModActionPayload", "region")
            | ("ModerationPayload", "muted")
            | ("ModerationPayload", "timeoutMs")
            | ("ModerationPayload", "roomTimeouts")
            | ("RoomTimeoutWire", "timeoutMs")
            | ("ShareEventPayload", "name")
            | ("ShareEventPayload", "hue")
            | ("ChatPayload", "id")
            | ("ChatPayload", "attachment")
            | ("WhisperPayload", "id")
            | ("WhisperPayload", "targets")
            | ("WhisperPayload", "group_id")
            | ("ChatOutPayload", "id")
            | ("ChatOutPayload", "ts")
            | ("ChatOutPayload", "username")
            | ("ChatOutPayload", "edited_ts")
            | ("ChatOutPayload", "reactions")
            | ("ChatOutPayload", "attachment")
            | ("ChatEditOutPayload", "room")
            | ("ChatDeleteOutPayload", "room")
            | ("ChatSearchPayload", "room")
            | ("ChatSearchPayload", "limit")
            | ("ChatSearchResultsPayload", "room")
            | ("ChatSearchResultsPayload", "truncated")
            | ("WhisperOutPayload", "id")
            | ("WhisperOutPayload", "ts")
            | ("WhisperOutPayload", "group_id")
            | ("WhisperOutPayload", "members")
            | ("ErrorPayload", "id")
            | ("ChatAckPayload", "offline")
    )
}

fn emit_type(name: &str, schema: &Value) -> String {
    if let Some(list) = schema.get("enum").and_then(Value::as_array) {
        let parts: Vec<String> = list.iter().map(ts_literal).collect();
        return format!("export type {name} = {};\n", parts.join(" | "));
    }
    if schema.get("oneOf").is_some() {
        return format!("export type {name} = {};\n", ts_type(schema));
    }
    let props = schema
        .get("properties")
        .and_then(Value::as_object)
        .unwrap_or(&Map::new())
        .clone();
    let required: Vec<String> = schema
        .get("required")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let mut out = format!("export interface {name} {{\n");
    // Rust `#[serde(default)]` fields are filled on the wire with the listed
    // default. Fields that serialize conditionally (e.g. skipped defaults)
    // are optional in the generated shape; the validator accepts omission.
    for (k, pv) in props {
        let optional = ts_optional(name, &k)
            || (!required.iter().any(|r| r == &k) && pv.get("default").is_none());
        let opt = if optional { "?" } else { "" };
        let desc = pv
            .get("description")
            .and_then(Value::as_str)
            .map(|d| d.replace("*/", "* /"))
            .unwrap_or_default();
        if !desc.is_empty() {
            out.push_str(&format!("  /** {} */\n", desc.replace('\n', " ")));
        }
        out.push_str(&format!("  {}{}: {};\n", prop_name(&k), opt, ts_type(&pv)));
    }
    out.push_str("}\n");
    out
}

fn emit_wire_ts() -> String {
    let all_schemas = schemas();
    let by_name: BTreeMap<&str, Value> = all_schemas.iter().cloned().collect();

    // Gather every reachable schema definition + payload root.
    let mut emitted: BTreeMap<String, Value> = BTreeMap::new();
    for spec in FRAME_SPECS {
        for name in spec
            .valid_shapes
            .iter()
            .copied()
            .chain(std::iter::once(spec.ts_payload))
        {
            if let Some(schema) = by_name.get(name) {
                emitted.insert(name.to_string(), schema.clone());
            }
            if let Some(defs) = schema_ref_defs(&by_name, name) {
                for (d_name, d) in defs {
                    emitted.entry(d_name.clone()).or_insert_with(|| d.clone());
                }
            }
        }
    }

    let mut out = String::new();
    out.push_str("// GENERATED FILE — do not edit by hand.\n");
    out.push_str(
        "// Source: server/contract/src/lib.rs; regenerate with `bun run contract:gen`.\n",
    );
    out.push_str("// Wire protocol client contract (types, constants, runtime validators).\n\n");
    out.push_str(
        "import {\n  BIN_OPCODE_POSE_BATCH,\n  MAX_POSE_BATCH_POSES,\n  POSE_BIN_MAX_COORD_CENTIPX,\n  VERSION,\n} from \"./contracts/pose-batch.generated.ts\";\n",
    );
    out.push_str(
        "export {\n  BIN_OPCODE_POSE_BATCH,\n  MAX_POSE_BATCH_POSES,\n  POSE_BIN_MAX_COORD_CENTIPX,\n  VERSION,\n};\n\n",
    );
    out.push_str(&format!(
        "export const MAP_REF = {};\n",
        ts_literal(&Value::String(MAP_REF.into()))
    ));
    out.push_str(&format!(
        "export const DEFAULT_STYLE = {};\n",
        ts_literal(&Value::String(DEFAULT_STYLE.into()))
    ));
    out.push_str(&format!(
        "export const POSE_BATCH_CAPABILITY = {};\n",
        ts_literal(&Value::String(POSE_BATCH_CAPABILITY.into()))
    ));
    out.push_str(&format!(
        "export const POSE_BIN_CAPABILITY = {};\n",
        ts_literal(&Value::String(POSE_BIN_CAPABILITY.into()))
    ));
    out.push_str(&format!(
        "export const WS_DEFLATE_CAPABILITY = {};\n",
        ts_literal(&Value::String(WS_DEFLATE_CAPABILITY.into()))
    ));
    out.push_str(&format!(
        "export const BIN_OPCODE_DEFLATE_JSON = {};\n",
        BIN_OPCODE_DEFLATE_JSON
    ));
    out.push_str(&format!(
        "export const WS_DEFLATE_MIN_BYTES = {};\n",
        WS_DEFLATE_MIN_BYTES
    ));
    out.push_str(&format!(
        "export const WS_CLOSE_REPLACED = {};\n",
        WS_CLOSE_REPLACED
    ));
    out.push_str(&format!(
        "export const WS_CLOSE_RESTART = {};\n",
        WS_CLOSE_RESTART
    ));
    out.push_str(&format!(
        "export const ROSTER_SNAPSHOT_CAPABILITY = {};\n",
        ts_literal(&Value::String(ROSTER_SNAPSHOT_CAPABILITY.into()))
    ));
    out.push_str(&format!(
        "export const ROSTER_SNAPSHOT_CHUNK_SIZE = {};\n",
        ROSTER_SNAPSHOT_CHUNK_SIZE
    ));
    let stun = STUN_URLS
        .iter()
        .map(|u| ts_literal(&Value::String((*u).into())))
        .collect::<Vec<_>>()
        .join(", ");
    out.push_str(&format!("export const STUN_URLS = [{stun}] as const;\n"));
    let emojis = REACTION_EMOJIS
        .iter()
        .map(|e| ts_literal(&Value::String((*e).into())))
        .collect::<Vec<_>>()
        .join(", ");
    out.push_str(&format!(
        "export const REACTION_EMOJIS = [{emojis}] as const;\n"
    ));
    out.push_str("export const LIMITS = {\n");
    out.push_str(&format!(
        "  usernameMin: {},\n",
        voffice_contract::limits::USERNAME_MIN
    ));
    out.push_str(&format!(
        "  usernameMax: {},\n",
        voffice_contract::limits::USERNAME_MAX
    ));
    out.push_str(&format!(
        "  passwordMin: {},\n",
        voffice_contract::limits::PASSWORD_MIN
    ));
    out.push_str(&format!(
        "  passwordMax: {},\n",
        voffice_contract::limits::PASSWORD_MAX
    ));
    out.push_str(&format!(
        "  emailMax: {},\n",
        voffice_contract::limits::EMAIL_MAX
    ));
    out.push_str(&format!(
        "  nameMaxGlyphs: {},\n",
        voffice_contract::limits::NAME_MAX_GLYPHS
    ));
    out.push_str(&format!(
        "  chatTextMax: {},\n",
        voffice_contract::limits::CHAT_TEXT_MAX
    ));
    out.push_str(&format!(
        "  statusTextMax: {},\n",
        voffice_contract::limits::STATUS_TEXT_MAX
    ));
    out.push_str(&format!(
        "  podKnockRadius: {},\n",
        voffice_contract::limits::POD_KNOCK_RADIUS
    ));
    out.push_str(&format!(
        "  podDecorMaxGround: {},\n",
        voffice_contract::limits::POD_DECOR_MAX_GROUND
    ));
    out.push_str(&format!(
        "  podDecorMaxWall: {},\n",
        voffice_contract::limits::POD_DECOR_MAX_WALL
    ));
    out.push_str(&format!(
        "  podDecorMaxTabletop: {},\n",
        voffice_contract::limits::POD_DECOR_MAX_TABLETOP
    ));
    out.push_str(&format!(
        "  podDecorMaxDeskItems: {},\n",
        voffice_contract::limits::POD_DECOR_MAX_DESK_ITEMS
    ));
    out.push_str(&format!(
        "  podDecorMaxSideItems: {},\n",
        voffice_contract::limits::POD_DECOR_MAX_SIDE_ITEMS
    ));
    out.push_str(&format!(
        "  podDecorMaxBytes: {},\n",
        voffice_contract::limits::POD_DECOR_MAX_BYTES
    ));
    out.push_str(&format!(
        "  podDecorIdMax: {},\n",
        voffice_contract::limits::POD_DECOR_ID_MAX
    ));
    out.push_str(&format!(
        "  podDecorWindowMs: {},\n",
        voffice_contract::limits::POD_DECOR_WINDOW_MS
    ));
    out.push_str(&format!(
        "  podDecorRate: {},\n",
        voffice_contract::limits::POD_DECOR_RATE
    ));
    out.push_str(&format!(
        "  dmGroupMax: {},\n",
        voffice_contract::limits::DM_GROUP_MAX
    ));
    out.push_str(&format!(
        "  attachmentMaxBytes: {},\n",
        voffice_contract::limits::ATTACHMENT_MAX_BYTES
    ));
    out.push_str(&format!(
        "  attachmentMaxEdge: {},\n",
        voffice_contract::limits::ATTACHMENT_MAX_EDGE
    ));
    out.push_str(&format!(
        "  attachmentClientMaxEdge: {},\n",
        voffice_contract::limits::ATTACHMENT_CLIENT_MAX_EDGE
    ));
    out.push_str(&format!(
        "  searchQueryMax: {},\n",
        voffice_contract::limits::SEARCH_QUERY_MAX
    ));
    out.push_str(&format!(
        "  searchResultsMax: {},\n",
        voffice_contract::limits::SEARCH_RESULTS_MAX
    ));
    out.push_str(&format!(
        "  presenterMax: {},\n",
        voffice_contract::limits::PRESENTER_MAX
    ));
    out.push_str(&format!(
        "  shareRequestMax: {},\n",
        voffice_contract::limits::SHARE_REQUEST_MAX
    ));
    out.push_str(&format!(
        "  shareGrantTtlMs: {},\n",
        voffice_contract::limits::SHARE_GRANT_TTL_MS
    ));
    out.push_str(&format!(
        "  moderationTimeoutMinS: {},\n",
        voffice_contract::limits::MODERATION_TIMEOUT_MIN_S
    ));
    out.push_str(&format!(
        "  moderationTimeoutMaxS: {},\n",
        voffice_contract::limits::MODERATION_TIMEOUT_MAX_S
    ));
    out.push_str(&format!(
        "  moderationMaxRows: {},\n",
        voffice_contract::limits::MODERATION_MAX_ROWS
    ));
    out.push_str(&format!("  maxFrameBytes: {},\n", MAX_FRAME_BYTES));
    out.push_str("} as const;\n\n");

    let err_codes: Vec<String> = WireErrorCode::ALL
        .iter()
        .map(|c| ts_literal(&Value::String(c.as_str().into())))
        .collect();
    out.push_str(&format!(
        "export type WireErrorCode = {};\n",
        err_codes.join(" | ")
    ));
    out.push_str(&format!(
        "export const WIRE_ERROR_CODES: readonly WireErrorCode[] = [{}];\n\n",
        err_codes.join(", ")
    ));
    out.push_str(&format!(
        "export type FrameKind = {};\n",
        FrameKind::ALL
            .iter()
            .map(|k| ts_literal(&Value::String(k.as_str().into())))
            .collect::<Vec<_>>()
            .join(" | ")
    ));
    out.push_str(&format!(
        "export type ServerFrameKind = {};\n",
        FRAME_SPECS
            .iter()
            .filter(|s| s.server_payload().is_some())
            .map(|s| ts_literal(&Value::String(s.kind.as_str().into())))
            .collect::<Vec<_>>()
            .join(" | ")
    ));
    out.push_str(&format!(
        "export type ClientFrameKind = {};\n\n",
        FRAME_SPECS
            .iter()
            .filter(|s| s.client_payload().is_some())
            .map(|s| ts_literal(&Value::String(s.kind.as_str().into())))
            .collect::<Vec<_>>()
            .join(" | ")
    ));

    // Emit types in deterministic alphabetical order.
    let mut names: Vec<&String> = emitted.keys().collect();
    names.sort();
    for name in names {
        let schema = &emitted[name];
        out.push_str(&emit_type(name, schema));
        out.push('\n');
    }

    // Directional S→C discriminated union (strictly server-emitted frames).
    let server_specs: Vec<&FrameSpec> = FRAME_SPECS
        .iter()
        .filter(|s| s.server_payload().is_some())
        .collect();
    out.push_str("export type ServerFrame =\n");
    for (i, spec) in server_specs.iter().enumerate() {
        let sep = if i + 1 == server_specs.len() {
            ";\n\n"
        } else {
            "\n"
        };
        out.push_str(&format!(
            "  | {{ v: number; t: {} }} & {}{}",
            ts_literal(&Value::String(spec.kind.as_str().into())),
            spec.server_payload().unwrap(),
            sep
        ));
    }

    // Directional C→S payload map and union (compile-time checked outbound sends).
    let client_specs: Vec<&FrameSpec> = FRAME_SPECS
        .iter()
        .filter(|s| s.client_payload().is_some())
        .collect();
    out.push_str("export interface ClientPayloadMap {\n");
    for spec in &client_specs {
        out.push_str(&format!(
            "  {}: {};\n",
            prop_name(spec.kind.as_str()),
            spec.client_payload().unwrap()
        ));
    }
    out.push_str("}\n\nexport type ClientFrame =\n");
    for (i, spec) in client_specs.iter().enumerate() {
        let sep = if i + 1 == client_specs.len() {
            ";\n\n"
        } else {
            "\n"
        };
        out.push_str(&format!(
            "  | {{ v: number; t: {} }} & {}{}",
            ts_literal(&Value::String(spec.kind.as_str().into())),
            spec.client_payload().unwrap(),
            sep
        ));
    }

    // Full discriminated union kept for bidirectional fixture parity tests.
    out.push_str("export type Frame =\n");
    for (i, spec) in FRAME_SPECS.iter().enumerate() {
        let sep = if i + 1 == FRAME_SPECS.len() {
            ";\n\n"
        } else {
            "\n"
        };
        out.push_str(&format!(
            "  | {{ v: number; t: {} }} & {}{}",
            ts_literal(&Value::String(spec.kind.as_str().into())),
            spec.ts_payload,
            sep
        ));
    }

    // Runtime payload schemas + directional/bidirectional validator tables.
    out.push_str("const PAYLOAD_SCHEMAS: Record<string, Record<string, unknown>> = {\n");
    let mut emitted_schemas = std::collections::BTreeSet::new();
    for spec in FRAME_SPECS {
        for name in spec.valid_shapes {
            if !emitted_schemas.insert(*name) {
                continue;
            }
            if let Some(schema) = by_name.get(*name) {
                let text = serde_json::to_string(schema).unwrap();
                out.push_str(&format!("  {name}: {text},\n"));
            }
        }
    }
    out.push_str("};\n\n");
    out.push_str("const SERVER_FRAME_SHAPES: Record<ServerFrameKind, string> = {\n");
    for spec in &server_specs {
        out.push_str(&format!(
            "  {}: {},\n",
            ts_literal(&Value::String(spec.kind.as_str().into())),
            ts_literal(&Value::String(spec.server_payload().unwrap().into()))
        ));
    }
    out.push_str("};\n\n");
    out.push_str("const FRAME_SHAPES: Record<FrameKind, readonly string[]> = {\n");
    for spec in FRAME_SPECS {
        let shapes = spec
            .valid_shapes
            .iter()
            .map(|s| ts_literal(&Value::String((*s).into())))
            .collect::<Vec<_>>()
            .join(", ");
        out.push_str(&format!(
            "  {}: [{}],\n",
            ts_literal(&Value::String(spec.kind.as_str().into())),
            shapes
        ));
    }
    out.push_str("};\n\n");

    out.push_str(VALIDATOR_ENGINE);
    out
}

fn schema_ref_defs<'a>(
    by_name: &'a BTreeMap<&str, Value>,
    name: &str,
) -> Option<&'a Map<String, Value>> {
    by_name.get(name)?.get("$defs")?.as_object()
}

const VALIDATOR_ENGINE: &str = r#"function matchesSchema(
  value: unknown,
  schema: Record<string, unknown>,
  root: Record<string, unknown>
): boolean {
  const ref = schema["$ref"];
  if (typeof ref === "string") {
    const defs = root["$defs"] as Record<string, Record<string, unknown>> | undefined;
    const name = ref.split("/").pop() ?? "";
    const target = defs?.[name];
    return target ? matchesSchema(value, target, root) : false;
  }
  if (Array.isArray(schema["oneOf"])) {
    return (schema["oneOf"] as Array<Record<string, unknown>>).some((s) =>
      matchesSchema(value, s, root)
    );
  }
  if (Array.isArray(schema["anyOf"])) {
    return (schema["anyOf"] as Array<Record<string, unknown>>).some((s) =>
      matchesSchema(value, s, root)
    );
  }
  if (Array.isArray(schema["allOf"])) {
    return (schema["allOf"] as Array<Record<string, unknown>>).every((s) =>
      matchesSchema(value, s, root)
    );
  }
  if (Object.prototype.hasOwnProperty.call(schema, "const")) {
    return value === schema["const"];
  }
  if (Array.isArray(schema["enum"])) {
    return (schema["enum"] as unknown[]).some((item) => item === value);
  }
  const type = schema["type"];
  if (Array.isArray(type)) {
    return type.some((t) => matchesSchema(value, { ...schema, type: t }, root));
  }
  if (type === "null") return value === null;
  if (type === "string") return typeof value === "string";
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "integer") return typeof value === "number" && Number.isInteger(value);
  if (type === "boolean") return typeof value === "boolean";
  if (type === "array") {
    if (!Array.isArray(value)) return false;
    const items = schema["items"] as Record<string, unknown> | undefined;
    return items ? value.every((v) => matchesSchema(v, items, root)) : true;
  }
  if (type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const obj = value as Record<string, unknown>;
    const props = (schema["properties"] as Record<string, Record<string, unknown>> | undefined) ?? {};
    const required = (schema["required"] as string[] | undefined) ?? [];
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) return false;
    }
    for (const [key, propSchema] of Object.entries(props)) {
      if (Object.prototype.hasOwnProperty.call(obj, key) && !matchesSchema(obj[key], propSchema, root)) {
        return false;
      }
    }
    for (const key of Object.keys(obj)) {
      if (!Object.prototype.hasOwnProperty.call(props, key)) {
        if (schema["additionalProperties"] === false) return false;
        if (schema["additionalProperties"] && typeof schema["additionalProperties"] === "object") {
          if (!matchesSchema(obj[key], schema["additionalProperties"] as Record<string, unknown>, root)) {
            return false;
          }
        }
      }
    }
    return true;
  }
  return true;
}

function parseFrameEnvelope(text: string): { kind: string; frame: Record<string, unknown>; payload: Record<string, unknown> } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("bad_frame: invalid JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("bad_frame: not an object");
  }
  const frame = raw as Record<string, unknown>;
  if (typeof frame["v"] !== "number" || typeof frame["t"] !== "string") {
    throw new Error("bad_frame: missing v or t");
  }
  if (frame["v"] !== VERSION) throw new Error(`unknown_version ${frame["v"]}`);
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(frame)) {
    if (key !== "v" && key !== "t") payload[key] = value;
  }
  return { kind: frame["t"], frame, payload };
}

export function validateServerFramePayload(kind: string, payload: unknown): boolean {
  const shape = (SERVER_FRAME_SHAPES as Record<string, string | undefined>)[kind];
  if (!shape) return false;
  const schema = PAYLOAD_SCHEMAS[shape];
  return !!schema && matchesSchema(payload, schema, schema);
}

/** Parse and validate an inbound S→C frame strictly against server-emitted schemas. */
export function parseServerFrame(text: string): ServerFrame {
  const { kind, frame, payload } = parseFrameEnvelope(text);
  if (!validateServerFramePayload(kind, payload)) {
    throw new Error(`bad_frame: ${kind} payload`);
  }
  return frame as unknown as ServerFrame;
}

/** Serialize an outbound C→S frame with compile-time checked payload shape. */
export function buildClientFrame<K extends ClientFrameKind>(
  kind: K,
  payload: ClientPayloadMap[K]
): string {
  return JSON.stringify({ v: VERSION, t: kind, ...payload });
}

export function validateFramePayload(kind: string, payload: unknown): boolean {
  const shapes = (FRAME_SHAPES as Record<string, readonly string[] | undefined>)[kind];
  if (!shapes) return false;
  return shapes.some((type) => {
    const schema = PAYLOAD_SCHEMAS[type];
    return !!schema && matchesSchema(payload, schema, schema);
  });
}

export function parseFrame(text: string): Frame {
  const { kind, frame, payload } = parseFrameEnvelope(text);
  if (!validateFramePayload(kind, payload)) {
    throw new Error(`bad_frame: ${kind} payload`);
  }
  return frame as unknown as Frame;
}

export function buildFrame(kind: FrameKind, payload: Record<string, unknown>): string {
  return JSON.stringify({ v: VERSION, t: kind, ...payload });
}
"#;

fn emit_prop_catalog_ts() -> String {
    let raw = voffice_contract::PROP_CATALOG_JSON;
    let value: Value = serde_json::from_str(raw).expect("prop_catalog.json is valid JSON");
    let pretty = serde_json::to_string_pretty(&value).unwrap();
    format!(
        "// GENERATED FILE — do not edit by hand.\n\
// Source: server/contract/prop_catalog.json; regenerate with `bun run contract:gen`.\n\n\
export interface PropSeatCatalog {{\n\
  suffix?: string;\n\
  label?: string;\n\
  category?: string;\n\
  dx?: number;\n\
  dy?: number;\n\
  sitDX?: number;\n\
  sitDY?: number;\n\
  sitZ?: number;\n\
  standDistance?: number;\n\
  standMode?: \"front\" | \"behind\";\n\
  hitR?: number;\n\
  sitR?: number;\n\
  seatSurface?: {{ dy?: number; z: number; backrest?: boolean }};\n\
}}\n\n\
export interface PropCatalogEntry {{\n\
  surface: \"ground\" | \"tabletop\" | \"wall\" | \"actor\";\n\
  solid?: boolean;\n\
  footprint?: {{ w: number; h: number }};\n\
  footprintRotates?: boolean;\n\
  seats?: PropSeatCatalog[];\n\
  label?: string;\n\
  actorKind?: string;\n\
  gender?: string;\n\
}}\n\n\
export const PROP_CATALOG: Readonly<Record<string, PropCatalogEntry>> = {pretty} as const;\n"
    )
}

fn emit_pod_decor_catalog_ts() -> String {
    let raw = voffice_contract::POD_DECOR_CATALOG_JSON;
    let value: Value = serde_json::from_str(raw).expect("pod_decor_catalog.json is valid JSON");
    let pretty = serde_json::to_string_pretty(&value).unwrap();
    format!(
        "// GENERATED FILE — do not edit by hand.\n\
// Source: server/contract/pod_decor_catalog.json; regenerate with `bun run contract:gen`.\n\n\
export interface PodDecorCatalogEntry {{\n\
  surface: \"ground\" | \"tabletop\" | \"wall\";\n\
  category: \"wall\" | \"desk\" | \"furniture\";\n\
  phase: 1 | 2;\n\
  label: string;\n\
  theme?: \"everyday\" | \"christmas\" | \"halloween\" | \"cny\" | \"cozy\";\n\
  variants?: readonly string[];\n\
  defaultVariant?: string;\n\
  accents?: readonly string[];\n\
  defaultAccent?: string;\n\
  supportsTabletop?: boolean;\n\
  allowsFacing?: boolean;\n\
}}\n\n\
export interface PodDecorCatalog {{\n\
  schema: string;\n\
  floorThemes: readonly string[];\n\
  rugPatterns: readonly string[];\n\
  rugMinSize: {{ w: number; h: number }};\n\
  accentKeys: readonly string[];\n\
  plantVariants: readonly string[];\n\
  objects: Readonly<Record<string, PodDecorCatalogEntry>>;\n\
}}\n\n\
export const POD_DECOR_CATALOG: PodDecorCatalog = {pretty} as const;\n"
    )
}

fn emit_fixtures() -> String {
    let fixture = golden_fixtures();
    serde_json::to_string_pretty(&fixture).unwrap() + "\n"
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn emit_pose_batch_constants() -> String {
    format!(
        "// GENERATED FILE — do not edit by hand.\n\
// Source: server/contract/src/lib.rs; regenerate with `bun run contract:gen`.\n\n\
export const VERSION = {VERSION};\n\
export const BIN_OPCODE_POSE_BATCH = {BIN_OPCODE_POSE_BATCH};\n\
export const MAX_POSE_BATCH_POSES = {MAX_POSE_BATCH_POSES};\n\
export const POSE_BIN_MAX_COORD_CENTIPX = {POSE_BIN_MAX_COORD_CENTIPX};\n"
    )
}

fn emit_pose_bin_fixtures() -> String {
    let max_coord = f64::from(POSE_BIN_MAX_COORD_CENTIPX) / 100.0;
    let valid_cases: Vec<(&str, Vec<PoseDeltaPayload>)> = vec![
        (
            "single-default-flags",
            vec![PoseDeltaPayload {
                u: 1,
                x: 0.0,
                y: 0.0,
                d: 1,
                r: false,
            }],
        ),
        (
            "multi-byte-uid-and-flags",
            vec![PoseDeltaPayload {
                u: 300,
                x: 1234.56,
                y: 567.89,
                d: -1,
                r: true,
            }],
        ),
        (
            "boundary-centipixels",
            vec![
                PoseDeltaPayload {
                    u: 42,
                    x: max_coord,
                    y: 1800.0,
                    d: 1,
                    r: false,
                },
                PoseDeltaPayload {
                    u: 65535,
                    x: 0.01,
                    y: 0.0,
                    d: -1,
                    r: true,
                },
            ],
        ),
    ];
    let mut cases = Vec::new();
    let mut encoded_samples = Vec::new();
    for (name, poses) in valid_cases {
        let bytes = encode_pose_batch_bin(&poses).expect("golden poses encode");
        encoded_samples.push(bytes.clone());
        cases.push(json!({
            "name": name,
            "hex": hex(&bytes),
            "poses": poses,
        }));
    }
    let multi = encoded_samples[1].clone();
    let mut truncated = multi.clone();
    truncated.pop();
    let mut trailing = multi.clone();
    trailing.push(0);
    let mut bad_opcode = multi.clone();
    bad_opcode[0] = 0x7f;
    let invalid = json!([
        { "name": "wrong-opcode", "hex": hex(&bad_opcode) },
        { "name": "zero-count", "hex": hex(&[BIN_OPCODE_POSE_BATCH, 0x00]) },
        { "name": "truncated-entry", "hex": hex(&truncated) },
        { "name": "trailing-byte", "hex": hex(&trailing) },
        {
            "name": "reserved-flag-bit",
            "hex": hex(&[BIN_OPCODE_POSE_BATCH, 0x01, 0x01, 0, 0, 0, 0, 0, 0x04])
        },
        {
            "name": "overlong-uid",
            "hex": hex(&[BIN_OPCODE_POSE_BATCH, 0x01, 0x81, 0x00, 0, 0, 0, 0, 0, 0])
        },
        { "name": "count-over-cap", "hex": hex(&[BIN_OPCODE_POSE_BATCH, 0x81, 0x02]) }
    ]);
    let fixture = json!({
        "schema": "voffice-pose-bin-fixtures/1",
        "cases": cases,
        "invalid": invalid,
    });
    serde_json::to_string_pretty(&fixture).unwrap() + "\n"
}

fn main() {
    let check = std::env::args().any(|a| a == "--check");
    let root: PathBuf = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let outputs = vec![
        (root.join("client/src/wire.ts"), emit_wire_ts()),
        (
            root.join("server/tests/wire-fixtures.json"),
            emit_fixtures(),
        ),
        (
            root.join("server/tests/pose-bin-fixtures.json"),
            emit_pose_bin_fixtures(),
        ),
        (
            root.join("client/src/contracts/pose-batch.generated.ts"),
            emit_pose_batch_constants(),
        ),
        (
            root.join("client/src/contracts/prop-catalog.generated.ts"),
            emit_prop_catalog_ts(),
        ),
        (
            root.join("client/src/contracts/pod-decor.generated.ts"),
            emit_pod_decor_catalog_ts(),
        ),
    ];
    let mut drift = false;
    for (path, content) in outputs {
        let existing = std::fs::read_to_string(&path).ok();
        if check {
            if existing.as_deref() != Some(content.as_str()) {
                eprintln!(
                    "contract drift: {} is stale — run `npm run contract:gen`",
                    path.display()
                );
                drift = true;
            }
        } else if existing.as_deref() != Some(content.as_str()) {
            std::fs::write(&path, &content)
                .unwrap_or_else(|e| panic!("write {}: {e}", path.display()));
            println!("wrote {}", path.display());
        }
    }
    if drift {
        std::process::exit(1);
    }
    if !check {
        println!("contract generation complete");
    }
}
