// Bootstrap critical-first asset load → Canvas2D OfficeScene, session
// state, HUD and media layer; lazy world/HUD assets queue behind the playable
// frame. Boot returns an explicit BootResult; App routes failure outcomes to
// the clean full-screen fallback and owns the first-load gate lifetime.
// Every dependency lives as an instance field on Boot — no module mutable
// state beyond the StackStyle default context configured after load.

import { dispatchFrame } from "./app";
import type { OfficeBootPerf } from "./art/officeAssets";
import {
  BOOT_WORLD_KEYS,
  bootFallbackDetail,
  browserCriticalLoaders,
  CRITICAL_LOAD_TIMEOUT_MS,
  DEFERRED_WORLD_KEYS,
  LAZY_WORLD_KEYS,
  loadCriticalOfficeAssets,
  memoizedCriticalLoaders,
  mergeWorldImages,
  OfficeLoadError,
  startOfficeLazyAssets,
} from "./art/officeAssets";
import { Connection } from "./connection";
import { BOOT_STATUS } from "./connectionMessages";
import { installInteractionGuards } from "./dom";
import { OfficeUiController } from "./runtime/office-ui-controller";
import { bootFallbackBridge } from "./app/boot-fallback-bridge";
import { bootLoadingBridge } from "./app/boot-loading-bridge";
import type { BootResult } from "./app/boot-token";
import { lobbyBridge } from "./app/lobby-bridge";
import { presenterBridge } from "./app/presenter-bridge";
import { selfCardBridge } from "./app/self-card-bridge";
import { statusBridge } from "./app/status-bridge";
import type { LayoutFixtures, WorldBakedImages } from "./map/stack";
import type { MapDoc } from "./map/types";
import { configureStackStyleContext } from "./map/stack";
import { MapRepository } from "./map/repository";
import { Media } from "./media";
import { browserVideoSurfaceHost, VideoPresenter } from "./media/videoPresenter";
import { installPushToTalk } from "./ptt";
import { dismissOnboardingHint } from "./dom";
import type { OfficeScene } from "./runtime/office-scene";
import { ClientState } from "./state";

class Boot {
  private state!: ClientState;
  private conn!: Connection;
  private media!: Media;
  private scene!: OfficeScene;
  private hud!: OfficeUiController;
  private fixtures!: LayoutFixtures;
  private worldImages: WorldBakedImages = {};
  private perf: OfficeBootPerf = { critical: {} };
  private statusHideTimer: ReturnType<typeof setTimeout> | null = null;
  private loadedMapId = "default";
  private loadedMapRev = 1;
  private readonly mapRepository = new MapRepository("/maps/office.json");
  private mapUpdateChain: Promise<void> = Promise.resolve();

  private setWorldStatus(status: "pending" | "ready" | "partial"): void {
    const world = document.getElementById("world");
    if (world) {
      world.dataset.world = status;
      world.setAttribute("aria-busy", String(status === "pending"));
    }
    if (this.statusHideTimer) {
      clearTimeout(this.statusHideTimer);
      this.statusHideTimer = null;
    }
    if (status === "pending") {
      statusBridge.setWorldStatus(BOOT_STATUS.worldPending, true);
      return;
    }
    statusBridge.setWorldStatus(
      status === "ready" ? BOOT_STATUS.worldReady : BOOT_STATUS.worldPartial,
      true
    );
    if (status === "ready") {
      this.statusHideTimer = setTimeout(() => {
        statusBridge.setWorldStatusVisible(false);
        this.statusHideTimer = null;
      }, 1600);
    }
  }

