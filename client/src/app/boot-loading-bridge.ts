import { computed, InjectionToken, signal } from "@angular/core";
import { CRITICAL_STAGES, type CriticalStage } from "../art/officeAssets";

/**
 * First-load gate (first-load page): required-asset progress, then the
 * cookie-backed sign-in check, and finally either the office or the lobby.
 *
 * The overlay stays visible from Angular bootstrap until the session check
 * settles; `Boot` feeds required-asset stages and `App` owns the session
 * phase and final stop/hand-off. Keeping the signals here lets the Angular
 * component and imperative boot agree on one deterministic state machine.
 */
export type BootLoadingPhase = "assets" | "session" | "done";

export interface BootLoadStageDefinition {
  key: CriticalStage;
  label: string;
}

/** Presentation labels must stay exhaustive with the loader's critical stages. */
const STAGE_LABELS: Record<CriticalStage, string> = {
  map: "Floor plan",
  fixtures: "Rooms & fixtures",
  "world-boot": "World tiles",
  "character-atlas": "Characters",
};

/** Required-asset stages in the order the loader resolves them. */
export const BOOT_LOAD_STAGES: readonly BootLoadStageDefinition[] = CRITICAL_STAGES.map((key) => ({
  key,
  label: STAGE_LABELS[key],
}));

export interface BootLoadStageView extends BootLoadStageDefinition {
  state: "pending" | "ready";
}

export class BootLoadingBridge {
  readonly visible = signal(true);
  readonly phase = signal<BootLoadingPhase>("assets");
  /** Completed required-asset stages (subset of BOOT_LOAD_STAGES). */
  readonly completed = signal<CriticalStage[]>([]);

  readonly stages = computed<BootLoadStageView[]>(() => {
    const done = new Set(this.completed());
    return BOOT_LOAD_STAGES.map((stage) => ({
      ...stage,
      state: done.has(stage.key) ? "ready" : "pending",
    }));
  });

  readonly totalStages = BOOT_LOAD_STAGES.length;

  readonly completedCount = computed(() => this.stages().filter((s) => s.state === "ready").length);

  /** Compositor-only scaleX transform for the meter fill. */
  readonly meterTransform = computed(() => {
    const fraction = this.phase() === "assets" ? this.completedCount() / this.totalStages : 1;
    return `scaleX(${fraction})`;
  });

  readonly statusText = computed(() => {
    switch (this.phase()) {
      case "assets": {
        const count = this.completedCount();
        return count === 0
          ? "Loading the office…"
          : `Loading the office… ${count} of ${this.totalStages} ready`;
      }
      case "session":
        return "Checking your sign-in…";
      case "done":
        return "";
    }
  });

  readonly progressValueText = computed(() => {
    switch (this.phase()) {
      case "assets":
        return `${this.completedCount()} of ${this.totalStages} required assets loaded`;
      case "session":
        return "Required assets loaded — checking your sign-in";
      case "done":
        return "Ready";
    }
  });

  /** Begin (or restart, e.g. reload) the required-asset phase. */
  startAssets(): void {
    this.visible.set(true);
    this.phase.set("assets");
    this.completed.set([]);
  }

  /** Mark one required asset stage ready (idempotent). */
  stageReady(stage: CriticalStage): void {
    const current = this.completed();
    if (current.includes(stage)) return;
    this.completed.set([...current, stage]);
  }

  /** Boot finished; the cookie-backed `/me` sign-in check is in flight. */
  beginSession(): void {
    if (!this.visible()) return;
    this.phase.set("session");
  }

  /** Hand off to the office or the login dialog (or the failure fallback). */
  stop(): void {
    this.phase.set("done");
    this.visible.set(false);
  }
}

export const bootLoadingBridge = new BootLoadingBridge();

export const BOOT_LOADING_BRIDGE = new InjectionToken<BootLoadingBridge>(
  "VOFFICE_BOOT_LOADING_BRIDGE",
  {
    providedIn: "root",
    factory: () => bootLoadingBridge,
  }
);
