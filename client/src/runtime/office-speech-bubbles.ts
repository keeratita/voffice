// floating paper speech bubbles above map avatars for incoming
// `Nearby` / `Region` notes while the chat ledger is collapsed. Pure DOM overlay
// outside OfficeScene so office-scene.ts stays inside the 2,200-line ceiling.

export interface SpeechBubbleEntry {
  id: string;
  text: string;
  who: string;
  hue: string;
  expiresAt: number;
  el: HTMLDivElement;
}

const MAX_BUBBLE_CHARS = 90;
const BUBBLE_TTL_MS = 4_000;
const VIEWPORT_PAD = 8;

function truncateBubbleText(raw: string): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  if (chars.length <= MAX_BUBBLE_CHARS) return clean;
  return `${chars.slice(0, MAX_BUBBLE_CHARS - 1).join("")}…`;
}

export class OfficeSpeechBubbles {
  private layer: HTMLDivElement | null = null;
  private readonly entries = new Map<string, SpeechBubbleEntry>();
  private sweepTimer: ReturnType<typeof setTimeout> | null = null;

  private ensureLayer(): HTMLDivElement | null {
    if (typeof document === "undefined") return null;
    if (this.layer && this.layer.isConnected) return this.layer;
    const host = document.getElementById("office") ?? document.body;
    const layer = document.createElement("div");
    layer.id = "mapSpeechBubbles";
    layer.className = "map-speech-bubbles";
    layer.setAttribute("aria-hidden", "true");
    layer.style.cssText =
      "position:fixed;inset:0;pointer-events:none;overflow:hidden;z-index:3;";
    host.appendChild(layer);
    this.layer = layer;
    return layer;
  }

  private reducedMotion(): boolean {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  show(
    participantId: string,
    who: string,
    rawText: string,
    hue: string,
    anchor: { x: number; y: number } | null
  ): void {
    const text = truncateBubbleText(rawText);
    if (!participantId || !text) return;
    const layer = this.ensureLayer();
    if (!layer) return;

    const existing = this.entries.get(participantId);
    const el = existing?.el ?? document.createElement("div");
    if (!existing) {
      el.className = "map-speech-bubble";
      el.style.cssText =
        "position:absolute;max-width:220px;padding:4px 8px;border:1px solid var(--ink,#1b2735);" +
        "border-radius:6px;background:var(--paper,#f4eddf);color:var(--ink,#1b2735);" +
        "box-shadow:2px 2px 0 rgba(27,39,53,.28);font-size:11px;line-height:1.25;" +
        "white-space:normal;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;" +
        "-webkit-box-orient:vertical;transform:translate(-50%,-100%);" +
        (this.reducedMotion() ? "" : "transition:opacity 140ms ease;");
      layer.appendChild(el);
    }
    el.style.borderLeft = `3px solid ${hue || "var(--brass,#c7923e)"}`;
    el.textContent = text;
    el.dataset.participant = participantId;
    el.dataset.who = who;
    this.position(el, anchor);

    this.entries.set(participantId, {
      id: participantId,
      text,
      who,
      hue,
      expiresAt: Date.now() + BUBBLE_TTL_MS,
      el,
    });
    this.scheduleSweep();
  }

  private position(el: HTMLDivElement, anchor: { x: number; y: number } | null): void {
    if (!anchor || typeof window === "undefined") {
      el.style.display = "none";
      return;
    }
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const halfW = 110;
    const x = Math.max(halfW + VIEWPORT_PAD, Math.min(vw - halfW - VIEWPORT_PAD, anchor.x));
    const y = Math.max(64, Math.min(vh - 96, anchor.y - 34));
    el.style.display = "";
    el.style.left = `${Math.round(x)}px`;
    el.style.top = `${Math.round(y)}px`;
  }

  update(
    getAnchor: (participantId: string) => { x: number; y: number } | null,
    overview: boolean
  ): void {
    if (this.entries.size === 0) return;
    if (this.layer) this.layer.style.display = overview ? "none" : "";
    if (overview) return;
    const now = Date.now();
    for (const [id, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        entry.el.remove();
        this.entries.delete(id);
        continue;
      }
      this.position(entry.el, getAnchor(id));
    }
  }

  private scheduleSweep(): void {
    if (this.sweepTimer !== null) return;
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null;
      const now = Date.now();
      for (const [id, entry] of this.entries) {
        if (entry.expiresAt <= now) {
          entry.el.remove();
          this.entries.delete(id);
        }
      }
      if (this.entries.size > 0) this.scheduleSweep();
    }, 500);
  }

  clear(): void {
    if (this.sweepTimer !== null) {
      clearTimeout(this.sweepTimer);
      this.sweepTimer = null;
    }
    for (const entry of this.entries.values()) entry.el.remove();
    this.entries.clear();
  }
}