  /** Fetch a published immutable map revision and swap it in place. */
  private queueMapUpdate(info: {
    mapId: string;
    mapRev: number;
    mapRef: string;
    fixturesRef: string;
  }): void {
    this.mapUpdateChain = this.mapUpdateChain
      .then(async () => {
        if (info.mapId === this.loadedMapId && info.mapRev === this.loadedMapRev) return;
        const pkg = await this.mapRepository.loadPackage(info);
        const { doc, fixtures } = pkg;
        this.scene.applyMapPackage(doc, fixtures);
        this.fixtures = fixtures;
        this.loadedMapId = info.mapId;
        this.loadedMapRev = info.mapRev;
        this.state.mapId = info.mapId;
        this.state.mapRev = info.mapRev;
        this.state.mapRef = info.mapRef;
        configureStackStyleContext({
          fixtures,
          images: this.worldImages,
          allowPending: LAZY_WORLD_KEYS.some((key) => !this.worldImages[key]),
        });
        this.hud.applyMapPackage(doc.rooms, doc.regions ?? []);
        const debug = (window as unknown as Record<string, unknown>)["__voffice"] as
          { fixtures?: LayoutFixtures; doc?: MapDoc } | undefined;
        if (debug) {
          debug.fixtures = fixtures;
          debug.doc = doc;
        }
      })
      .catch((err) => {
        console.error(err);
        this.hud.toast(BOOT_STATUS.mapUpdateFailed, "#C9973E");
      });
    void this.mapUpdateChain;
  }

