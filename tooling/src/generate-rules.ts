// Generates the layout rule constants consumed by the pipeline compiler,
// Rust server map/voice policy and Angular/legacy TS client from the single
// authored `maps/layout-rules.json`.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

interface RoomTypeRule {
  doorWidth: number;
  cap: number;
  expectedRooms: number;
}

interface Rules {
  schema: string;
  roomTypes: Record<string, RoomTypeRule>;
  geometry: {
    navCell: number;
    clearance: number;
    colliderRadius: number;
    spotPitch: number;
    minLane: number;
    southCutawayHeight: number;
    sideWallWidth: number;
    wallThicknessDefault: number;
    defaultNorthFaceHeight: number;
    northFaceHeights: Record<string, number>;
  };
  voice: {
    maxScope: number;
    huddleCell: number;
    huddleHysteresis: number;
    stageSpeakers: number;
  };
}

const ROOT = path.resolve(import.meta.dirname, "../..");
const SOURCE = path.join(ROOT, "maps/layout-rules.json");
const rules = JSON.parse(readFileSync(SOURCE, "utf8")) as Rules;
if (rules.schema !== "voffice-layout-rules/1") {
  throw new Error(`unsupported layout rules schema: ${String(rules.schema)}`);
}
const kindOrder = ["pod", "booth", "meeting", "large", "coffee"];
for (const kind of Object.keys(rules.roomTypes)) {
  if (!kindOrder.includes(kind)) kindOrder.push(kind);
}
for (const kind of kindOrder) {
  if (!rules.roomTypes[kind]) throw new Error(`missing room rule for ${kind}`);
}
const roomTypes = Object.fromEntries(
  kindOrder.map((kind) => [kind, rules.roomTypes[kind] as RoomTypeRule])
) as Record<string, RoomTypeRule>;
const geo = rules.geometry;
const voice = rules.voice;
const upper = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase();

function emitJs(): string {
  const lines: string[] = [];
  lines.push("// GENERATED FILE — do not edit by hand.");
  lines.push("// Source: maps/layout-rules.json; regenerate with `bun run rules:gen`.");
  lines.push("");
  lines.push("export const ROOM_RULES = Object.freeze({");
  for (const [kind, rule] of Object.entries(roomTypes)) {
    lines.push(
      `  ${kind}: Object.freeze({ doorWidth: ${rule.doorWidth}, cap: ${rule.cap}, expectedRooms: ${rule.expectedRooms} }),`
    );
  }
  lines.push("});");
  lines.push("");
  lines.push(
    `export const ROOM_DOOR_WIDTHS = Object.freeze({ ${Object.entries(roomTypes)
      .map(([k, v]) => `${k}: ${v.doorWidth}`)
      .join(", ")} });`
  );
  lines.push(
    `export const ROOM_CAPS = Object.freeze({ ${Object.entries(roomTypes)
      .map(([k, v]) => `${k}: ${v.cap}`)
      .join(", ")} });`
  );
  lines.push(
    `export const EXPECTED_ROOM_COUNTS = Object.freeze({ ${Object.entries(roomTypes)
      .map(([k, v]) => `${k}: ${v.expectedRooms}`)
      .join(", ")} });`
  );
  lines.push("");
  for (const [key, value] of Object.entries(geo)) {
    if (typeof value === "number") {
      lines.push(`export const ${upper(key)} = ${value};`);
    }
  }
  lines.push(`export const CS = ${geo.navCell};`);
  lines.push(`export const R = ${geo.clearance};`);
  lines.push(`export const COLLIDER = ${geo.colliderRadius};`);
  lines.push(`export const SPOT = ${geo.spotPitch};`);
  lines.push(
    `export const NORTH_FACE_HEIGHTS = Object.freeze({ ${Object.entries(geo.northFaceHeights)
      .map(([k, v]) => `${k}: ${v}`)
      .join(", ")} });`
  );
  lines.push(
    `export const VOICE_POLICY = Object.freeze({ maxScope: ${voice.maxScope}, huddleCell: ${voice.huddleCell}, huddleHysteresis: ${voice.huddleHysteresis}, stageSpeakers: ${voice.stageSpeakers} });`
  );
  return `${lines.join("\n")}\n`;
}

