// Asset-loading tests: delivery-class ordering, critical
// per-stage `onProgress`/stall/failure fallback, non-blocking lazy world
// schedule, pixel-art pending floor placeholders, and accessible
// skeleton/first-load/fallback markup/CSS contracts.

import { describe, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  BOOT_WORLD_KEYS,
  CRITICAL_LOAD_TIMEOUT_MS,
  DEFERRED_WORLD_KEYS,
  LAZY_WORLD_KEYS,
  OfficeLoadError,
  browserCriticalLoaders,
  loadCriticalOfficeAssets,
  memoizedCriticalLoaders,
  mergeWorldImages,
  resolveBootFallbackElements,
  showBootFallback,
  startOfficeLazyAssets,
  withTimeout,
  worldKeysForClass,
  type CriticalAssetBundle,
  type OfficeCriticalLoaders,
} from "../src/art/officeAssets";
import {
  auditPixelBuffer,
  composeStackMap,
  packToken,
  paintPendingFloorPlaceholder,
  paintStackBackdrop,
  resetStackStyleContextForTest,
  configureStackStyleContext,
  getStackStyleContext,
  StackStyle,
  createPixelBuffer,
  getPixel,
  type LayoutFixtures,
} from "../src/map/stack";
import type { MapDoc } from "../src/map/types";
import type { CharacterPack } from "../src/map/character/characterPack";
import { lookFromPreset } from "../src/map/character/catalog";
import { loadBakedWorldImagesForTest } from "./helpers/bakedWorld";
import { loadCharacterPackForTest } from "./helpers/characterPack";

