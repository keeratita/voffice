// Web Worker compile runner for the Map Editor: owns debounce scheduling,
// stale-result sequence dropping, worker timeout/fallback latching, and
// decoding compiled navigation grids.

import { buildEditorCompileOutput } from "./compile";
import type {
  EditorCompileOutput,
  EditorCompileRequest,
  EditorCompileResponse,
} from "./compile-protocol";
import { EDITOR_ERRORS, EDITOR_LOGS } from "./editor-messages";
import { cloneSpec } from "./store";
import type { LayoutSpecV3 } from "../map/compiler/types";
import type { WorldBakedImages } from "../map/stack/worldAssets";

export const COMPILE_DEBOUNCE_MS = 120;
export const COMPILE_WORKER_TIMEOUT_MS = 20_000;

export class ComposeTimeoutError extends Error {}
export class WorkerUnavailableError extends Error {}

export interface WorkerLike {
  postMessage(request: EditorCompileRequest): void;
  terminate(): void;
  onMessage(handler: (response: EditorCompileResponse) => void): void;
  onError(handler: (message: string) => void): void;
}

export interface CompileRunnerHooks {
  getSpec(): LayoutSpecV3 | null;
  getImages(): WorldBakedImages | null;
  onSuccess(output: EditorCompileOutput, spec: LayoutSpecV3): void;
  onFailure(err: unknown, code: string, status: string): void;
  createWorker?: () => WorkerLike | null;
  syncCompile?: (spec: LayoutSpecV3, images: WorldBakedImages) => EditorCompileOutput;
  debounceMs?: number;
  timeoutMs?: number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

export function decodeNavCells(base64: string): Uint8Array {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return new Uint8Array(0);
  }
}

function defaultCreateWorker(): WorkerLike | null {
  if (typeof Worker === "undefined" || typeof URL === "undefined") return null;
  const worker = new Worker(new URL("./editorCompile.worker", import.meta.url), {
    type: "module",
  });
  return {
    postMessage: (request) => worker.postMessage(request),
    terminate: () => worker.terminate(),
    onMessage: (handler) => {
      worker.onmessage = (event: MessageEvent<EditorCompileResponse>) => handler(event.data);
    },
    onError: (handler) => {
      worker.onerror = (event) => handler(event.message || EDITOR_ERRORS.workerLoadFailed);
    },
  };
}

export class EditorCompileRunner {
  private compileWorker: WorkerLike | null = null;
  private workerDisabled = false;
  private readonly pendingWorker = new Map<
    number,
    { resolve: (r: EditorCompileOutput) => void; reject: (err: Error) => void }
  >();
  private compileSeq = 0;
  private compileTimer: ReturnType<typeof setTimeout> | null = null;
  private compileBusy = false;
  private compileQueued = false;
  private disposed = false;

  private readonly debounceMs: number;
  private readonly timeoutMs: number;
  private readonly createWorker: () => WorkerLike | null;
  private readonly syncCompile: (
    spec: LayoutSpecV3,
    images: WorldBakedImages
  ) => EditorCompileOutput;
  private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void;

  constructor(private readonly hooks: CompileRunnerHooks) {
    this.debounceMs = hooks.debounceMs ?? COMPILE_DEBOUNCE_MS;
    this.timeoutMs = hooks.timeoutMs ?? COMPILE_WORKER_TIMEOUT_MS;
    this.createWorker = hooks.createWorker ?? defaultCreateWorker;
    this.syncCompile =
      hooks.syncCompile ?? ((spec, images) => buildEditorCompileOutput(spec, images, "paperShade"));
    this.setTimer = hooks.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = hooks.clearTimer ?? ((timer) => clearTimeout(timer));
  }

  schedule(): void {
    if (this.disposed) return;
    if (this.compileTimer) this.clearTimer(this.compileTimer);
    this.compileTimer = this.setTimer(() => {
      this.compileTimer = null;
      void this.compileNow();
    }, this.debounceMs);
  }

  async compileNow(): Promise<void> {
    if (this.disposed) return;
    if (this.compileBusy) {
      this.compileQueued = true;
      return;
    }
    this.compileBusy = true;
    try {
      await this.runCompileOnce();
    } finally {
      this.compileBusy = false;
    }
    if (this.compileQueued && !this.disposed) {
      this.compileQueued = false;
      this.schedule();
    }
  }

  /** Reset transient compile/worker state before retrying a load. */
  reset(): void {
    if (this.compileTimer) this.clearTimer(this.compileTimer);
    this.compileTimer = null;
    this.compileBusy = false;
    this.compileQueued = false;
    this.disposeWorker(new Error(EDITOR_ERRORS.workerDisposed));
    this.workerDisabled = false;
  }

