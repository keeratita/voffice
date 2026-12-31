// Critical-first asset loading.
//
// Boot playable frame waits only for the critical set: shared layout geometry
// (office.json + derived fixtures), twice-checked boot-critical world tiles
// (wood floor + wall panel from the delivery manifest), and the boot-critical
// Character atlas. Everything else is scheduled lazily after the scene is
// interactive:
//   - contextual-lazy world tiles (carpets, terrazzo, rug motifs, fixtures,
//     materials) load next and trigger a non-blocking repaint;
//   - deferred-decorative signage/decals + HUD chrome load last behind the
//     designed pixel skeleton/placeholders.
// Critical failures/stalls reject with a structured error so main can show the
// clean full-screen fallback; lazy failures leave placeholders in place and
// never block movement/input.

import type { MapDoc } from "../map/types";
import type { LayoutFixtures } from "../map/stack/layoutFixtures";
import type { CharacterAtlas } from "../map/stack/characterCompositor";
import {
  ALL_WORLD_IMAGE_KEYS,
  WORLD_ARTIFACT_IDS,
  loadWorldBakedImages,
  type WorldBakedImages,
  type WorldImageKey,
} from "../map/stack/worldAssets";
import { artifactsByClass, type DeliveryClass } from "./baked";
import { loadCharacterAtlas } from "../map/character/atlasLoader";

import { validateRoomRules } from "../map/geometry";

import { MapRepository } from "../map/repository";
import { MAP_ASSET_ERRORS, MAP_BOOT_FALLBACK, MAP_LOGS } from "../map/mapMessages";

export const OFFICE_MAP_URL = "/maps/office.json";
export const OFFICE_FIXTURES_URL = "/maps/layout-fixtures.json";
export const CRITICAL_LOAD_TIMEOUT_MS = 8000;

export function worldKeysForClass(cls: DeliveryClass): WorldImageKey[] {
  const ids = new Set(artifactsByClass(cls).map((a) => a.id));
  return ALL_WORLD_IMAGE_KEYS.filter((key) => ids.has(WORLD_ARTIFACT_IDS[key]));
}

/** Boot-critical world images: exactly world.floor.wood + world.wall.panel. */
export const BOOT_WORLD_KEYS: readonly WorldImageKey[] = worldKeysForClass("boot-critical");
/** Contextual-lazy world tiles (repainted after first playable frame). */
export const LAZY_WORLD_KEYS: readonly WorldImageKey[] = worldKeysForClass("contextual-lazy");
/** Deferred-decorative world images (signage/decals; harmless if late). */
export const DEFERRED_WORLD_KEYS: readonly WorldImageKey[] =
  worldKeysForClass("deferred-decorative");

export const CRITICAL_STAGES = ["map", "fixtures", "world-boot", "character-atlas"] as const;
export type CriticalStage = (typeof CRITICAL_STAGES)[number];

export class OfficeLoadError extends Error {
  readonly stage: CriticalStage | "unknown";
  readonly timedOut: boolean;
  constructor(stage: CriticalStage | "unknown", message: string, timedOut = false) {
    super(message);
    this.name = "OfficeLoadError";
    this.stage = stage;
    this.timedOut = timedOut;
  }
}

export interface OfficeCriticalLoaders {
  loadMap(): Promise<MapDoc>;
  loadFixtures(): Promise<LayoutFixtures>;
  loadWorldBoot(): Promise<WorldBakedImages>;
  loadCharacterAtlas(): Promise<CharacterAtlas>;
}

export interface CriticalAssetBundle {
  doc: MapDoc;
  fixtures: LayoutFixtures;
  worldImages: WorldBakedImages;
  characterAtlas: CharacterAtlas;
  timingsMs: Partial<Record<CriticalStage | "total", number>>;
}

export interface TimerHooks {
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
  now?: () => number;
}

function defaultTimerHooks(): Required<TimerHooks> {
  return {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  };
}

export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  stage: CriticalStage,
  hooks: TimerHooks = {}
): Promise<T> {
  const timers = { ...defaultTimerHooks(), ...hooks };
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const id = timers.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new OfficeLoadError(stage, MAP_ASSET_ERRORS.stageTimeout(stage, ms), true));
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(id);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(id);
        const message = err instanceof Error ? err.message : String(err);
        reject(new OfficeLoadError(stage, message));
      }
    );
  });
}

