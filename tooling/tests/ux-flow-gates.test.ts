// Static regression gates for screen-share and group-chat behaviour, with
// negative-control fixtures proving every matcher fails closed rather than
// silently passing.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";

const ROOT = path.resolve(import.meta.dirname, "../..");
const CLIENT_SRC = path.join(ROOT, "client/src");
const SERVER_APP = path.join(ROOT, "server/src/app");

function read(rel: string): string {
  return readFileSync(path.join(ROOT, rel), "utf8");
}

function walk(dir: string, exts: readonly string[], skipTests: boolean): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(full, exts, skipTests));
      continue;
    }
    const rel = path.relative(ROOT, full).split(path.sep).join("/");
    if (!exts.some((ext) => entry.name.endsWith(ext))) continue;
    if (skipTests && (entry.name.endsWith(".spec.ts") || entry.name.endsWith(".test.ts"))) continue;
    // Generated wire.ts mirrors the Rust contract and is checked by
    // `bun run contract:check`, not hand-authored UX source.
    if (rel === "client/src/wire.ts") continue;
    out.push(full);
  }
  return out;
}

// --- reusable pure matchers (negative-control tested below) --------------
function hasSinglePresenterContract(contractLib: string): boolean {
  return /pub const PRESENTER_MAX: usize = 1;/.test(contractLib);
}

const DEAD_MULTI_PRESENTER_UI =
  /#presenterSwitcher|\bid=["']presenterSwitcher["']|class=["'][^"']*\bpresenter-(?:switcher|tab)\b|\.presenter-switcher|\.presenter-tab\b/;
function hasDeadMultiPresenterUi(source: string): boolean {
  // Strip line comments before matching so rationale may mention the
  // obsolete chrome without failing the source guard.
  const code = source.replace(/^\s*\/\/.*$/gm, "");
  return DEAD_MULTI_PRESENTER_UI.test(code);
}

function writesPersistedRegionChat(source: string): boolean {
  return /channel:\s*"region"\.into\(\)/.test(source);
}