  async run(): Promise<BootResult> {
    // First-load page: required-asset progress runs while the loading overlay
    // is visible; App owns the gate stop and drives the sign-in check →
    // office / login hand-off (or the fallback on failure).
    bootLoadingBridge.startAssets();
    const bootT0 = performance.now();
    // Critical set: shared layout geometry/fixtures, boot world tiles, base
    // Character pack. Any stage failure/stall → clean full-screen fallback.
    const loaders = memoizedCriticalLoaders(browserCriticalLoaders());
    let bundle;
    try {
      bundle = await loadCriticalOfficeAssets(loaders, {
        timeoutMs: CRITICAL_LOAD_TIMEOUT_MS,
        onProgress: (stage) => bootLoadingBridge.stageReady(stage),
      });
    } catch (err) {
      const error =
        err instanceof OfficeLoadError
          ? err
          : new OfficeLoadError("unknown", err instanceof Error ? err.message : String(err));
      this.perf.critical = { total: Math.round(performance.now() - bootT0) };
      console.error("[boot] critical asset load failed", {
        stage: error.stage ?? "unknown",
        timedOut: error.timedOut,
        error: err instanceof Error ? err.name : typeof err,
      });
      return {
        ok: false,
        detail: bootFallbackDetail(error),
        stage: error.stage ?? "unknown",
      };
    }
    this.perf.critical = bundle.timingsMs;
    this.fixtures = bundle.fixtures;
    this.worldImages = { ...bundle.worldImages };

    // Default paintMap / StackStyle context (boot may render pending floor
    // placeholders; refreshed as lazy world tiles arrive).
    configureStackStyleContext({
      fixtures: bundle.fixtures,
      images: this.worldImages,
      allowPending: LAZY_WORLD_KEYS.some((key) => !this.worldImages[key]),
    });

    this.state = new ClientState();
    this.loadedMapId = bundle.doc.mapId ?? "default";
    this.loadedMapRev = bundle.doc.mapRev ?? 1;
    this.state.mapId = this.loadedMapId;
    this.state.mapRev = this.loadedMapRev;
    this.state.mapRef = "/maps/office.json";
    this.mapRepository.apply(bundle.doc, bundle.fixtures, {
      mapId: this.loadedMapId,
      mapRev: this.loadedMapRev,
    });
    // Join at the derived map spawn (layout v4 west lounge spawn).
    this.state.spawnX = bundle.fixtures.spawn.x;
    this.state.spawnY = bundle.fixtures.spawn.y;
    this.state.meX = bundle.fixtures.spawn.x;
    this.state.meY = bundle.fixtures.spawn.y;

    // OfficeScene is lazy-loaded after the critical asset gate
    // so the initial HTML bundle stays under budget and the Map Editor ships
    // as its own lazy chunk.
    const { OfficeScene: OfficeSceneRuntime } = await import("./runtime/office-scene");

    this.scene = new OfficeSceneRuntime({
      state: this.state,
      onMove: (x, y, dir, run) => {
        dismissOnboardingHint();
        this.conn.sendMove(x, y, dir, run);
      },
      onWarp: (x, y, dir) => {
        dismissOnboardingHint();
        this.conn.sendWarp(x, y, dir);
      },
      onSeat: (seatId, x, y, dir, run) => this.conn.sendMove(x, y, dir, run, true, seatId ?? ""),
      onSettled: (x, y) => {
        // a settled movement (key release / click stop / sit) re-evaluates the
        // region sign — scope events are the server's; the client re-renders.
        // Forced through the move throttle: run=false must reach the server
        // even if the last move was <33ms ago.
        this.hud.regionSign();
        this.conn.sendMove(x, y, this.state.meFacing, false, true);
      },
      toast: (text, hue) => this.hud.toast(text, hue),
      onRunHomeStart: () => {
        // scope events fire only when the jog settles — server sees move
        // frames mid-jog but the client defers its single check
      },
      onRunHomeEnd: () => {
        this.hud.regionSign();
      },
      openAvMenu: (id) => this.hud.openAvMenu(id),
      onInteract: () => dismissOnboardingHint(),
      characterCue: (text) => this.hud.characterCue(text),
      regionSign: () => this.hud.regionSign(),
      hoverRegion: (regionId) => this.hud.hoverPlaque(regionId),
    });
    await this.scene.initWorld(JSON.stringify(bundle.doc), {
      fixtures: bundle.fixtures,
      worldImages: bundle.worldImages,
      characterPack: bundle.characterPack,
    });

    this.conn = new Connection(this.state, {
      onFrame: (f) => {
        dispatchFrame(
          {
            state: this.state,
            conn: this.conn,
            scene: this.scene,
            hud: this.hud,
            media: this.media,
            rooms: this.fixtures ? this.scene.currentRooms() : bundle.doc.rooms,
            onMapUpdate: (info) => this.queueMapUpdate(info),
          },
          f
        );
      },
      onClose: (kind) => {
        // A transient WS drop preserves desired mic/share intent for the
        // reconnect's `welcome` replay; normal/auth closes clear it.
        this.media.closeAll(kind === "error");
      },
      onStatus: (status) => {
        // Connection connects during OfficeUiController.enterOffice, after
        // hud exists; guard the early window for completeness.
        if (this.hud) this.hud.onConnectionStatus(status);
      },
    });

    const videoHost = browserVideoSurfaceHost();
    const presenter = new VideoPresenter({
      ...videoHost,
      localVisibility: (visible) => selfCardBridge.setSharePreviewLive(visible),
      presenterContainer: () => ({
        show: () => {
          presenterBridge.show();
          if (this.hud) this.hud.updatePresenterAudience();
        },
        hide: () => {
          presenterBridge.hide();
          presenterBridge.setPresenter(null);
          presenterBridge.setAudience(null, "");
        },
      }),
      presenterLabel: () => ({
        setText: (text: string) => presenterBridge.setLabel(text),
      }),
      presenterInfo: (info) => {
        presenterBridge.setPresenter(info);
        if (this.hud) this.hud.updatePresenterAudience();
      },
      presenterList: (list) => {
        presenterBridge.setPresenters(list);
        if (this.hud) this.hud.updatePresenterAudience();
      },
    });
    this.media = new Media(
      this.conn,
      {
        onError: (m) => this.hud.toast(m, "#C9973E"),
        onShareAudio: (available, muted) => {
          if (this.hud) this.hud.onShareAudio(available, muted);
        },
      },
      (on) => {
        this.state.micLive = on;
        this.conn.sendMediaState(on, this.state.shareLive);
        this.hud.syncSelfCard();
      },
      (on) => {
        this.state.shareLive = on;
        this.conn.sendMediaState(this.state.micLive, on);
        this.hud.syncSelfCard();
      },
      { presenter }
    );
    // Push-to-talk: Space transmits only while held, ignored while typing.
    installPushToTalk(this.media);

    this.hud = new OfficeUiController({
      state: this.state,
      conn: this.conn,
      scene: this.scene,
      media: this.media,
      rooms: bundle.doc.rooms,
      regions: bundle.doc.regions ?? [],
      characterPack: bundle.characterPack,
      characterCompositor: this.scene.getCharacterCompositor(),
      onSignOut: () => {
        this.media.closeAll();
      },
    });

    // Angular lobby owns auth and session restore; office UI controller takes
    // over once the profile lands.
    lobbyBridge.register((profile) => {
      this.hud.enterOffice(
        profile.name,
        profile.hue,
        profile.isAdmin,
        profile.username,
        !!profile.isGuest,
        {
          email: profile.email ?? null,
          emailVerified: !!profile.emailVerified,
          pendingEmail: profile.pendingEmail ?? null,
        }
      );
    });
    lobbyBridge.registerRestore((profile) => {
      this.hud.restoreSession(profile);
    });

    // Mount the Canvas2D stage.
    const worldEl = document.getElementById("world");
    if (!worldEl) {
      return {
        ok: false,
        detail: BOOT_STATUS.worldMountMissing,
        stage: "unknown",
      };
    }
    this.scene.mount(worldEl);

    // Skeleton state for genuinely pending lazy world tiles (first frame needs
    // no full-screen loader; controls stay usable throughout).
    this.setWorldStatus("pending");

    // debug handle for automated smoke tests (mapAudit = hard-edge pixel
    // audit over the native composed stack frame; pickAt = depth-sorted pick)
    const handle = {
      scene: this.scene,
      state: this.state,
      conn: this.conn,
      hud: this.hud,
      media: this.media,
      fixtures: bundle.fixtures,
      doc: bundle.doc,
      perf: this.perf,
      assets: {
        boot: [...BOOT_WORLD_KEYS],
        lazy: [...LAZY_WORLD_KEYS],
        deferred: [...DEFERRED_WORLD_KEYS],
      },
      mapAudit: () => this.scene.auditMap(),
      pickAt: (x: number, y: number) => this.scene.pickAtWorld(x, y),
      showBootFallback: (reason?: string) => {
        const forced = new OfficeLoadError("unknown", reason ?? "forced fallback");
        bootFallbackBridge.show(bootFallbackDetail(forced), "unknown", () => location.reload());
      },
    };
    (window as unknown as Record<string, unknown>).__voffice = handle;
    requestAnimationFrame(() => {
      this.perf.firstFrameMs = Math.round(performance.now() - bootT0);
    });

    // Session restore: App calls SessionService.restore and routes
    // a valid HttpOnly cookie profile through lobbyBridge.registerRestore above.

    // Lazy contextual/deferred world assets (non-blocking).
    const lazyT0 = performance.now();
    void startOfficeLazyAssets(
      {
        onImages: (images, stage) => {
          this.worldImages = mergeWorldImages(this.worldImages, images);
          this.scene.applyWorldImages(images);
          configureStackStyleContext({
            fixtures: this.fixtures,
            images: this.worldImages,
            allowPending: LAZY_WORLD_KEYS.some((key) => !this.worldImages[key]),
          });
          if (stage === "contextual") {
            this.perf.lazyMs = {
              ...(this.perf.lazyMs ?? {}),
              contextual: Math.round(performance.now() - lazyT0),
            };
          } else if (stage === "deferred") {
            this.perf.lazyMs = {
              ...(this.perf.lazyMs ?? {}),
              deferred: Math.round(performance.now() - lazyT0),
            };
          }
        },
        onStage: (stage, state, error) => {
          if (state === "ready" && stage === "contextual") {
            this.setWorldStatus("ready");
          } else if (state === "failed") {
            console.warn("[lazy-assets] stage failed", { stage, error: error ?? "unknown" });
            this.setWorldStatus("partial");
            this.hud.toast(BOOT_STATUS.worldPartial, "#C9973E");
          }
        },
      },
      { deferStart: true }
    ).catch((err) => {
      // Lazy failures must never crash the playable frame.
      console.warn("[lazy-assets] schedule rejected", {
        error: err instanceof Error ? err.name : typeof err,
      });
      this.setWorldStatus("partial");
      this.hud.toast(BOOT_STATUS.worldPartial, "#C9973E");
    });
    return { ok: true };
  }
}

async function runBoot(): Promise<BootResult> {
  installInteractionGuards(document);
  return new Boot().run();
}

/** Result-returning provider used by Angular App (single owner of loading/fallback UI). */
export async function bootVOfficeWithResult(): Promise<BootResult> {
  return runBoot();
}

/**
 * Legacy void-returning exporter: preserves direct-call signature and failure
 * UI side effects for existing callers; Angular uses bootVOfficeWithResult.
 */
export async function bootVOffice(): Promise<void> {
  const result = await runBoot();
  if (!result.ok) {
    bootLoadingBridge.stop();
    bootFallbackBridge.show(result.detail, result.stage, () => location.reload());
  }
}