/** Browser fetch + decode loaders for the real app. */
export function browserCriticalLoaders(): OfficeCriticalLoaders {
  const fetchJson = async <T>(url: string, label: string): Promise<T> => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(MAP_ASSET_ERRORS.loadFailed(label, res.status, url));
    return (await res.json()) as T;
  };
  // Boot map loading goes through the single MapRepository seam (
  // ME-06); versioned live updates reuse the same cache/validation pathway.
  const mapRepository = new MapRepository(OFFICE_MAP_URL);
  return {
    loadMap: async () => {
      let doc: MapDoc;
      try {
        doc = await mapRepository.load();
      } catch (err) {
        throw new Error(err instanceof Error ? err.message : MAP_ASSET_ERRORS.mapLoadFailed);
      }
      if (!doc?.size?.w || !doc?.size?.h || !Array.isArray(doc.rooms)) {
        throw new Error(MAP_ASSET_ERRORS.mapDocShapeInvalid);
      }
      const ruleProblems = validateRoomRules(
        doc,
        doc.schema === "voffice-map/3" || doc.profile === "custom"
          ? "custom"
          : "voffice-layout-v4"
      );
      if (ruleProblems.length) {
        throw new Error(MAP_ASSET_ERRORS.mapDocViolatesRules(ruleProblems));
      }
      return doc;
    },
    loadFixtures: async () => {
      const fixtures = await fetchJson<LayoutFixtures>(
        OFFICE_FIXTURES_URL,
        MAP_ASSET_ERRORS.layoutFixturesLabel
      );
      if (!fixtures?.size?.w || !Array.isArray(fixtures.seats) || !Array.isArray(fixtures.props)) {
        throw new Error(MAP_ASSET_ERRORS.layoutFixturesShapeInvalid);
      }
      return fixtures;
    },
    loadWorldBoot: () => loadWorldBakedImages(BOOT_WORLD_KEYS),
    loadCharacterAtlas: () => loadCharacterAtlas(),
  };
}

const CRITICAL_STAGE_LOADERS: Record<
  CriticalStage,
  (loaders: OfficeCriticalLoaders) => Promise<unknown>
> = {
  map: (loaders) => loaders.loadMap(),
  fixtures: (loaders) => loaders.loadFixtures(),
  "world-boot": (loaders) => loaders.loadWorldBoot(),
  "character-atlas": (loaders) => loaders.loadCharacterAtlas(),
};

/** Cache + token helper so layout/art remains one fetch per page boot. */
export function memoizedCriticalLoaders(loaders: OfficeCriticalLoaders): OfficeCriticalLoaders {
  let mapP: Promise<MapDoc> | null = null;
  let fixturesP: Promise<LayoutFixtures> | null = null;
  let worldP: Promise<WorldBakedImages> | null = null;
  let atlasP: Promise<CharacterAtlas> | null = null;
  return {
    loadMap: () => (mapP ??= loaders.loadMap()),
    loadFixtures: () => (fixturesP ??= loaders.loadFixtures()),
    loadWorldBoot: () => (worldP ??= loaders.loadWorldBoot()),
    loadCharacterAtlas: () => (atlasP ??= loaders.loadCharacterAtlas()),
  };
}

/**
 * Load the critical set in parallel with per-stage stall/failure timeouts.
 * Throws an `OfficeLoadError` naming the failing stage; main turns that into
 * the clean boot-fallback overlay. Rejects on any stage failure (no partial
 * first frame with missing map/character assets).
 */