function hasRegionMigrationSix(dbSource: string): boolean {
  return (
    /\(\s*6,\s*r#"/.test(dbSource) &&
    /DELETE FROM chat_history WHERE channel = 'region';/.test(dbSource) &&
    /DELETE FROM chat_reactions WHERE channel = 'region';/.test(dbSource)
  );
}

function hasOpenFloorNearbyGuard(source: string): boolean {
  // Accept either the raw wire literals or the centralized catalog constants.
  return (
    (source.includes("not_on_open_floor") || source.includes("ERR_NOT_ON_OPEN_FLOOR")) &&
    (source.includes("no_one_nearby") || source.includes("ERR_NO_ONE_NEARBY"))
  );
}

function mediaBlock(css: string, mediaPrefix: string): string {
  const start = css.indexOf(mediaPrefix);
  if (start < 0) return "";
  const open = css.indexOf("{", start);
  if (open < 0) return "";
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  return "";
}

function mediaHasSharingRules(block: string): boolean {
  return /\.presenter-stage\b[^{]*\{/.test(block) && /\.share-preview\b[^{]*\{/.test(block);
}

function overviewHighlightsShare(source: string): boolean {
  const cls = source.indexOf("class OverviewLayer");
  if (cls < 0) return false;
  const rest = source.slice(cls);
  const update = rest.indexOf("update(");
  if (update < 0) return false;
  return (
    /p\.share/.test(rest.slice(update)) &&
    /classList\.toggle\(\s*["']sharing["']/.test(rest.slice(update))
  );
}

function attachmentsEveryoneOnly(source: string): boolean {
  return (
    /attachmentsAvailable\s*=\s*computed\(/.test(source) &&
    /tab === "region" \|\| tab === "nearby"/.test(source) &&
    /tab === "whisper" && !!this\.bridge\.whisperName\(\)/.test(source)
  );
}

// --- live source gates ----------------------------------------------------
describe("screen-share and group-chat static gates", () => {
  test("G1 single-presenter contract: PRESENTER_MAX = 1 + HandedOver wire kind", () => {
    const contract = read("server/contract/src/lib.rs");
    expect(hasSinglePresenterContract(contract)).toBe(true);
    expect(/pub enum ShareEventKind[\s\S]*?HandedOver/.test(contract)).toBe(true);
    expect(contract.includes("pub const SHARE_GRANT_TTL_MS: u64 = 120_000;")).toBe(true);
  });

  test("G2 dead multi-presenter switcher UI is absent from client source + API", () => {
    const files = walk(CLIENT_SRC, [".ts", ".html", ".css"], true);
    const offenders = files.filter((file) => hasDeadMultiPresenterUi(readFileSync(file, "utf8")));
    expect(offenders.map((f) => path.relative(ROOT, f))).toEqual([]);

    // PresenterBridge still may retain the fallback roster internally, but no
    // component template/CSS may bind switcher ids/classes.
    const stageHtml = read("client/src/app/presenter-stage/presenter-stage.component.html");
    const stageTs = read("client/src/app/presenter-stage/presenter-stage.component.ts");
    const style = read("client/src/app.css");
    for (const src of [stageHtml, stageTs, style]) {
      expect(hasDeadMultiPresenterUi(src)).toBe(false);
    }
  });

  test("G3 ephemeral Region chat: no persisted Region writes + migration 6 purge", () => {
    const serverFiles = [
      path.join(SERVER_APP, "space.rs"),
      ...walk(path.join(SERVER_APP, "space"), [".rs"], false),
    ];
    const writers = serverFiles
      .filter((file) => writesPersistedRegionChat(readFileSync(file, "utf8")))
      .map((f) => path.relative(ROOT, f));
    expect(writers).toEqual([]);

    // `append_chat_history` accepts DM threads only (`channel = 'dm'`);
    // World Chat (`everyone`) and Region are never persisted.
    const dbSources = [read("server/src/app/db.rs"), read("server/src/app/db_chat.rs")].join("\n");
    expect(dbSources).toMatch(
      /channel_ok\s*=\s*row\.channel == "dm"\s*&&\s*is_valid_dm_thread_key\(&row\.room\)/
    );
    expect(hasRegionMigrationSix(read("server/src/app/db_migrations.rs"))).toBe(true);
    expect(read("server/src/app/db_migrations.rs")).toContain(
      "DELETE FROM chat_history WHERE channel = 'everyone';"
    );

    // Client never sends history requests for the ephemeral Region channel.
    const chatChannel = read("client/src/runtime/chat-channel.ts");
    expect(chatChannel).toContain("replaceRegionChat");
    expect(chatChannel).not.toMatch(/sendHistoryRequest\(tab,\s*\{\s*room\s*\}\)/);
  });

  test("G4 Nearby open-floor guards + Region ephemeral session store present", () => {
    const spaceFiles = [
      path.join(SERVER_APP, "space.rs"),
      ...walk(path.join(SERVER_APP, "space"), [".rs"], false),
    ];
    const combined = spaceFiles.map((file) => readFileSync(file, "utf8")).join("\n");
    expect(hasOpenFloorNearbyGuard(combined)).toBe(true);
    // The dedicated guard should live in the decomposed chat module; tolerate
    // either the root or split file paths while keeping both errors in the
    // single error catalog and contract enum.
    const catalog = read("server/src/messages.rs");
    expect(catalog).toContain("pub const ERR_NOT_ON_OPEN_FLOOR");
    expect(catalog).toContain("pub const ERR_NO_ONE_NEARBY");
    const contract = read("server/contract/src/lib.rs");
    expect(contract).toContain('Self::NotOnOpenFloor => "not_on_open_floor"');
    expect(contract).toContain('Self::NoOneNearby => "no_one_nearby"');

    expect(combined).toContain("region_sessions:");
    expect(combined).toContain("prune_empty_region_sessions");
    expect(combined).toContain("REGION_SESSION_NOTES_MAX");
    expect(combined).toContain("clear_region_session");
  });

  test("G5 mobile CSS includes presenter-stage + share-preview rules in portrait & landscape", () => {
    const css = read("client/src/app.css");
    const portrait = mediaBlock(css, "@media (max-width: 720px) {\n  .presenter-stage");
    const landscape = mediaBlock(
      css,
      "@media (pointer: coarse) and (max-height: 520px) {\n  .presenter-stage"
    );
    expect(portrait.length).toBeGreaterThan(0);
    expect(landscape.length).toBeGreaterThan(0);
    expect(mediaHasSharingRules(portrait)).toBe(true);
    expect(mediaHasSharingRules(landscape)).toBe(true);
  });

  test("G6 OverviewLayer.update() highlights p.share presenters", () => {
    expect(overviewHighlightsShare(read("client/src/overview.ts"))).toBe(true);
  });

  test("G7 image attachments are scoped to Here (ephemeral RAM) and open Messages threads", () => {
    expect(attachmentsEveryoneOnly(read("client/src/app/chat/chat.component.ts"))).toBe(true);
  });
});

// --- negative controls: prove each matcher catches a forbidden pattern -----
describe("screen-share and group-chat static gate negative controls", () => {
  test("single-presenter matcher rejects the retired 4-presenter cap", () => {
    expect(hasSinglePresenterContract("pub const PRESENTER_MAX: usize = 4;")).toBe(false);
    expect(hasSinglePresenterContract("pub const PRESENTER_MAX: usize = 1;")).toBe(true);
  });

  test("dead multi-presenter UI matcher catches switcher ids/classes and ignores comments", () => {
    expect(hasDeadMultiPresenterUi('<div id="presenterSwitcher"></div>')).toBe(true);
    expect(hasDeadMultiPresenterUi(".presenter-switcher { display:flex; }")).toBe(true);
    expect(hasDeadMultiPresenterUi('<button class="presenter-tab">')).toBe(true);
    // Comment-only historical mention is tolerated.
    expect(hasDeadMultiPresenterUi("// obsolete #presenterSwitcher is gone")).toBe(false);
    expect(hasDeadMultiPresenterUi('<section id="presenterStage"></section>')).toBe(false);
  });

  test("ephemeral Region matcher rejects persisted Region history writes/missing migration", () => {
    expect(writesPersistedRegionChat('channel: "region".into(),')).toBe(true);
    expect(writesPersistedRegionChat('channel: "everyone".into(),')).toBe(false);
    expect(
      hasRegionMigrationSix(
        "const MIGRATIONS = &[ ( 6, r#\" DELETE FROM chat_history WHERE channel = 'region'; DELETE FROM chat_reactions WHERE channel = 'region'; \"# ) ];"
      )
    ).toBe(true);
    expect(hasRegionMigrationSix('const MIGRATIONS = &[(5, r#""#)];')).toBe(false);
  });

  test("Nearby guard matcher requires both error codes", () => {
    expect(hasOpenFloorNearbyGuard('err("not_on_open_floor")')).toBe(false);
    expect(hasOpenFloorNearbyGuard('err("no_one_nearby")')).toBe(false);
    expect(hasOpenFloorNearbyGuard('err("not_on_open_floor"); err("no_one_nearby")')).toBe(true);
    expect(hasOpenFloorNearbyGuard("err(ERR_NOT_ON_OPEN_FLOOR)")).toBe(false);
    expect(hasOpenFloorNearbyGuard("err(ERR_NO_ONE_NEARBY)")).toBe(false);
    expect(hasOpenFloorNearbyGuard("err(ERR_NOT_ON_OPEN_FLOOR); err(ERR_NO_ONE_NEARBY)")).toBe(
      true
    );
  });

  test("mobile CSS matcher fails closed when either rule is missing", () => {
    expect(mediaHasSharingRules(".presenter-stage { left:10px; }")).toBe(false);
    expect(mediaHasSharingRules(".share-preview { left:10px; }")).toBe(false);
    expect(
      mediaHasSharingRules(".presenter-stage { left:10px; } .share-preview { left:10px; }")
    ).toBe(true);
    const css = "@media (max-width: 720px) { .presenter-stage { left: 0; } }\n";
    expect(mediaHasSharingRules(mediaBlock(css, "@media (max-width: 725px) {"))).toBe(false);
  });

  test("overview share matcher rejects missing p.share or sharing class toggle", () => {
    const good = `class OverviewLayer { update() { v.el.classList.toggle("sharing", !!p.share); } }`;
    expect(overviewHighlightsShare(good)).toBe(true);
    expect(overviewHighlightsShare(`class OverviewLayer { update() { /* p.share */ } }`)).toBe(
      false
    );
    expect(overviewHighlightsShare(`class OverviewLayer { update() { p.share; } }`)).toBe(false);
    expect(
      overviewHighlightsShare(`class Other { update() { p.share; classList.toggle("sharing"); } }`)
    ).toBe(false);
  });

  test("attachments matcher requires explicit Here + open Messages thread scoping", () => {
    expect(
      attachmentsEveryoneOnly(
        `readonly attachmentsAvailable = computed(() => { const tab = this.bridge.activeTab(); if (tab === "region" || tab === "nearby") return true; return tab === "whisper" && !!this.bridge.whisperName(); });`
      )
    ).toBe(true);
    expect(
      attachmentsEveryoneOnly(
        `readonly attachmentsAvailable = computed(() => this.bridge.activeTab() === "everyone");`
      )
    ).toBe(false);
    expect(attachmentsEveryoneOnly("<div>nothing here</div>")).toBe(false);
  });
});