function emitRust(): string {
  const lines = [
    "//! GENERATED FILE — do not edit by hand.",
    "//! Source: maps/layout-rules.json; regenerate with `bun run rules:gen`.",
    "",
  ];
  for (const [kind, rule] of Object.entries(roomTypes)) {
    lines.push(`pub const EXPECTED_${kind.toUpperCase()}: usize = ${rule.expectedRooms};`);
  }
  lines.push(
    "pub const DOOR_WIDTHS: [(&str, f64, u64); " + Object.keys(roomTypes).length + "] = ["
  );
  for (const [kind, rule] of Object.entries(roomTypes)) {
    lines.push(`    ("${kind}", ${rule.doorWidth}.0, ${rule.cap}),`);
  }
  lines.push("];");
  lines.push(`pub const CS: f64 = ${geo.navCell}.0;`);
  lines.push(`pub const R: f64 = ${geo.clearance}.0;`);
  lines.push(`pub const COLLIDER_RADIUS: f64 = ${geo.colliderRadius}.0;`);
  lines.push(`pub const SPOT_PITCH: f64 = ${geo.spotPitch}.0;`);
  lines.push(`pub const MIN_LANE: f64 = ${geo.minLane}.0;`);
  lines.push(`pub const SOUTH_CUTAWAY_HEIGHT: f64 = ${geo.southCutawayHeight}.0;`);
  lines.push(`pub const SIDE_WALL_WIDTH: f64 = ${geo.sideWallWidth}.0;`);
  lines.push(`pub const WALL_THICKNESS_DEFAULT: f64 = ${geo.wallThicknessDefault}.0;`);
  lines.push(`pub const DEFAULT_NORTH_FACE_HEIGHT: f64 = ${geo.defaultNorthFaceHeight}.0;`);
  lines.push(
    "pub const NORTH_FACE_HEIGHTS: [(&str, f64); " +
      Object.keys(geo.northFaceHeights).length +
      "] = ["
  );
  for (const [k, v] of Object.entries(geo.northFaceHeights)) {
    lines.push(`    ("${k}", ${v}.0),`);
  }
  lines.push("];");
  lines.push("pub fn north_face_height(kind: &str) -> Option<f64> {");
  lines.push("    NORTH_FACE_HEIGHTS");
  lines.push("        .iter()");
  lines.push("        .find(|(k, _)| *k == kind)");
  lines.push("        .map(|(_, v)| *v)");
  lines.push("}");
  lines.push(`pub const VOICE_MAX_SCOPE: usize = ${voice.maxScope};`);
  lines.push(`pub const VOICE_HUDDLE_CELL: f64 = ${voice.huddleCell}.0;`);
  lines.push(`pub const VOICE_HUDDLE_HYSTERESIS: f64 = ${voice.huddleHysteresis}.0;`);
  lines.push(`pub const VOICE_STAGE_SPEAKERS: usize = ${voice.stageSpeakers};`);
  return `${lines.join("\n")}\n`;
}

function emitTs(): string {
  const lines = [
    "// GENERATED FILE — do not edit by hand.",
    "// Source: maps/layout-rules.json; regenerate with `bun run rules:gen`.",
    "",
    "export interface RoomTypeRule {",
    "  doorWidth: number;",
    "  cap: number;",
    "  expectedRooms: number;",
    "}",
    "",
    "export const ROOM_RULES: Readonly<Record<string, RoomTypeRule>> = {",
  ];
  for (const [kind, rule] of Object.entries(roomTypes)) {
    lines.push(
      `  ${JSON.stringify(kind)}: { doorWidth: ${rule.doorWidth}, cap: ${rule.cap}, expectedRooms: ${rule.expectedRooms} },`
    );
  }
  lines.push("};");
  lines.push(
    `export const ROOM_DOOR_WIDTHS: Readonly<Record<string, number>> = { ${Object.entries(roomTypes)
      .map(([k, v]) => `${JSON.stringify(k)}: ${v.doorWidth}`)
      .join(", ")} };`
  );
  lines.push(
    `export const ROOM_CAPS: Readonly<Record<string, number>> = { ${Object.entries(roomTypes)
      .map(([k, v]) => `${JSON.stringify(k)}: ${v.cap}`)
      .join(", ")} };`
  );
  lines.push(
    `export const EXPECTED_ROOM_COUNTS: Readonly<Record<string, number>> = { ${Object.entries(
      roomTypes
    )
      .map(([k, v]) => `${JSON.stringify(k)}: ${v.expectedRooms}`)
      .join(", ")} };`
  );
  lines.push("");
  for (const [key, value] of Object.entries(geo)) {
    if (typeof value === "number") {
      lines.push(`export const ${upper(key)} = ${value};`);
    }
  }
  lines.push(`export const CS = ${geo.navCell};`);
  lines.push(`export const R = ${geo.clearance};`);
  lines.push(`export const COLLIDER = ${geo.colliderRadius};`);
  lines.push(`export const SPOT = ${geo.spotPitch};`);
  lines.push(
    `export const NORTH_FACE_HEIGHTS: Readonly<Record<string, number>> = { ${Object.entries(
      geo.northFaceHeights
    )
      .map(([k, v]) => `${JSON.stringify(k)}: ${v}`)
      .join(", ")} };`
  );
  lines.push(
    `export const VOICE_POLICY = { maxScope: ${voice.maxScope}, huddleCell: ${voice.huddleCell}, huddleHysteresis: ${voice.huddleHysteresis}, stageSpeakers: ${voice.stageSpeakers} } as const;`
  );
  return `${lines.join("\n")}\n`;
}

const outputs = new Map<string, string>([
  ["scripts/lib/layoutRules.generated.mjs", emitJs()],
  ["server/src/domain/generated_layout_rules.rs", emitRust()],
  ["client/src/contracts/layout-rules.generated.ts", emitTs()],
]);

function main(): void {
  const check = process.argv.includes("--check");
  let drift = false;
  for (const [rel, content] of outputs) {
    const file = path.join(ROOT, rel);
    const existing = (() => {
      try {
        return readFileSync(file, "utf8");
      } catch {
        return null;
      }
    })();
    if (check) {
      if (existing !== content) {
        console.error(`rules drift: ${rel} is stale — run \`npm run rules:gen\``);
        drift = true;
      }
    } else if (existing !== content) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
      console.log(`wrote ${rel}`);
    }
  }
  if (drift) process.exit(1);
  if (!check) console.log("layout rules generation complete");
}

main();
