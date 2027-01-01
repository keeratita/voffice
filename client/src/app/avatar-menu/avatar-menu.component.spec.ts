import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AVATAR_MENU_BRIDGE, AvatarMenuBridge, type AvatarMenuTarget } from "../avatar-menu-bridge";
import { AvatarMenuComponent } from "./avatar-menu.component";

const ZERO = "".length;
const ONE = "x".length;
const TWO = "xx".length;
const LOWER_CLAMP = 10;

function target(overrides: Partial<AvatarMenuTarget> = {}): AvatarMenuTarget {
  return {
    id: "p1",
    name: "Maya",
    hue: "hsl(30,55%,45%)",
    anchor: { x: 320, y: 240 },
    ...overrides,
  };
}

describe("AvatarMenuComponent (Angular signal avatar action menu)", () => {
  let fixture: ComponentFixture<AvatarMenuComponent>;
  let bridge: AvatarMenuBridge;
  let pokes: number;
  let whispers: number;
  let closes: number;
  let volumes: number[];
  let mutes: boolean[];
  let endShares: number;

  beforeEach(async () => {
    bridge = new AvatarMenuBridge();
    pokes = ZERO;
    whispers = ZERO;
    closes = ZERO;
    volumes = [];
    mutes = [];
    endShares = ZERO;
    bridge.register({
      poke: () => {
        pokes++;
        bridge.close();
      },
      whisper: () => {
        whispers++;
        bridge.close();
      },
      close: () => {
        closes++;
        bridge.close();
      },
      volume: (volume) => {
        volumes.push(volume);
        bridge.setPeerPlayback(volume, bridge.peerMuted());
      },
      mute: (muted) => {
        mutes.push(muted);
        bridge.setPeerPlayback(bridge.peerVolume(), muted);
      },
      endShare: () => {
        endShares++;
        bridge.close();
      },
    });
    await TestBed.configureTestingModule({
      imports: [AvatarMenuComponent],
      providers: [{ provide: AVATAR_MENU_BRIDGE, useValue: bridge }],
    }).compileComponents();
    fixture = TestBed.createComponent(AvatarMenuComponent);
    await fixture.whenStable();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function root(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  async function settle(): Promise<void> {
    await fixture.whenStable();
    await Promise.resolve();
    await fixture.whenStable();
  }

  async function openMenu(t: AvatarMenuTarget = target()): Promise<void> {
    bridge.show(t);
    await settle();
  }

  it("renders the preserved menu contract hidden until opened", async () => {
    const menu = root().querySelector("#avMenu") as HTMLElement;
    expect(menu.classList.contains("is-hidden")).toBe(true);
    expect(menu.getAttribute("tabindex")).toBe("-1");
    expect(menu.getAttribute("role")).toBe("dialog");
    expect(menu.getAttribute("aria-label")).toBe("Avatar actions");
    expect(root().querySelector("#avMenuDot")).toBeTruthy();
    expect(root().querySelector("#avMenuName")).toBeTruthy();
    expect(root().querySelector("#pokeBtn")?.textContent?.trim()).toBe("Poke");
    expect(root().querySelector("#whisperBtn")?.textContent?.trim()).toBe("Whisper");
    expect(root().querySelector("#avPeerVolume")).toBeTruthy();
    expect(root().querySelector("#avPeerMute")?.textContent?.trim()).toBe("Mute");

    await openMenu(target({ name: "Maya", hue: "hsl(30,55%,45%)" }));
    expect(menu.classList.contains("is-hidden")).toBe(false);
    expect(root().querySelector("#avMenuName")?.textContent).toBe("Maya");
    const dot = root().querySelector("#avMenuDot") as HTMLElement;
    const probe = document.createElement("div");
    probe.style.background = "hsl(30,55%,45%)";
    expect(dot.style.background).toBe(probe.style.background);
  });

  it("positions beside the anchor, clamps into the viewport and focuses Poke", async () => {
    await openMenu(target({ anchor: { x: 320, y: 240 } }));
    const menu = root().querySelector("#avMenu") as HTMLElement;
    expect(menu.style.left.endsWith("px")).toBe(true);
    expect(menu.style.top.endsWith("px")).toBe(true);
    const left = Number.parseFloat(menu.style.left);
    const top = Number.parseFloat(menu.style.top);
    expect(left).toBeGreaterThanOrEqual(LOWER_CLAMP);
    expect(top).toBeGreaterThanOrEqual(LOWER_CLAMP);
    expect(left).toBeLessThanOrEqual(window.innerWidth - LOWER_CLAMP);
    expect(top).toBeLessThanOrEqual(window.innerHeight - LOWER_CLAMP);
    expect(document.activeElement).toBe(root().querySelector("#pokeBtn"));

    bridge.close();
    await settle();
    await openMenu(target({ anchor: { x: 999_999, y: 999_999 } }));
    const clampedLeft = Number.parseFloat(menu.style.left);
    const clampedTop = Number.parseFloat(menu.style.top);
    expect(clampedLeft).toBeLessThanOrEqual(window.innerWidth - LOWER_CLAMP);
    expect(clampedTop).toBeLessThanOrEqual(window.innerHeight - LOWER_CLAMP);
  });

  it("routes Poke and Whisper through the bridge and closes via the handler", async () => {
    await openMenu();
    const poke = root().querySelector("#pokeBtn") as HTMLButtonElement;
    poke.click();
    await settle();
    expect(pokes).toBe(ONE);
    expect(whispers).toBe(ZERO);
    expect(bridge.open()).toBe(false);
    expect(root().querySelector("#avMenu")?.classList.contains("is-hidden")).toBe(true);

    await openMenu(target({ name: "Sam" }));
    expect(root().querySelector("#avMenuName")?.textContent).toBe("Sam");
    (root().querySelector("#whisperBtn") as HTMLButtonElement).click();
    await settle();
    expect(whispers).toBe(ONE);
    expect(pokes).toBe(ONE);
    expect(bridge.open()).toBe(false);
  });

  it("shows staff End screen share only for a sharing target and confirms before acting", async () => {
    await openMenu(target({ sharing: true, canEndShare: true }));
    const end = root().querySelector("#endShareBtn") as HTMLButtonElement;
    expect(end).toBeTruthy();
    expect(root().querySelector("#confirmEndShareBtn")).toBeNull();
    end.click();
    await settle();
    const confirm = root().querySelector("#confirmEndShareBtn") as HTMLButtonElement;
    expect(confirm).toBeTruthy();
    expect(root().querySelector("#endShareBtn")).toBeNull();
    expect(document.activeElement).toBe(confirm);
    confirm.click();
    await settle();
    expect(endShares).toBe(ONE);
    expect(bridge.open()).toBe(false);

    await openMenu(target({ sharing: true, canEndShare: true }));
    (root().querySelector("#endShareBtn") as HTMLButtonElement).click();
    await settle();
    (root().querySelector("#cancelEndShareBtn") as HTMLButtonElement).click();
    await settle();
    expect(endShares).toBe(ONE);
    expect(root().querySelector("#endShareBtn")).toBeTruthy();
    expect(bridge.open()).toBe(true);

    await openMenu(target({ sharing: true, canEndShare: false }));
    expect(root().querySelector("#endShareBtn")).toBeNull();
    await openMenu(target({ sharing: false, canEndShare: true }));
    expect(root().querySelector("#endShareBtn")).toBeNull();
  });

  it("dismisses on outside pointerdown and Escape, but ignores inside pointerdown", async () => {
    await openMenu();
    const menu = root().querySelector("#avMenu") as HTMLElement;
    menu.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await settle();
    expect(closes).toBe(ZERO);
    expect(bridge.open()).toBe(true);

    root()
      .querySelector("#avMenuName")
      ?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await settle();
    expect(closes).toBe(ZERO);

    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await settle();
    expect(closes).toBe(ONE);
    expect(bridge.open()).toBe(false);

    await openMenu();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    expect(closes).toBe(TWO);
    expect(bridge.open()).toBe(false);

    // Escape while closed does not call the handler.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    expect(closes).toBe(TWO);
  });

  it("exposes per-peer volume and mute controls that route through the bridge", async () => {
    await openMenu(target({ name: "Maya" }));
    bridge.setPeerPlayback(0.4, false);
    await settle();
    const volume = root().querySelector("#avPeerVolume") as HTMLInputElement;
    const value = root().querySelector("#avPeerVolumeValue") as HTMLElement;
    const mute = root().querySelector("#avPeerMute") as HTMLButtonElement;
    expect(value.textContent?.trim()).toBe("40%");
    expect(volume.value).toBe("40");
    expect(volume.getAttribute("aria-label")).toBe("Volume for Maya");
    expect(mute.textContent?.trim()).toBe("Mute");
    expect(mute.getAttribute("aria-pressed")).toBe("false");

    volume.value = "65";
    volume.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    expect(volumes).toEqual([0.65]);
    expect(bridge.peerVolume()).toBe(0.65);
    expect(value.textContent?.trim()).toBe("65%");

    mute.click();
    await settle();
    expect(mutes).toEqual([true]);
    expect(bridge.peerMuted()).toBe(true);
    expect(mute.textContent?.trim()).toBe("Unmute");
    expect(mute.getAttribute("aria-pressed")).toBe("true");
    expect(mute.classList.contains("av-mute")).toBe(true);

    mute.click();
    await settle();
    expect(mutes).toEqual([true, false]);
    expect(bridge.peerMuted()).toBe(false);
    expect(mute.textContent?.trim()).toBe("Mute");
  });

  it("removes its global dismissal listeners when destroyed", async () => {
    await openMenu();
    fixture.destroy();
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(closes).toBe(ZERO);
  });
});