export async function loadCriticalOfficeAssets(
  loaders: OfficeCriticalLoaders,
  opts: {
    timeoutMs?: number;
    timers?: TimerHooks;
    /** Called once per required stage as it resolves (first-load progress). */
    onProgress?: (stage: CriticalStage) => void;
  } = {}
): Promise<CriticalAssetBundle> {
  const timeoutMs = opts.timeoutMs ?? CRITICAL_LOAD_TIMEOUT_MS;
  const timers = { ...defaultTimerHooks(), ...(opts.timers ?? {}) };
  const t0 = timers.now();
  const stages: Array<[CriticalStage, Promise<unknown>]> = CRITICAL_STAGES.map((stage) => [
    stage,
    withTimeout(CRITICAL_STAGE_LOADERS[stage](loaders), timeoutMs, stage, opts.timers),
  ]);
  const result = await Promise.all(
    stages.map(async ([stage, promise]) => {
      const value = await promise;
      try {
        opts.onProgress?.(stage);
      } catch (err) {
        // Progress observers are presentation-only and must never fail loading
        // or mask a concurrent OfficeLoadError from another stage.
        console.error(MAP_LOGS.progressObserverFailed(stage), err);
      }
      return [stage, value, timers.now()] as const;
    })
  );
  let doc: MapDoc | null = null;
  let fixtures: LayoutFixtures | null = null;
  let worldImages: WorldBakedImages | null = null;
  let characterAtlas: CharacterAtlas | null = null;
  const timingsMs: Partial<Record<CriticalStage | "total", number>> = {};
  for (const [stage, value, end] of result) {
    timingsMs[stage] = Math.round(end - t0);
    if (stage === "map") doc = value as MapDoc;
    else if (stage === "fixtures") fixtures = value as LayoutFixtures;
    else if (stage === "world-boot") worldImages = value as WorldBakedImages;
    else characterAtlas = value as CharacterAtlas;
  }
  if (!doc || !fixtures || !worldImages || !characterAtlas) {
    throw new OfficeLoadError("unknown", MAP_ASSET_ERRORS.criticalBundleIncomplete);
  }
  if (doc.size.w !== fixtures.size.w || doc.size.h !== fixtures.size.h) {
    throw new OfficeLoadError(
      "fixtures",
      MAP_ASSET_ERRORS.fixturesMapSizeMismatch(fixtures.size.w, fixtures.size.h, doc.size.w, doc.size.h)
    );
  }
  for (const key of BOOT_WORLD_KEYS) {
    if (!worldImages[key]) {
      throw new OfficeLoadError("world-boot", MAP_ASSET_ERRORS.bootWorldImageMissing(key));
    }
  }
  timingsMs.total = Math.round(timers.now() - t0);
  return { doc, fixtures, worldImages, characterAtlas, timingsMs };
}

/* -------------------------- lazy asset schedule -------------------------- */

export type LazyStage = "contextual" | "deferred";
export type LazyStageState = "pending" | "ready" | "failed";

export interface LazyAssetLoaders {
  loadWorld(keys: readonly WorldImageKey[]): Promise<WorldBakedImages>;
}

export interface LazyScheduleCallbacks {
  onImages?(images: WorldBakedImages, stage: LazyStage): void;
  onStage?(stage: LazyStage, state: LazyStageState, error?: string): void;
}

export const LAZY_LOAD_TIMEOUT_MS = 8000;

export interface LazyScheduleOptions {
  loaders?: LazyAssetLoaders;
  /** Defer start to the next macrotask so the first playable frame paints. */
  deferStart?: boolean;
  /** Per-stage stall timeout (default LAZY_LOAD_TIMEOUT_MS; 0 disables). */
  timeoutMs?: number;
  timers?: TimerHooks;
}

/** Per-stage timeout for lazy world assets: a hung image request must fail
 * the stage (partial status + retry) rather than leaving the office pending
 * with aria-busy forever (MEDIA-2). */
export function withLazyTimeout<T>(
  promise: Promise<T>,
  ms: number,
  stage: LazyStage,
  hooks: TimerHooks = {}
): Promise<T> {
  const timers = { ...defaultTimerHooks(), ...hooks };
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const id = timers.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(MAP_ASSET_ERRORS.lazyStageTimeout(stage, ms)));
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(id);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    );
  });
}

export interface LazyScheduleResult {
  contextual: LazyStageState;
  deferred: LazyStageState;
  images: WorldBakedImages;
}

function defaultLazyLoaders(): LazyAssetLoaders {
  return { loadWorld: (keys) => loadWorldBakedImages(keys) };
}

/**
 * Queue contextual-lazy then deferred-decorative world assets. Neither stage
 * blocks input; failures are reported to `onStage("failed")` and leave the
 * accessible pixel placeholders/fallback visuals in place for a later reload.
 */