const ROOT = resolve(__dirname, "..", "..");
const DOC = JSON.parse(readFileSync(resolve(ROOT, "maps/office.json"), "utf8")) as MapDoc;
const FIXTURES = JSON.parse(
  readFileSync(resolve(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;
const FULL_WORLD = loadBakedWorldImagesForTest();
const BOOT_WORLD = loadBakedWorldImagesForTest(BOOT_WORLD_KEYS);
const PACK = loadCharacterPackForTest();

function stubBundle(): CriticalAssetBundle {
  return {
    doc: DOC,
    fixtures: FIXTURES,
    worldImages: { ...BOOT_WORLD },
    characterPack: PACK,
    timingsMs: { total: 1 },
  };
}

function fakeLoaders(overrides: Partial<OfficeCriticalLoaders> = {}): OfficeCriticalLoaders {
  return {
    loadMap: () => Promise.resolve(DOC),
    loadFixtures: () => Promise.resolve(FIXTURES),
    loadWorldBoot: () => Promise.resolve({ ...BOOT_WORLD }),
    loadCharacterPack: () => Promise.resolve(PACK),
    ...overrides,
  };
}

const HAS_CANVAS_2D = document.createElement("canvas").getContext("2d") !== null;

describe("delivery-class asset plan (manifest-driven)", () => {
  test("world tiles partition exactly as manifest boot/contextual/deferred classes", () => {
    expect(BOOT_WORLD_KEYS).toEqual(["wood", "wallPanel"]);
    expect([...LAZY_WORLD_KEYS].sort()).toEqual([
      "boardVariants",
      "carpets",
      "materials",
      "menuBoard",
      "rugMotifs",
      "screen",
      "terrazzo",
      "wallLife",
      "whiteboard",
      "window",
    ]);
    expect(DEFERRED_WORLD_KEYS).toEqual(["signage"]);
    const all = [...BOOT_WORLD_KEYS, ...LAZY_WORLD_KEYS, ...DEFERRED_WORLD_KEYS];
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBe(13);
    expect(worldKeysForClass("boot-critical")).toEqual([...BOOT_WORLD_KEYS]);
    expect(getStackStyleContext()).toBeNull();
    expect(Object.keys(browserCriticalLoaders()).sort()).toEqual([
      "loadCharacterPack",
      "loadFixtures",
      "loadMap",
      "loadWorldBoot",
    ]);
  });

  test("memoized loaders fetch/decode each critical resource at most once", async () => {
    let mapCalls = 0;
    let fixtureCalls = 0;
    let worldCalls = 0;
    let atlasCalls = 0;
    const memo = memoizedCriticalLoaders({
      loadMap: () => {
        mapCalls++;
        return Promise.resolve(DOC);
      },
      loadFixtures: () => {
        fixtureCalls++;
        return Promise.resolve(FIXTURES);
      },
      loadWorldBoot: () => {
        worldCalls++;
        return Promise.resolve({ ...BOOT_WORLD });
      },
      loadCharacterPack: () => {
        atlasCalls++;
        return Promise.resolve(PACK);
      },
    });
    await memo.loadMap();
    await memo.loadMap();
    await memo.loadFixtures();
    await memo.loadFixtures();
    await memo.loadWorldBoot();
    await memo.loadWorldBoot();
    await memo.loadCharacterPack();
    await memo.loadCharacterPack();
    expect([mapCalls, fixtureCalls, worldCalls, atlasCalls]).toEqual([1, 1, 1, 1]);
  });
});

describe("critical-first boot + clean fallback", () => {
  test("successful critical load returns the complete bundle + timings", async () => {
    const bundle = await loadCriticalOfficeAssets(fakeLoaders(), { timeoutMs: 200 });
    expect(bundle.doc).toBe(DOC);
    expect(bundle.fixtures).toBe(FIXTURES);
    expect(Object.keys(bundle.worldImages).sort()).toEqual([...BOOT_WORLD_KEYS].sort());
    expect(bundle.characterPack).toBe(PACK);
    expect(bundle.timingsMs.total).toBeGreaterThanOrEqual(0);
    for (const key of ["map", "fixtures", "world-boot", "character-atlas"] as const) {
      expect(bundle.timingsMs[key]).toBeGreaterThanOrEqual(0);
    }
  });

  test("critical load reports each required-asset stage once for the first-load page", async () => {
    const events: string[] = [];
    const bundle = await loadCriticalOfficeAssets(fakeLoaders(), {
      timeoutMs: 200,
      onProgress: (stage) => events.push(stage),
    });
    expect(bundle.doc).toBe(DOC);
    expect(events).toHaveLength(4);
    expect(new Set(events)).toEqual(new Set(["map", "fixtures", "world-boot", "character-atlas"]));
  });

  test("a throwing progress observer never rejects or masks the critical bundle", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const bundle = await loadCriticalOfficeAssets(fakeLoaders(), {
        timeoutMs: 200,
        onProgress: () => {
          throw new Error("observer failed");
        },
      });
      expect(bundle.doc).toBe(DOC);
      expect(spy).toHaveBeenCalledTimes(4);
    } finally {
      spy.mockRestore();
    }
  });

  test("each critical stage failure rejects with a named OfficeLoadError", async () => {
    const cases: Array<[keyof OfficeCriticalLoaders, string]> = [
      ["loadMap", "map"],
      ["loadFixtures", "fixtures"],
      ["loadWorldBoot", "world-boot"],
      ["loadCharacterPack", "character-atlas"],
    ];
    for (const [method, stage] of cases) {
      const loaders = fakeLoaders({
        [method]: () => Promise.reject(new Error("boom")),
      } as Partial<OfficeCriticalLoaders>);
      await expect(loadCriticalOfficeAssets(loaders, { timeoutMs: 100 })).rejects.toMatchObject({
        name: "OfficeLoadError",
        stage,
        timedOut: false,
      });
    }
  });

  test("a stalled critical stage times out (fake timers) instead of hanging boot", async () => {
    const loaders = fakeLoaders({
      loadCharacterPack: () => new Promise<CharacterPack>(() => {}),
    });
    await expect(
      withTimeout(loaders.loadCharacterPack(), 50, "character-atlas")
    ).rejects.toMatchObject({ stage: "character-atlas", timedOut: true });

    // Fake timer test for the full parallel loader.
    const realSetTimeout = globalThis.setTimeout;
    const pending: Array<() => void> = [];
    const fakeSetTimeout = (fn: () => void, _ms: number): unknown => {
      pending.push(fn);
      return pending.length;
    };
    const promise = loadCriticalOfficeAssets(
      fakeLoaders({ loadWorldBoot: () => new Promise(() => {}) }),
      {
        timeoutMs: 25,
        timers: {
          setTimeout: fakeSetTimeout,
          clearTimeout: () => {},
          now: () => 0,
        },
      }
    );
    // Only the stalled world-boot timer stays pending after the other loaders
    // resolve; firing it rejects the bundle with its stage name.
    pending[2]?.();
    let caught: unknown = null;
    try {
      await promise;
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(OfficeLoadError);
    expect((caught as OfficeLoadError).timedOut).toBe(true);
    expect((caught as OfficeLoadError).stage).toBe("world-boot");
    void realSetTimeout;
  });

  test("shape mismatches and missing boot tiles fail fast with stage errors", async () => {
    const badFixtures = fakeLoaders({
      loadFixtures: () =>
        Promise.resolve({ ...FIXTURES, size: { w: 10, h: 10 } } as LayoutFixtures),
    });
    await expect(loadCriticalOfficeAssets(badFixtures)).rejects.toMatchObject({
      stage: "fixtures",
    });
    const noTile = fakeLoaders({
      loadWorldBoot: () => Promise.resolve({ wood: BOOT_WORLD.wood }),
    });
    await expect(loadCriticalOfficeAssets(noTile)).rejects.toMatchObject({
      stage: "world-boot",
    });
    expect(CRITICAL_LOAD_TIMEOUT_MS).toBeGreaterThanOrEqual(1000);
  });

  test("stub bundle matches the expected boot shape", () => {
    const b = stubBundle();
    expect(b.worldImages.wood).toBeDefined();
    expect(b.worldImages.wallPanel).toBeDefined();
    expect(b.worldImages.carpets).toBeUndefined();
    expect(PACK.cellForLook(lookFromPreset("sunny"), "head", 0)!.width).toBe(32);
  });
});

describe("lazy contextual/deferred world schedule (never blocks input)", () => {
  test("loads contextual first then deferred, merges images, reports stage transitions", async () => {
    const events: string[] = [];
    const requested: string[][] = [];
    const result = await startOfficeLazyAssets(
      {
        onStage: (stage, state) => events.push(`${stage}:${state}`),
        onImages: (images, stage) => {
          requested.push(Object.keys(images).sort());
          expect(stage === "contextual" || stage === "deferred").toBe(true);
        },
      },
      {
        deferStart: false,
        loaders: {
          loadWorld: (keys) => {
            requested.push([...keys].sort());
            return Promise.resolve(loadWorldSubset(keys));
          },
        },
      }
    );
    expect(result.contextual).toBe("ready");
    expect(result.deferred).toBe("ready");
    expect(events).toEqual([
      "contextual:pending",
      "contextual:ready",
      "deferred:pending",
      "deferred:ready",
    ]);
    expect(requested[0]).toEqual([...LAZY_WORLD_KEYS].sort());
    expect(requested[2]).toEqual([...DEFERRED_WORLD_KEYS].sort());
    expect(Object.keys(result.images).sort()).toEqual(
      [...LAZY_WORLD_KEYS, ...DEFERRED_WORLD_KEYS].sort()
    );
  });

  test("a lazy failure marks the stage failed, never blocks, and still tries deferred", async () => {
    const events: string[] = [];
    const calls: string[][] = [];
    const result = await startOfficeLazyAssets(
      {
        onStage: (stage, state, error) =>
          events.push(error ? `${stage}:${state}:${error}` : `${stage}:${state}`),
        onImages: () => {},
      },
      {
        deferStart: false,
        loaders: {
          loadWorld: (keys) => {
            calls.push([...keys]);
            if (keys.includes("carpets")) return Promise.reject(new Error("network hiccup"));
            return Promise.resolve(loadWorldSubset(keys));
          },
        },
      }
    );
    expect(result.contextual).toBe("failed");
    expect(result.deferred).toBe("ready");
    expect(calls.length).toBe(2);
    expect(events.some((e) => e.startsWith("contextual:failed:network hiccup"))).toBe(true);
    expect(events).toContain("deferred:ready");
    expect(Object.keys(result.images)).toEqual([...DEFERRED_WORLD_KEYS]);
    expect(mergeWorldImages({ ...BOOT_WORLD }, result.images).signage).toBeDefined();
  });

  test("a hung lazy stage times out, reports a failed stage and never leaves pending forever (MEDIA-2)", async () => {
    const events: string[] = [];
    const result = await startOfficeLazyAssets(
      {
        onStage: (stage, state, error) =>
          events.push(error ? `${stage}:${state}:${error}` : `${stage}:${state}`),
      },
      {
        deferStart: false,
        timeoutMs: 25,
        loaders: {
          loadWorld: (keys) =>
            keys.includes("carpets")
              ? new Promise(() => {}) // never resolves (hung image)
              : Promise.resolve(loadWorldSubset(keys)),
        },
      }
    );
    expect(result.contextual).toBe("failed");
    expect(result.deferred).toBe("ready");
    expect(
      events.some((e) =>
        e.startsWith("contextual:failed:contextual assets did not load within 25 ms")
      )
    ).toBe(true);
  });

  test("timer hooks make lazy timeouts deterministic without wall-clock waits", async () => {
    const pendingTimers: Array<() => void> = [];
    const promise = startOfficeLazyAssets(
      {},
      {
        deferStart: false,
        timeoutMs: 100,
        timers: {
          setTimeout: (fn) => {
            pendingTimers.push(fn);
            return pendingTimers.length;
          },
          clearTimeout: () => {},
          now: () => 0,
        },
        loaders: {
          loadWorld: (keys) =>
            keys.includes("carpets")
              ? new Promise(() => {})
              : Promise.resolve(loadWorldSubset(keys)),
        },
      }
    );
    pendingTimers[0]?.();
    const result = await promise;
    expect(result.contextual).toBe("failed");
  });
});

function loadWorldSubset(keys: readonly string[]) {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const value = FULL_WORLD[key as keyof typeof FULL_WORLD];
    if (value) out[key] = value;
  }
  return out as typeof BOOT_WORLD;
}

describe("pending boot backdrop placeholder + lazy repaint parity", () => {
  test("boot-critical wood+wall paint succeeds with palette-locked pixel placeholders", () => {
    // A fresh backdrop with allowPending paints wood + walls fully and floors
    // whose tiles are still lazy-pending as the designed checker placeholder.
    const boot = createPixelBuffer(DOC.size.w, DOC.size.h, 0);
    paintStackBackdrop(boot, DOC, FIXTURES, BOOT_WORLD, {
      background: "paperShade",
      allowPending: true,
    });
    const bootAudit = auditPixelBuffer(boot);
    expect(bootAudit.partialAlpha).toBe(0);
    expect(bootAudit.distinctColors).toBeLessThanOrEqual(256);
    // Wood office floor painted (not placeholder), coffee terrazzo pending.
    const woodZone = FIXTURES.floors.find((f) => f.id === "office_floor_base")!;
    const coffeeFloor = FIXTURES.floors.find((f) => f.id === "coffee_floor")!;
    expect(getPixel(boot, woodZone.rect.x + 20, woodZone.rect.y + 30)).not.toBe(
      packToken("paperShade")
    );
    // Coffee floor rect corner sits inside the coffee walls, check a point in
    // the open arrival plaza where the placeholder checker is visible.
    const px = coffeeFloor.rect.x + 20;
    const py = coffeeFloor.rect.y + 700;
    const pendingColour = getPixel(boot, px, py);
    expect([packToken("paperShade"), packToken("board")]).toContain(pendingColour);

    // The same backdrop with a missing tile and allowPending absent throws.
    expect(() =>
      paintStackBackdrop(createPixelBuffer(DOC.size.w, DOC.size.h, 0), DOC, FIXTURES, BOOT_WORLD)
    ).toThrow(/missing baked world image/);

    // Full lazy repaint swaps the placeholder for real terrazzo + rugs; no
    // partial alpha, ≤256 colours, deterministic compose.
    const complete = createPixelBuffer(DOC.size.w, DOC.size.h, 0);
    paintStackBackdrop(complete, DOC, FIXTURES, FULL_WORLD, { background: "paperShade" });
    expect(getPixel(complete, px, py)).not.toBe(pendingColour);
    const fullAudit = auditPixelBuffer(complete);
    expect(fullAudit.partialAlpha).toBe(0);
    expect(fullAudit.distinctColors).toBeLessThanOrEqual(256);

    // Composed boot map (wood + wall panel only) is already a playable hard-pixel frame.
    const composed = composeStackMap(DOC, FIXTURES, BOOT_WORLD, {
      background: "paperShade",
      allowPending: true,
    });
    const bootFrame = composed.render();
    const frameAudit = auditPixelBuffer(bootFrame);
    expect(frameAudit.partialAlpha).toBe(0);
    expect(frameAudit.transparent).toBe(0);
    expect(frameAudit.distinctColors).toBeLessThanOrEqual(256);
    expect(composed.props.length).toBe(FIXTURES.props.filter((p) => p.surface !== "wall").length);
    // Placeholder helper is deterministic and uses only palette tokens.
    const probe = createPixelBuffer(64, 32, 0);
    paintPendingFloorPlaceholder(probe, { x: 0, y: 0, w: 64, h: 32 });
    expect(getPixel(probe, 0, 0)).toBe(packToken("wallShade"));
    expect(getPixel(probe, 2, 2)).toBe(packToken("paperShade"));
    expect(getPixel(probe, 10, 2)).toBe(packToken("board"));
  });

  test("StackStyle is the configured default map paint style; context registration is explicit", () => {
    resetStackStyleContextForTest();
    expect(getStackStyleContext()).toBeNull();
    configureStackStyleContext({
      fixtures: FIXTURES,
      images: FULL_WORLD,
      allowPending: false,
    });
    const ctx = getStackStyleContext();
    expect(ctx?.fixtures).toBe(FIXTURES);
    const style = new StackStyle({ fixtures: FIXTURES, images: FULL_WORLD });
    expect(style.layers()).toEqual([{ kind: "*" }]);
    // Painting needs a DOM canvas; pure contract checks above always run and
    // the paint assertions execute when a 2D context exists.
    if (HAS_CANVAS_2D) {
      const canvas = style.paint(DOC);
      expect(canvas.width).toBe(DOC.size.w);
      expect(canvas.height).toBe(DOC.size.h);
      expect(style.composed?.props.length).toBeGreaterThan(500);
    }
    resetStackStyleContextForTest();
  });
});

describe("stack scene picking parity (tooltip precondition)", () => {
  test("pickHit resolves cached voxel props through their per-pixel sprite depth", () => {
    const composed = composeStackMap(DOC, FIXTURES, FULL_WORLD);
    composed.scene.renderStage();
    const fixture = FIXTURES.props.find((p) => p.id === "west_lounge_sofa")!;
    let found: string | null = null;
    for (let dy = -30; dy <= 20 && !found; dy += 2) {
      for (let dx = -50; dx <= 50; dx += 2) {
        const hit = composed.scene.pickHit(fixture.x + dx, fixture.y + dy);
        if (hit?.entity?.id === fixture.id) {
          found = hit.entity.id;
          expect(Number.isFinite(hit.depth)).toBe(true);
          break;
        }
      }
    }
    expect(found).toBe(fixture.id);
    // Empty matte area outside the map frame has no prop hit.
    expect(composed.scene.pickHit(5, 5)).toBeNull();
  });
});

describe("accessible loading skeleton / boot fallback DOM contracts", () => {
  const HTML = readFileSync(resolve(ROOT, "client/index.html"), "utf8");
  const LOBBY_HTML = readFileSync(
    resolve(ROOT, "client/src/app/lobby/lobby.component.html"),
    "utf8"
  );
  const CHAT_HTML = readFileSync(resolve(ROOT, "client/src/app/chat/chat.component.html"), "utf8");
  const CABINET_HTML = readFileSync(
    resolve(ROOT, "client/src/app/cabinet/cabinet.component.html"),
    "utf8"
  );
  const AVATAR_MENU_HTML = readFileSync(
    resolve(ROOT, "client/src/app/avatar-menu/avatar-menu.component.html"),
    "utf8"
  );
  const SELF_CARD_HTML = readFileSync(
    resolve(ROOT, "client/src/app/self-card/self-card.component.html"),
    "utf8"
  );
  const CUSTOMIZER_HTML = readFileSync(
    resolve(ROOT, "client/src/app/customizer/customizer.component.html"),
    "utf8"
  );
  const STATUS_HTML = readFileSync(
    resolve(ROOT, "client/src/app/office-status/office-status.component.html"),
    "utf8"
  );
  const OVERLAY_HTML = readFileSync(
    resolve(ROOT, "client/src/app/office-overlay/office-overlay.component.html"),
    "utf8"
  );
  const TOASTS_HTML = readFileSync(
    resolve(ROOT, "client/src/app/toasts/toasts.component.html"),
    "utf8"
  );
  const BOOT_FALLBACK_HTML = readFileSync(
    resolve(ROOT, "client/src/app/boot-fallback/boot-fallback.component.html"),
    "utf8"
  );
  const PRESENTER_HTML = readFileSync(
    resolve(ROOT, "client/src/app/presenter-stage/presenter-stage.component.html"),
    "utf8"
  );
  const WORLD_HTML = readFileSync(
    resolve(ROOT, "client/src/app/world-host/world-host.component.html"),
    "utf8"
  );
  const CSS = readFileSync(resolve(ROOT, "client/src/app.css"), "utf8");

  test("markup carries skeleton status, live cues, tooltip and hidden fallback dialog", () => {
    expect(STATUS_HTML).toMatch(/id="worldStatus"[\s\S]*?role="status"[\s\S]*?aria-live="polite"/);
    expect(STATUS_HTML).toMatch(/id="characterCue"[\s\S]*?role="status"[\s\S]*?aria-live="polite"/);
    expect(OVERLAY_HTML).toContain('id="objectTip"');
    expect(OVERLAY_HTML).toContain('role="tooltip"');
    expect(BOOT_FALLBACK_HTML).toMatch(
      /id="bootFallback"[\s\S]*?class="boot-fallback"[\s\S]*?role="alertdialog"[\s\S]*?aria-modal="true"/
    );
    expect(BOOT_FALLBACK_HTML).toContain('id="bootFallbackRetry"');
    expect(BOOT_FALLBACK_HTML).toContain('id="bootFallbackTitle"');
    expect(BOOT_FALLBACK_HTML).toContain('id="bootFallbackMessage"');
    expect(HTML).toMatch(/<title>vOffice<\/title>/);
    expect(CUSTOMIZER_HTML).toContain('id="characterRows"');
    // The lobby/auth screen is owned by the standalone Angular
    // component inside app-root, not static index markup.
    expect(HTML).toContain("<app-root></app-root>");
    expect(HTML).not.toContain('id="loginForm"');
    expect(LOBBY_HTML).toContain('aria-label="vOffice"');
    expect(LOBBY_HTML).toContain('id="loginForm"');
    expect(LOBBY_HTML).toContain('id="signupInvite"');
    // Chat ledger/bubble are owned by the Angular chat component.
    expect(HTML).not.toContain('id="chatLedger"');
    expect(HTML).not.toContain('id="chatBubble"');
    expect(CHAT_HTML).toContain('id="chatLedger"');
    expect(CHAT_HTML).toContain('id="chatBubble"');
    expect(CHAT_HTML).toContain('id="feed"');
    // The Filing Cabinet modal is owned by the Angular cabinet.
    expect(HTML).not.toContain('id="adminModal"');
    expect(HTML).not.toContain('id="cabinetBody"');
    expect(CABINET_HTML).toContain('id="adminModal"');
    expect(CABINET_HTML).toContain('id="cabinetBody"');
    expect(CABINET_HTML).toContain('id="inviteMintForm"');
    // Region sign/occupancy/claim, cues and online pill moved to Angular.
    for (const dead of [
      "regionName",
      "regionOcc",
      "claimBtn",
      "zoneCue",
      "characterCue",
      "onlineCount",
      "onlineDots",
      "gearBtn",
      "worldStatus",
    ]) {
      expect(HTML).not.toContain(`id="${dead}"`);
      expect(STATUS_HTML).toContain(`id="${dead}"`);
    }
    for (const dead of [
      "signs",
      "zoomIn",
      "zoomFit",
      "zoomOut",
      "goToCharacter",
      "voiceRing",
      "objectTip",
    ]) {
      expect(HTML).not.toContain(`id="${dead}"`);
      expect(OVERLAY_HTML).toContain(`id="${dead}"`);
    }
    // The toast queue is owned by the Angular toasts component.
    expect(HTML).not.toContain('id="toasts"');
    expect(TOASTS_HTML).toContain('id="toasts"');
    expect(TOASTS_HTML).toContain('aria-live="assertive"');
    // The critical-boot fallback dialog is owned by Angular.
    expect(HTML).not.toContain('id="bootFallback"');
    expect(HTML).not.toContain('id="bootFallbackRetry"');
    expect(BOOT_FALLBACK_HTML).toContain("aria-hidden");
    // First-load page DOM/ARIA belongs to the Angular component, not index.html;
    // semantic DOM/ARIA is owned by BootLoadingComponent specs + E2E.
    expect(HTML).not.toContain('id="bootLoading"');
    expect(HTML).not.toContain('id="bootLoadingStatus"');
    // Presenter stage and the Phaser world/tag-layer host are Angular-owned.
    expect(HTML).not.toContain('id="world"');
    expect(WORLD_HTML).toContain('id="world"');
    expect(WORLD_HTML).toContain('class="tags-layer"');
    for (const dead of ["presenterStage", "presenterVideo", "presenterLabel"]) {
      expect(HTML).not.toContain(`id="${dead}"`);
      expect(PRESENTER_HTML).toContain(`id="${dead}"`);
    }
    // The avatar action menu is owned by the Angular avatar-menu component.
    expect(HTML).not.toContain('id="avMenu"');
    expect(HTML).not.toContain('id="pokeBtn"');
    expect(AVATAR_MENU_HTML).toContain('id="avMenu"');
    expect(AVATAR_MENU_HTML).toContain('id="pokeBtn"');
    expect(AVATAR_MENU_HTML).toContain('id="whisperBtn"');
    // The bottom-left self-card is owned by the Angular self-card.
    expect(HTML).not.toContain('id="selfCard"');
    expect(HTML).not.toContain('id="micBtn"');
    expect(HTML).not.toContain('id="sharePreview"');
    for (const id of [
      "selfCard",
      "meName",
      "meRole",
      "micBtn",
      "shareBtn",
      "homeBtn",
      "customizerBtn",
      "namesBtn",
      "audioBtn",
      "accountBtn",
      "sharePreview",
      "voiceToggle",
      "voiceRoster",
    ]) {
      expect(SELF_CARD_HTML).toContain(`id="${id}"`);
    }
    // The customizer modal is owned by the Angular customizer.
    expect(HTML).not.toContain('id="customizerModal"');
    expect(HTML).not.toContain('id="characterRows"');
    for (const id of [
      "customizerModal",
      "charTabList",
      "characterRows",
      "previewWalk",
      "previewStand",
      "closeCustomizer",
      "cancelCustomizer",
      "saveCustomizer",
    ]) {
      expect(CUSTOMIZER_HTML).toContain(`id="${id}"`);
    }
  });

  test("CSS keeps a hard-pixel pending skeleton state and reduced-motion collapse", () => {
    expect(CSS).toMatch(/\.world\[data-world="pending"\]/);
    expect(CSS).toMatch(/\.world-status\.show/);
    expect(CSS).toMatch(/\.world-status \{[\s\S]*?transition: opacity var\(--motion-medium\)/);
    expect(CSS).toMatch(/\.boot-fallback/);
    expect(CSS).toMatch(/\.object-tip/);
    expect(CSS).toMatch(/\.opt-btn/);
    expect(CSS).toMatch(/\.opt-btn\[aria-pressed="true"\]::before \{ content: "✓ ";/);
    expect(CSS).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?transition-duration: 0ms !important/
    );
  });

  test("showBootFallback focuses retry, labels cause and wires reload without XSS", () => {
    const makeEl = () => ({
      className: "boot-fallback is-hidden",
      attrs: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
      textContent: "",
      onclick: null as null | (() => void),
      focused: false,
      classList: {
        removed: [] as string[],
        removed_: [] as string[],
        remove(this: { removed: string[] }, cls: string) {
          this.removed.push(cls);
        },
      },
      setAttribute(k: string, v: string) {
        this.attrs[k] = v;
      },
      focus() {
        this.focused = true;
      },
    });
    const overlay = makeEl();
    const message = makeEl();
    const retry = makeEl();
    const doc = {
      getElementById(id: string) {
        if (id === "bootFallback") return overlay;
        if (id === "bootFallbackMessage") return message;
        if (id === "bootFallbackRetry") return retry;
        return null;
      },
    } as unknown as Document;
    const els = resolveBootFallbackElements(doc);
    expect(els?.overlay).toBe(overlay);
    showBootFallback(new OfficeLoadError("character-atlas", "lost"), { doc, reload: () => {} });
    expect(overlay.classList.removed).toContain("is-hidden");
    expect(overlay.attrs["aria-hidden"]).toBe("false");
    expect(overlay.dataset.reason).toBe("character-atlas");
    expect(message.textContent).toContain("failed to load");
    expect(retry.focused).toBe(true);
    expect(typeof retry.onclick).toBe("function");

    showBootFallback(new OfficeLoadError("map", "slow", true), {
      doc,
      reload: () => {
        throw new Error("reloaded");
      },
    });
    expect(message.textContent).toContain("too long");
    expect(() => retry.onclick?.()).toThrow("reloaded");
  });
});
