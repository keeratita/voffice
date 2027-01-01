import { InjectionToken, signal } from "@angular/core";

export interface MiniModeHandlers {
  /** Must run inside the originating user gesture for `requestWindow`. */
  requestOpen(): void;
  requestClose(): void;
}

export interface DocumentPictureInPictureApi {
  requestWindow(options?: {
    width?: number;
    height?: number;
    /** Ignore any prior remembered bounds and reopen at the requested placement. */
    preferInitialWindowPlacement?: boolean;
  }): Promise<Window>;
}

export interface WindowWithDocumentPip {
  documentPictureInPicture?: DocumentPictureInPictureApi;
}

/** Feature-detect Document Picture-in-Picture; never throws in Node/jsdom. */
export function supportsDocumentPictureInPicture(win: unknown = null): boolean {
  const candidate =
    win ?? (typeof window !== "undefined" ? (window as unknown as WindowWithDocumentPip) : null);
  if (!candidate || typeof candidate !== "object") return false;
  const api = (candidate as WindowWithDocumentPip).documentPictureInPicture;
  return !!api && typeof api.requestWindow === "function";
}

/**
 * Mini mode bridge: Angular chrome opens/closes the Document PiP window
 * through the service while reads stay on the existing VoiceBridge,
 * StatusBridge, SelfCardBridge, ChatBridge and AudioBridge signals. No wire
 * or server state exists for mini mode.
 */
export class MiniModeBridge {
  readonly supported = signal(false);
  readonly open = signal(false);
  readonly error = signal<string | null>(null);

  private handlers: Partial<MiniModeHandlers> = {};

  register(handlers: Partial<MiniModeHandlers>): void {
    this.handlers = handlers;
  }

  setSupported(supported: boolean): void {
    this.supported.set(supported);
  }

  setOpen(open: boolean): void {
    this.open.set(open);
  }

  setError(error: string | null): void {
    this.error.set(error);
  }

  requestOpen(): void {
    this.handlers.requestOpen?.();
  }

  requestClose(): void {
    this.handlers.requestClose?.();
  }

  resetSession(): void {
    this.setOpen(false);
    this.setError(null);
  }
}

export const miniModeBridge = new MiniModeBridge();

export const MINI_MODE_BRIDGE = new InjectionToken<MiniModeBridge>("VOFFICE_MINI_MODE_BRIDGE", {
  providedIn: "root",
  factory: () => miniModeBridge,
});