export function startOfficeLazyAssets(
  callbacks: LazyScheduleCallbacks = {},
  opts: LazyScheduleOptions = {}
): Promise<LazyScheduleResult> {
  const loaders = opts.loaders ?? defaultLazyLoaders();
  const timeoutMs = opts.timeoutMs ?? LAZY_LOAD_TIMEOUT_MS;
  const timed = <T>(stage: LazyStage, promise: Promise<T>): Promise<T> =>
    timeoutMs > 0 ? withLazyTimeout(promise, timeoutMs, stage, opts.timers) : promise;
  const run = async (): Promise<LazyScheduleResult> => {
    const merged: WorldBakedImages = {};
    let contextual: LazyStageState = "pending";
    let deferred: LazyStageState = "pending";
    callbacks.onStage?.("contextual", "pending");
    try {
      const images = await timed("contextual", loaders.loadWorld(LAZY_WORLD_KEYS));
      Object.assign(merged, images);
      contextual = "ready";
      callbacks.onImages?.(images, "contextual");
      callbacks.onStage?.("contextual", "ready");
    } catch (err) {
      contextual = "failed";
      callbacks.onStage?.("contextual", "failed", err instanceof Error ? err.message : String(err));
    }
    callbacks.onStage?.("deferred", "pending");
    try {
      if (DEFERRED_WORLD_KEYS.length > 0) {
        const images = await timed("deferred", loaders.loadWorld(DEFERRED_WORLD_KEYS));
        Object.assign(merged, images);
        callbacks.onImages?.(images, "deferred");
      }
      deferred = "ready";
      callbacks.onStage?.("deferred", "ready");
    } catch (err) {
      deferred = "failed";
      callbacks.onStage?.("deferred", "failed", err instanceof Error ? err.message : String(err));
    }
    return { contextual, deferred, images: merged };
  };
  if (opts.deferStart === false) return run();
  return new Promise<LazyScheduleResult>((resolve, reject) => {
    setTimeout(() => {
      run().then(resolve, reject);
    }, 0);
  });
}

/* ----------------------------- fallback UI ------------------------------- */

export interface BootFallbackElements {
  overlay: HTMLElement;
  message: HTMLElement;
  retry: HTMLButtonElement;
}

export function resolveBootFallbackElements(doc: Document = document): BootFallbackElements | null {
  const overlay = doc.getElementById("bootFallback");
  const message = doc.getElementById("bootFallbackMessage");
  const retry = doc.getElementById("bootFallbackRetry") as HTMLButtonElement | null;
  if (!overlay || !message || !retry) return null;
  return { overlay, message, retry };
}

/**
 * Clean full-screen fallback (only allowed for critical asset stall/failure).
 * Shows a readable paper/brass message and a keyboard-focused Retry control;
 * the rest of the office stays inert behind it until retry (reload).
 */
export function bootFallbackDetail(reason: string | OfficeLoadError): string {
  return reason instanceof OfficeLoadError
    ? reason.timedOut
      ? MAP_BOOT_FALLBACK.timedOut
      : MAP_BOOT_FALLBACK.failed
    : MAP_BOOT_FALLBACK.couldNotStart;
}

export function showBootFallback(
  reason: string | OfficeLoadError,
  opts: { doc?: Document; reload?: () => void } = {}
): void {
  const doc = opts.doc ?? (typeof document !== "undefined" ? document : undefined);
  if (!doc) return;
  const els = resolveBootFallbackElements(doc);
  if (!els) return;
  const detail = bootFallbackDetail(reason);
  els.message.textContent = detail;
  els.overlay.classList.remove("is-hidden");
  els.overlay.setAttribute("aria-hidden", "false");
  els.overlay.dataset.reason = reason instanceof Error ? (reason.stage ?? "unknown") : "unknown";
  const retry = opts.reload ?? (() => location.reload());
  els.retry.onclick = () => retry();
  // Focus the retry button so keyboard users can act immediately.
  if (typeof els.retry.focus === "function") els.retry.focus();
}

export interface OfficeBootPerf {
  critical: Partial<Record<CriticalStage | "total", number>>;
  firstFrameMs?: number;
  lazyMs?: Partial<Record<LazyStage, number>>;
}

/**
 * Merge a lazy world image batch into the boot bundle without mutating the
 * original boot keys' identity (callers pass copies into repaints).
 */
export function mergeWorldImages(
  base: WorldBakedImages,
  incoming: WorldBakedImages
): WorldBakedImages {
  return { ...base, ...incoming };
}