  dispose(): void {
    this.disposed = true;
    if (this.compileTimer) this.clearTimer(this.compileTimer);
    this.compileTimer = null;
    this.disposeWorker(new Error(EDITOR_ERRORS.workerDisposed));
  }

  private ensureWorker(): WorkerLike | null {
    if (this.disposed || this.workerDisabled) return null;
    if (this.compileWorker) return this.compileWorker;
    try {
      const worker = this.createWorker();
      if (!worker) {
        this.workerDisabled = true;
        return null;
      }
      worker.onMessage((response) => {
        const pending = this.pendingWorker.get(response.id);
        if (!pending) return;
        this.pendingWorker.delete(response.id);
        if (response.ok && response.output) pending.resolve(response.output);
        else pending.reject(new Error(response.error ?? EDITOR_ERRORS.workerCompileFailed));
      });
      worker.onError((message) => {
        this.disableWorker(new WorkerUnavailableError(message));
      });
      this.compileWorker = worker;
      return worker;
    } catch {
      this.workerDisabled = true;
      return null;
    }
  }

  private disposeWorker(err: Error): void {
    if (this.compileWorker) {
      try {
        this.compileWorker.terminate();
      } catch {
        // Worker may already be stopped.
      }
    }
    this.compileWorker = null;
    const pending = [...this.pendingWorker.values()];
    this.pendingWorker.clear();
    for (const waiter of pending) waiter.reject(err);
  }

  private disableWorker(err: Error): void {
    this.workerDisabled = true;
    this.disposeWorker(err);
  }

  private compileInWorker(
    worker: WorkerLike,
    id: number,
    spec: LayoutSpecV3,
    images: WorldBakedImages
  ): Promise<EditorCompileOutput> {
    return new Promise<EditorCompileOutput>((resolve, reject) => {
      const timer = this.setTimer(() => {
        const pending = this.pendingWorker.get(id);
        if (!pending) return;
        this.pendingWorker.delete(id);
        pending.reject(new ComposeTimeoutError(EDITOR_ERRORS.composeTimedOut));
      }, this.timeoutMs);
      const pending = {
        resolve: (output: EditorCompileOutput) => {
          this.clearTimer(timer);
          resolve(output);
        },
        reject: (err: Error) => {
          this.clearTimer(timer);
          reject(err);
        },
      };
      this.pendingWorker.set(id, pending);
      try {
        const request: EditorCompileRequest = {
          id,
          spec: cloneSpec(spec),
          images,
          background: "paperShade",
        };
        worker.postMessage(request);
      } catch (err) {
        this.pendingWorker.delete(id);
        pending.reject(
          err instanceof Error
            ? new WorkerUnavailableError(err.message)
            : new WorkerUnavailableError(String(err))
        );
      }
    });
  }

  private async runCompileOnce(): Promise<void> {
    if (this.disposed) return;
    const spec = this.hooks.getSpec();
    const images = this.hooks.getImages();
    if (!spec || !images) return;
    const specSnapshot = cloneSpec(spec);
    const seq = ++this.compileSeq;
    let output: EditorCompileOutput;
    const worker = this.ensureWorker();
    try {
      output =
        worker && !this.disposed
          ? await this.compileInWorker(worker, seq, specSnapshot, images)
          : this.syncCompile(specSnapshot, images);
    } catch (err) {
      if (this.disposed || seq !== this.compileSeq) return;
      if (worker) {
        if (err instanceof ComposeTimeoutError) {
          this.disposeWorker(new Error(EDITOR_ERRORS.workerTimedOut));
          console.warn(EDITOR_LOGS.composeWorkerTimedOut, err);
          this.hooks.onFailure(err, "compose_timeout", EDITOR_ERRORS.layoutComposeTimedOut);
          return;
        }
        if (err instanceof WorkerUnavailableError) {
          // Latch main-thread fallback when the worker script or postMessage fails.
          console.warn(EDITOR_LOGS.composeWorkerUnavailable, err);
          this.disableWorker(err);
          try {
            output = this.syncCompile(specSnapshot, images);
          } catch (fallbackErr) {
            if (!this.disposed) {
              this.hooks.onFailure(fallbackErr, "spec_invalid", EDITOR_ERRORS.layoutCompileFailed);
            }
            return;
          }
        } else {
          const failure = err instanceof Error ? err : new Error(String(err));
          this.disposeWorker(failure);
          console.warn(EDITOR_LOGS.composeWorkerFailed, failure);
          this.hooks.onFailure(failure, "spec_invalid", EDITOR_ERRORS.layoutCompileFailed);
          return;
        }
      } else {
        this.hooks.onFailure(err, "spec_invalid", EDITOR_ERRORS.layoutCompileFailed);
        return;
      }
    }
    if (this.disposed || seq !== this.compileSeq) return;
    this.hooks.onSuccess(output, specSnapshot);
  }
}
