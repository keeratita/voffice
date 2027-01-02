// regionSign (hud.ts) — the region sign + occupancy chip. The chip
// derives from presence and must track people entering/leaving my region
// even when my scope doesn't change (for example a cap-excluded walker).
// The fingerprint skips unchanged re-renders
// (presence frames arrive at 20Hz).

import { describe, expect, test, vi, beforeEach } from "vitest";
import {
  CUSTOMIZER_PREVIEW_DIRECTIONS,
  CUSTOMIZER_TABS,
  OfficeUiController,
  plaqueBaseLabel,
  styleOptionPreviewLook,
} from "../src/runtime/office-ui-controller";
import { accountBridge } from "../src/app/account-bridge";
import { audioBridge } from "../src/app/audio-bridge";
import { avatarMenuBridge } from "../src/app/avatar-menu-bridge";
import { cabinetBridge } from "../src/app/cabinet-bridge";
import { chatBridge } from "../src/app/chat-bridge";
import { selfCardBridge } from "../src/app/self-card-bridge";
import { overlayBridge } from "../src/app/overlay-bridge";
import { presenterBridge } from "../src/app/presenter-bridge";
import { statusBridge } from "../src/app/status-bridge";
import { toastBridge } from "../src/app/toast-bridge";
import { voiceBridge } from "../src/app/voice-bridge";
import { PALETTE } from "../src/colors";
import { ClientState, type ChatNote } from "../src/state";
import { CHARACTER_CATALOG, lookFromPreset, validateCharacterLook } from "../src/map/character/catalog";
import type { Region, Room } from "../src/map";

const POD: Room = {
  id: "pod1", kind: "pod", x: 100, y: 100, w: 128, h: 112, cap: 5, door: "s", doorW: 64,
};

const els = new Map<string, Record<string, unknown>>();

function stubEl(id: string): Record<string, unknown> {
  const children: unknown[] = [];
  const el: Record<string, unknown> = {
    id,
    className: "",
    textContent: "",
    value: "",
    hidden: false,
    disabled: false,
    tabIndex: 0,
    offsetWidth: 0,
    offsetParent: null,
    children,
    getContext: () => null,
    dataset: {},
    style: { setProperty: vi.fn() },
    classList: {
      add: vi.fn(), remove: vi.fn(), toggle: vi.fn(), contains: () => false,
    },
    setAttribute: vi.fn(),
    addEventListener: vi.fn(),
    appendChild: vi.fn((child: unknown) => {
      children.push(child);
      return child;
    }),
    focus: vi.fn(),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  els.set(id, el);
  return el;
}

/** Minimal `<template>` stub for dom.ts el: parse the single outer element
 * produced by the HUD (plaque markup) into inspectable fields. */
function templateStub(): Record<string, unknown> {
  let firstChild: Record<string, unknown> | null = null;
  return {
    get innerHTML() {
      return "";
    },
    set innerHTML(html: string) {
      const m = /^<([a-z0-9-]+)([^>]*)>([\s\S]*)<\/\1>$/i.exec(String(html).trim());
      if (!m) return;
      const child = stubEl("created");
      const attrs = m[2];
      const classMatch = /\bclass="([^"]*)"/.exec(attrs);
      if (classMatch) child.className = classMatch[1];
      const data: Record<string, string> = {};
      for (const [, key, val] of attrs.matchAll(/\bdata-([a-z0-9-]+)="([^"]*)"/gi)) {
        data[key] = val;
      }
      child.dataset = data;
      child.textContent = m[3];
      firstChild = child;
    },
    content: {
      get firstChild() {
        return firstChild;
      },
    },
  };
}

const origDoc = globalThis.document;

beforeEach(() => {
  els.clear();
  (globalThis as Record<string, unknown>).addEventListener = vi.fn();
  vi.stubGlobal("document", {
    ...origDoc,
    activeElement: null,
    getElementById: (id: string) => els.get(id) ?? stubEl(id),
    querySelectorAll: () => [],
    createElement: (tag?: string) => (tag === "template" ? templateStub() : stubEl("created")),
  });
});

function makeHud(rooms: Room[] = [POD], regions: Region[] = []) {
  const state = new ClientState();
  state.meId = "me1";
  state.meName = "Alex";
  state.meHue = "hsl(210,55%,45%)";
  state.meX = 150; // inside pod1/coffee (100..228, 100..212)
  state.meY = 150;
  state.addParticipant({
    id: "me1", name: "Alex", hue: state.meHue, style: "megaman-x", x: 150, y: 150, dir: "right",
    run: false, mic: false, share: false, scope: new Set(), scopeRegion: null, scopeVersion: 0,
  });
  const hud = new OfficeUiController({
    state,
    conn: { connect: () => {} } as unknown as ConstructorParameters<typeof OfficeUiController>[0]["conn"],
    scene: { setPeerMedia: () => {}, avatarScreenPos: () => ({ x: 260, y: 220 }) } as never,
    media: {} as never,
    rooms,
    regions,
    onSignOut: () => {},
  });
  return { state, hud };
}

describe("regionSign", () => {
  test("inside a region the status bridge shows the presence-derived occupancy", () => {
    const { state, hud } = makeHud();
    state.addParticipant({
      id: "p1", name: "Maya", hue: "h", style: "megaman-x", x: 150, y: 150, dir: "right",
      run: false, mic: false, share: false, scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    hud.regionSign();
    expect(statusBridge.regionName()).toBe("Pod 1");
    expect(statusBridge.occupancyCount()).toBe(2);
    expect(statusBridge.occupancyCap()).toBe(5);
    // Uncapped region (large room / coffee shop): cap 0 renders as N/∞ in the
    // Angular template via the symbol-font span fallback.
    const coffee = makeHud([{ ...POD, id: "coffee", kind: "coffee", cap: 0 }]);
    coffee.hud.regionSign();
    expect(statusBridge.regionName()).toBe("Coffee Shop");
    expect(statusBridge.occupancyCount()).toBe(1);
    expect(statusBridge.occupancyCap()).toBe(0);
  });

  test("a peer entering my region moves the count even without a scope change", () => {
    const { state, hud } = makeHud();
    hud.regionSign();
    expect(statusBridge.occupancyCount()).toBe(1);
    expect(statusBridge.occupancyCap()).toBe(5);
    // Maya walks in — no scope frame, just presence
    state.addParticipant({
      id: "p1", name: "Maya", hue: "h", style: "megaman-x", x: 150, y: 150, dir: "right",
      run: false, mic: false, share: false, scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    hud.regionSign();
    expect(statusBridge.occupancyCount()).toBe(2);
  });

  test("an unchanged occupancy skips bridge re-renders (fingerprint)", () => {
    const { state, hud } = makeHud();
    const setOcc = vi.spyOn(statusBridge, "setOccupancy");
    hud.regionSign();
    expect(setOcc).toHaveBeenCalledTimes(1);
    setOcc.mockClear();
    // same occupancy — the fingerprint must skip the re-render
    state.addParticipant({
      id: "p1", name: "Maya", hue: "h", style: "megaman-x", x: 500, y: 500, dir: "right",
      run: false, mic: false, share: false, scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    hud.regionSign();
    expect(setOcc).not.toHaveBeenCalled();
    expect(statusBridge.occupancyCount()).toBe(1);
    setOcc.mockRestore();
  });

  test("on the open floor the occupancy chip is hidden and claim is hidden", () => {
    const { state, hud } = makeHud();
    state.meX = 500; // outside pod1
    state.meY = 500;
    hud.regionSign();
    expect(statusBridge.regionName()).toBe("Open floor");
    expect(statusBridge.occupancyCap()).toBe(null);
    expect(statusBridge.claimHidden()).toBe(true);
  });

  test("claiming/releasing my pod refreshes the region sign immediately", () => {
    const { state, hud } = makeHud();
    hud.regionSign();
    expect(statusBridge.regionName()).toBe("Pod 1");
    hud.onClaims([{ regionId: "pod1", owner: { name: "Alex", hue: state.meHue } }]);
    expect(state.home).toBe("pod1");
    expect(statusBridge.regionName()).toBe("Pod 1 · yours");
    hud.onClaims([]);
    expect(state.home).toBeNull();
    expect(statusBridge.regionName()).toBe("Pod 1");
  });

  test("hides the claim chip in other pods when I already own a home pod", () => {
    const { state, hud } = makeHud();
    hud.regionSign();
    // Without a home pod, the unowned pod offers Claim pod.
    expect(statusBridge.claimHidden()).toBe(false);
    expect(statusBridge.claimLabel()).toBe("Claim pod");

    // Owning pod2 while standing inside pod1 (unowned or owned by someone
    // else) hides the claim chip instead of offering an impossible claim.
    hud.onClaims([{ regionId: "pod2", owner: { name: "Alex", hue: state.meHue } }], "pod2");
    expect(state.home).toBe("pod2");
    expect(statusBridge.claimHidden()).toBe(true);

    hud.onClaims(
      [
        { regionId: "pod1", owner: { name: "Maya", hue: "hsl(30,55%,45%)" } },
        { regionId: "pod2", owner: { name: "Alex", hue: state.meHue } },
      ],
      "pod2"
    );
    expect(statusBridge.claimHidden()).toBe(true);

    // A defensive programmatic click is refused with a clear release-first
    // message and never sends a doomed claim frame.
    const sendClaim = vi.fn();
    (hud as unknown as { conn: Record<string, unknown> }).conn = {
      connect: () => {},
      sendClaim,
    };
    const toast = vi.fn();
    hud.toast = toast;
    statusBridge.requestClaim();
    expect(sendClaim).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(
      "You already own a pod — release it before claiming another",
      PALETTE.brass
    );

    // Releasing clears the chip and restores the normal claim/owned status.
    hud.onClaims([{ regionId: "pod1", owner: { name: "Maya", hue: "hsl(30,55%,45%)" } }], null);
    expect(state.home).toBeNull();
    expect(statusBridge.claimHidden()).toBe(false);
    expect(statusBridge.claimLabel()).toBe("Owned by Maya");
    expect(statusBridge.claimLocked()).toBe(true);
  });
});


describe("hover plaques — authoritative Region metadata labels", () => {
  const rect = { x: 100, y: 100, w: 128, h: 112, door: "s", doorW: 64 };
  const rooms: Room[] = [
    { ...rect, id: "coffee", kind: "coffee", cap: 0 },
    { ...rect, id: "booth1", kind: "booth", cap: 2 },
    { ...rect, id: "meeting1", kind: "meeting", cap: 10 },
    { ...rect, id: "large1", kind: "large", cap: 0 },
    { ...rect, id: "pod1", kind: "pod", cap: 5 },
  ];
  const regionFor = (
    id: string,
    name: string,
    kind: string,
    cap: number,
    plaque: string
  ): Region => ({
    id,
    name,
    roomId: id,
    kind,
    cap,
    x: rect.x,
    y: rect.y,
    w: rect.w,
    h: rect.h,
    plaque,
  });
  const regions: Region[] = [
    regionFor("coffee", "Coffee Shop", "coffee", 0, "COFFEE SHOP"),
    regionFor("booth1", "Focus Booth 1", "booth", 2, "BOOTH 1"),
    regionFor("meeting1", "Meeting Room 1", "meeting", 10, "MEETING ROOM 1"),
    regionFor("large1", "Large Room 1", "large", 0, "LARGE ROOM 1"),
    regionFor("pod1", "Pod 1", "pod", 5, "POD 1"),
  ];

  test("coffee, booth, meeting, large and pod plaques use regions[roomId].plaque", () => {
    const { hud } = makeHud(rooms, regions);
    hud.renderPlaques();
    const plaques = overlayBridge.plaques();
    const byRegion = new Map(plaques.map((p) => [p.id, p]));
    expect(byRegion.size).toBe(5);
    expect(byRegion.get("coffee")?.base).toBe("COFFEE SHOP");
    expect(byRegion.get("coffee")?.label).toBe("COFFEE SHOP");
    expect(byRegion.get("booth1")?.label).toBe("BOOTH 1");
    expect(byRegion.get("meeting1")?.label).toBe("MEETING ROOM 1");
    expect(byRegion.get("large1")?.label).toBe("LARGE ROOM 1");
    expect(byRegion.get("pod1")?.base).toBe("POD 1");
    expect(byRegion.get("pod1")?.label.startsWith("POD 1")).toBe(true);
    // Pod styling rides room kind (not an id prefix / label convention).
    expect(byRegion.get("pod1")?.small).toBe(true);
    for (const id of ["coffee", "booth1", "meeting1", "large1"]) {
      expect(byRegion.get(id)?.small).toBe(false);
    }
  });

  test("claimed pod plaques replace the base label with owner + occupancy", () => {
    const { state, hud } = makeHud();
    state.claims.set("pod1", {
      regionId: "pod1",
      owner: { name: "Maya", hue: "hsl(30,55%,45%)" },
    });
    hud.renderPlaques();
    const pod = overlayBridge.plaques().find((p) => p.id === "pod1");
    expect(pod?.base).toBe("POD 1");
    expect(pod?.label).toBe("Maya's · 1/5");
  });

  test("falls back to uppercased regionName when region metadata is absent", () => {
    const { hud } = makeHud(rooms, []);
    hud.renderPlaques();
    const labels = overlayBridge.plaques().map((p) => p.label);
    expect(labels.slice(0, 4)).toEqual([
      "COFFEE SHOP",
      "FOCUS BOOTH 1",
      "MEETING ROOM 1",
      "LARGE ROOM 1",
    ]);
    expect(labels[4]?.startsWith("POD 1")).toBe(true);
    expect(plaqueBaseLabel(rooms[0], regions)).toBe("COFFEE SHOP");
    expect(plaqueBaseLabel(rooms[1], regions)).toBe("BOOTH 1");
    expect(plaqueBaseLabel(rooms[1], [])).toBe("FOCUS BOOTH 1");
  });
});

describe("logical Regions — wall-less open areas and the open café floor", () => {
  const podRegion = (rooms: Room[]) => {
    const p = rooms[0];
    return {
      id: p.id, name: "Pod 1", roomId: p.id, kind: p.kind, cap: p.cap,
      x: p.x, y: p.y, w: p.w, h: p.h, plaque: "POD 1",
    } satisfies Region;
  };
  const coffeeRoom: Room = {
    id: "coffee", kind: "coffee", x: 2280, y: 120, w: 800, h: 1560, cap: 0,
    door: "west", doorW: 112, openArea: true,
  };
  const open = (
    id: string, name: string, plaque: string, x: number, y: number, w: number, h: number
  ): Region => ({ id, name, kind: "open", cap: 0, x, y, w, h, plaque });
  const regions: Region[] = [
    podRegion([POD]),
    open("north_commons", "North Commons", "NORTH COMMONS", 1028, 158, 424, 274),
    open("coffee_bar", "Espresso Bar", "ESPRESSO BAR", 2478, 208, 400, 142),
    open("coffee_lounge", "Coffee Lounge", "COFFEE LOUNGE", 2440, 1340, 480, 244),
  ];

  test("open regions give region sign, occupancy, chat channel and zone cues without walls", () => {
    const { state, hud } = makeHud([POD, coffeeRoom], regions);
    state.meX = 1240;
    state.meY = 300;
    state.addParticipant({
      id: "p1", name: "Maya", hue: "h", style: "megaman-x", x: 2500, y: 300, dir: "right",
      run: false, mic: false, share: false, scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    hud.regionSign();
    expect(statusBridge.regionName()).toBe("North Commons");
    expect(statusBridge.occupancyCount()).toBe(1);
    expect(statusBridge.occupancyCap()).toBe(0);
    expect(chatBridge.roomName()).toBe("North Commons");
    expect(statusBridge.zoneCueText()).toBe("Entering North Commons");

    // A point inside the espresso-bar open region resolves to its own cohort.
    state.meX = 2500;
    state.meY = 300;
    hud.regionSign();
    expect(statusBridge.regionName()).toBe("Espresso Bar");
    expect(statusBridge.occupancyCount()).toBe(2);
    expect(chatBridge.roomName()).toBe("Espresso Bar");
    expect(statusBridge.zoneCueText()).toBe("Entering Espresso Bar");
  });

  test("café circulation between open regions is open floor — no Coffee Shop region", () => {
    const { state, hud } = makeHud([POD, coffeeRoom], regions);
    state.meX = 2760; // café circulation between the nook, communal tables and lounge
    state.meY = 900;
    hud.regionSign();
    expect(statusBridge.regionName()).toBe("Open floor");
    expect(statusBridge.occupancyCap()).toBe(null);
    expect(chatBridge.roomName()).toBe(null);
    expect(statusBridge.zoneCueText()).toBe("Back to Open floor"); // from pod1 → open floor
  });

  test("plaques cover open regions and omit the coffee room itself", () => {
    const { hud } = makeHud([POD, coffeeRoom], regions);
    hud.renderPlaques();
    const plaques = overlayBridge.plaques();
    expect(plaques.map((p) => p.id)).toEqual([
      "pod1", "north_commons", "coffee_bar", "coffee_lounge",
    ]);
    expect(plaques.find((p) => p.id === "north_commons")).toMatchObject({
      base: "NORTH COMMONS", label: "NORTH COMMONS", small: false,
    });
    expect(plaques.find((p) => p.id === "coffee_bar")?.label).toBe("ESPRESSO BAR");
    expect(plaques.some((p) => p.id === "coffee")).toBe(false);
  });
});


describe("customizer structure + visual preview helpers", () => {
  test("vertical tabs keep the exact labels/order and previews cover all four directions", () => {
    expect(CUSTOMIZER_TABS.map((t) => t.label)).toEqual([
      "Preset", "Gender", "Skin", "Hair", "Eyes", "Top", "Bottom", "Shoes", "Glasses", "Hat",
    ]);
    expect(CUSTOMIZER_PREVIEW_DIRECTIONS.map((d) => [d.label, d.dir])).toEqual([
      ["Front", "S"], ["Back", "N"], ["Right", "E"], ["Left", "W"],
    ]);
    expect(CUSTOMIZER_PREVIEW_DIRECTIONS.map((d) => d.canvasId)).toEqual([
      "customizerPreview", "customizerPreviewBack", "customizerPreviewRight", "customizerPreviewLeft",
    ]);
  });

  test("thumbnail looks honor gender-gated hair/top availability while staying catalog-valid", () => {
    const base = lookFromPreset(CHARACTER_CATALOG.presets[0]); // Sunny (masc)
    const femOnlyHair = styleOptionPreviewLook(base, "hairStyle", 3); // Bob (fem only)
    expect(femOnlyHair.gender).toBe("fem");
    expect(femOnlyHair.hairStyle).toBe(3);
    expect(validateCharacterLook(femOnlyHair)).toEqual([]);
    const kimono = styleOptionPreviewLook(base, "topStyle", 5); // feminine-only top
    expect(kimono.gender).toBe("fem");
    expect(kimono.topStyle).toBe(5);
    expect(validateCharacterLook(kimono)).toEqual([]);
    const sharedHair = styleOptionPreviewLook(base, "hairStyle", 7); // Curly (both genders)
    expect(sharedHair.gender).toBe("masc");
    expect(validateCharacterLook(sharedHair)).toEqual([]);
  });
});

describe("self-card bridge state", () => {
  test("syncSelfCard publishes profile, media tooltip state and claim/home state", () => {
    const { state, hud } = makeHud();
    hud.syncSelfCard();
    expect(selfCardBridge.name()).toBe("Alex");
    expect(selfCardBridge.canTalk()).toBe(true);
    expect(selfCardBridge.micLive()).toBe(false);
    expect(selfCardBridge.shareLive()).toBe(false);
    expect(selfCardBridge.hasHome()).toBe(false);
    expect(selfCardBridge.homeLabel()).toBe("");

    state.micLive = true;
    state.shareLive = true;
    state.home = "pod1";
    hud.syncSelfCard();
    expect(selfCardBridge.micLive()).toBe(true);
    expect(selfCardBridge.shareLive()).toBe(true);
    expect(selfCardBridge.hasHome()).toBe(true);
    expect(selfCardBridge.homeLabel()).toBe("Pod 1");

    state.meX = 500;
    state.meY = 500; // open floor locks conversation tools
    hud.syncSelfCard();
    expect(selfCardBridge.canTalk()).toBe(false);
  });

  test("floor-group scope unlocks mic/share on the open floor", () => {
    const { state, hud } = makeHud();
    state.meX = 500;
    state.meY = 500;
    state.scopeOf.set("me1", new Set(["p2"]));
    hud.syncSelfCard();
    expect(selfCardBridge.canTalk()).toBe(true);
  });
});

describe("zone crossing cue", () => {
  test("announces once per actual region crossing, never on repeated presence calls", () => {
    vi.useFakeTimers();
    const { state, hud } = makeHud();
    const cueShow = vi.spyOn(statusBridge, "showZoneCue");
    hud.regionSign(); // baseline in pod1 — silent
    expect(cueShow).not.toHaveBeenCalled();

    state.meX = 500;
    state.meY = 500; // open floor
    hud.regionSign();
    expect(statusBridge.zoneCueText()).toBe("Back to Open floor");
    expect(statusBridge.zoneCueVisible()).toBe(true);
    expect(cueShow).toHaveBeenCalledTimes(1);

    hud.regionSign(); // 20 Hz presence-driven repeat — same region, silent
    hud.regionSign();
    expect(cueShow).toHaveBeenCalledTimes(1);

    state.meX = 150;
    state.meY = 150; // back into pod1
    hud.regionSign();
    expect(statusBridge.zoneCueText()).toBe("Entering Pod 1");
    expect(cueShow).toHaveBeenCalledTimes(2);
    hud.regionSign();
    expect(cueShow).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(1600);
    expect(statusBridge.zoneCueVisible()).toBe(false);
    cueShow.mockRestore();
    vi.useRealTimers();
  });
});

describe("chat ledger bridge (Angular-owned ledger)", () => {
  const ZERO = "".length;
  const ONE = "x".length;
  const TWO = "xx".length;

  let noteSeq = ZERO;
  const chatNote = (overrides: Partial<ChatNote> = {}): ChatNote => {
    noteSeq++;
    return {
      id: `n${noteSeq}`,
      ts: 1_700_000_000_000 + noteSeq,
      status: "sent",
      kind: "nearby",
      me: false,
      who: "Maya",
      hue: "hue",
      text: "",
      ...overrides,
    };
  };

  function makeChatHud() {
    const { state, hud } = makeHud();
    const sendHistoryRequest = vi.fn();
    const sendChat = vi.fn((_kind: string, _text: string, id?: string) => {
      // Simulate the server's immediate chat-ack (real frames arrive async).
      if (typeof id === "string") hud.onChatAck({ id, ts: 1_700_000_000_123 });
    });
    const sendWhisper = vi.fn((target: string, _text: string, id?: string) => {
      if (typeof id !== "string") return;
      const offline =
        !state.participantById(target) &&
        chatBridge.directory().some((u) => u.username === target && !u.online);
      hud.onChatAck({ id, ts: 1_700_000_000_123, offline });
    });
    const sendWhisperGroup = vi.fn(
      (_targets: string[], _text: string, id?: string, _groupId?: string) => {
        if (typeof id === "string") hud.onChatAck({ id, ts: 1_700_000_000_123 });
      }
    );
    const toast = vi.fn();
    hud.toast = toast;
    (hud as unknown as { conn: Record<string, unknown> }).conn = {
      connect: () => {},
      sendChat,
      sendWhisper,
      sendWhisperGroup,
      sendHistoryRequest,
    };
    chatBridge.setOfficeVisible(true);
    chatBridge.openLedger();
    return { state, hud, sendChat, sendWhisper, sendWhisperGroup, sendHistoryRequest, toast };
  }

  test("onChat drives unread/whisper signals and refreshes the active open feed", () => {
    const { hud, toast } = makeChatHud();
    chatBridge.closeLedger();

    hud.onChat(chatNote({ text: "first" }));
    expect(chatBridge.unread()).toBe(ONE);
    expect(chatBridge.notes()).toEqual([]);

    hud.onChat(chatNote({ kind: "whisper", text: "psst", username: "maya", threadKey: "dm:alex:maya" }));
    expect(chatBridge.unread()).toBe(TWO);
    expect(chatBridge.whisperUnread()).toBe(true);
    expect(toast).toHaveBeenCalledWith("Maya whispered you", "hue");

    chatBridge.openLedger();
    // Opening clears only the active tab (`nearby`); Messages stays unread until viewed.
    expect(chatBridge.unread()).toBe(ONE);
    expect(chatBridge.tabUnread()).toEqual({ everyone: 0, nearby: 0, region: 0, whisper: 1 });
    expect(chatBridge.notes().map((n) => n.text)).toEqual(["first"]);
    expect(chatBridge.notes()[ZERO]).toMatchObject({
      id: expect.any(String),
      ts: expect.any(Number),
      status: "sent",
    });

    // Opening the specific DM thread shows its isolated messages and clears unread.
    chatBridge.selectTab("whisper");
    chatBridge.selectThread("dm:alex:maya");
    expect(chatBridge.whisperUnread()).toBe(false);
    expect(chatBridge.unread()).toBe(ZERO);
    expect(chatBridge.notes().map((n) => n.text)).toEqual(["psst"]);

    hud.onChat(chatNote({ kind: "whisper", text: "second whisper", username: "maya", threadKey: "dm:alex:maya" }));
    expect(chatBridge.notes().map((n) => n.text)).toEqual(["psst", "second whisper"]);
    expect(chatBridge.unread()).toBe(ZERO);
    hud.onChat(chatNote({ kind: "nearby", who: "Sam", text: "around" }));
    expect(chatBridge.unread()).toBe(ONE);
    expect(chatBridge.tabUnread()).toEqual({ everyone: 0, nearby: 1, region: 0, whisper: 0 });
    expect(chatBridge.notes().map((n) => n.text)).toEqual(["psst", "second whisper"]);
  });

  test("C2 @mentions toast/alert and per-tab unread counts reset per viewed tab", () => {
    chatBridge.resetSession();
    const { state, hud, toast } = makeChatHud();
    state.meUsername = "alex";
    const alertChat = vi.fn();
    (hud as unknown as { alertChat: unknown }).alertChat = alertChat;

    // Mention in the currently viewed open tab (`nearby`): no unread bump, explicit alert.
    const mention = chatNote({ id: "m1", who: "Maya", hue: "hue", text: "hey @alex look" });
    hud.onChat(mention);
    expect(mention.mentionsMe).toBe(true);
    expect(alertChat).toHaveBeenCalledWith("mention", mention);
    expect(toast).toHaveBeenLastCalledWith("Maya mentioned you", "hue");
    expect(chatBridge.tabUnread()).toEqual({ everyone: 0, nearby: 0, region: 0, whisper: 0 });
    expect(chatBridge.notes().at(-1)).toMatchObject({ id: "m1", mentionsMe: true });

    // Region chatter bumps only Region.
    hud.onChat(chatNote({ id: "m2", kind: "region", who: "Sam", text: "around" }));
    expect(chatBridge.tabUnread().region).toBe(ONE);
    expect(alertChat).toHaveBeenCalledTimes(ONE);

    // Display-name mention (@Alex) in Region: alert + that channel's unread.
    const regionMention = chatNote({
      id: "m3",
      kind: "region",
      who: "Sam",
      hue: "hue2",
      text: "ping @Alex please",
    });
    hud.onChat(regionMention);
    expect(regionMention.mentionsMe).toBe(true);
    expect(alertChat).toHaveBeenLastCalledWith("mention", regionMention);
    expect(toast).toHaveBeenLastCalledWith("Sam mentioned you", "hue2");
    expect(chatBridge.tabUnread().region).toBe(TWO);

    // Duplicate id (retry/echo) never re-alerts or appends.
    const alertCount = alertChat.mock.calls.length;
    toast.mockClear();
    hud.onChat(chatNote({ id: "m3", kind: "region", who: "Sam", hue: "hue2", text: "ping @Alex please" }));
    expect(alertChat.mock.calls.length).toBe(alertCount);
    expect(toast).not.toHaveBeenCalled();

    // Whisper while viewing Nearby: Whisper unread + direct toasts/alerts.
    const whisper = chatNote({ id: "w1", kind: "whisper", who: "Maya", hue: "hue", text: "psst", username: "maya", threadKey: "dm:alex:maya" });
    hud.onChat(whisper);
    expect(alertChat).toHaveBeenLastCalledWith("whisper", whisper);
    expect(toast).toHaveBeenLastCalledWith("Maya whispered you", "hue");
    expect(chatBridge.tabUnread().whisper).toBe(ONE);

    // Lookalike token "alexandria" and email-like strings are not self-mentions.
    const notMention = chatNote({ id: "r1", kind: "region", who: "Lee", text: "@alexandria x@alex.test" });
    hud.onChat(notMention);
    expect(notMention.mentionsMe).toBe(false);
    expect(chatBridge.tabUnread().region).toBe(3);
    expect(alertChat).toHaveBeenCalledTimes(alertCount + 1);

    // Viewing each tab resets only that tab's counter.
    chatBridge.selectTab("region");
    expect(chatBridge.tabUnread()).toEqual({ everyone: 0, nearby: 0, region: 0, whisper: 1 });
    expect(chatBridge.unread()).toBe(ONE);
    chatBridge.selectTab("whisper");
    chatBridge.selectThread("dm:alex:maya");
    expect(chatBridge.unread()).toBe(ZERO);
    chatBridge.resetSession();
    chatBridge.setDirectory([]);
  });

  test("C2 alertChat gates browser notifications on opt-in permission", async () => {
    chatBridge.resetSession();
    const { hud } = makeHud();
    const shown: Array<{ title: string; options?: { body?: string; tag?: string } }> = [];
    class FakeNotification {
      static permission: NotificationPermission = "default";
      static requestPermission = vi.fn(async () => {
        FakeNotification.permission = "granted";
        return "granted" as NotificationPermission;
      });
      constructor(title: string, options?: { body?: string; tag?: string }) {
        shown.push({ title, options });
      }
    }
    const prevSound = chatBridge.soundEnabled();
    vi.stubGlobal("Notification", FakeNotification);
    try {
      expect(await chatBridge.toggleBrowserNotifications()).toBe(true);
      expect(chatBridge.notifyPermission()).toBe("granted");
      const note = chatNote({ id: "n1", who: "Maya", text: "hey @alex" });
      hud.alertChat("mention", note);
      expect(shown).toEqual([
        {
          title: "Maya mentioned you",
          options: { body: "Open vOffice to read it", tag: "n1" },
        },
      ]);
      hud.alertChat("whisper", chatNote({ id: "w1", kind: "whisper", who: "Maya", text: "psst" }));
      expect(shown.at(-1)).toEqual({
        title: "Maya whispered you",
        options: { body: "Open vOffice to read it", tag: "w1" },
      });

      // Turning notifications off stops browser notifications.
      expect(await chatBridge.toggleBrowserNotifications()).toBe(false);
      hud.alertChat("mention", note);
      expect(shown).toHaveLength(TWO);
    } finally {
      vi.unstubAllGlobals();
      chatBridge.setSoundEnabled(prevSound);
      if (chatBridge.notifyEnabled()) await chatBridge.toggleBrowserNotifications();
      chatBridge.resetSession();
    }
  });

  test("DND silences mention/whisper alert cues while unread + highlights persist", () => {
    chatBridge.resetSession();
    const { state, hud, toast } = makeChatHud();
    state.meUsername = "alex";
    const alertChat = vi.fn();
    (hud as unknown as { alertChat: unknown }).alertChat = alertChat;
    state.meStatus = "dnd";
    state.meStatusText = "Deep focus";

    const mention = chatNote({ id: "dnd-m1", text: "hey @alex heads down" });
    hud.onChat(mention);
    expect(mention.mentionsMe).toBe(true);
    expect(chatBridge.notes().at(-1)).toMatchObject({ id: "dnd-m1", mentionsMe: true });
    expect(alertChat).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalledWith("Maya mentioned you", "hue");

    const whisper = chatNote({ id: "dnd-w1", kind: "whisper", text: "quiet ping", username: "maya", threadKey: "dm:alex:maya" });
    hud.onChat(whisper);
    expect(chatBridge.tabUnread().whisper).toBe(ONE);
    expect(chatBridge.whisperUnread()).toBe(true);
    expect(alertChat).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalledWith("Maya whispered you", "hue");

    // Leaving DND restores both toast and sound/notification alerting.
    state.meStatus = "online";
    state.meStatusText = "";
    const mention2 = chatNote({ id: "dnd-m2", text: "back @alex" });
    hud.onChat(mention2);
    expect(alertChat).toHaveBeenLastCalledWith("mention", mention2);
    expect(toast).toHaveBeenLastCalledWith("Maya mentioned you", "hue");
    chatBridge.resetSession();
  });

  test("setOwnPresence validates, broadcasts, updates self row and confirms", () => {
    statusBridge.resetSession();
    const { state, hud } = makeHud();
    const sendStatus = vi.fn();
    (hud as unknown as { conn: Record<string, unknown> }).conn = {
      connect: () => {},
      sendStatus,
    };
    const toast = vi.fn();
    hud.toast = toast;
    statusBridge.setOfficeVisible(true);
    hud.renderDots();

    hud.setOwnPresence("away", "  Lunch   break \t ");
    expect(state.meStatus).toBe("away");
    expect(state.meStatusText).toBe("Lunch break");
    expect(state.participantById("me1")).toMatchObject({
      status: "away",
      statusText: "Lunch break",
    });
    expect(sendStatus).toHaveBeenCalledWith("away", "Lunch break");
    expect(statusBridge.selfStatus()).toBe("away");
    expect(statusBridge.selfStatusText()).toBe("Lunch break");
    expect(statusBridge.onlineUsers().find((u) => u.isMe)).toMatchObject({
      status: "away",
      statusText: "Lunch break",
    });
    expect(toast).toHaveBeenLastCalledWith("Status set: Away · Lunch break", state.meHue);

    // Unchanged status is a no-op (no wire spam, no repeated toast).
    sendStatus.mockClear();
    toast.mockClear();
    hud.setOwnPresence("away", "Lunch break");
    expect(sendStatus).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();

    hud.setOwnPresence("dnd", "Heads down");
    expect(sendStatus).toHaveBeenCalledWith("dnd", "Heads down");
    expect(toast).toHaveBeenLastCalledWith(
      "Do not disturb · Heads down — alerts silenced",
      state.meHue
    );
    expect(statusBridge.selfStatus()).toBe("dnd");
    statusBridge.resetSession();
  });

  test("C3 history pages merge without unread/toasts and pagination requests the older cursor", () => {
    chatBridge.resetSession();
    const { state, hud, sendHistoryRequest, toast } = makeChatHud();
    state.meUsername = "alex";
    const sendDmHistoryRequest = vi.fn();
    (hud as unknown as { conn: Record<string, unknown> }).conn.sendDmHistoryRequest = sendDmHistoryRequest;
    // Opening default `Here` (`nearby`) never requests Everyone history.
    expect(sendHistoryRequest).not.toHaveBeenCalled();

    // Region is ephemeral RAM session chat: catch-up pages replace atomically.
    state.meX = POD.x + 1;
    state.meY = POD.y + 1;
    hud.regionSign();
    chatBridge.selectTab("region");
    expect(sendHistoryRequest).not.toHaveBeenCalled();
    state.pushChat({
      id: "r-stale",
      ts: 1_700_000_000_350,
      status: "sent",
      kind: "region",
      room: "pod1",
      me: false,
      who: "Old",
      hue: "hue",
      text: "stale",
    });
    hud.onChatHistory({
      channel: "region",
      room: "pod1",
      items: [
        {
          kind: "region",
          id: "r-1",
          ts: 1_700_000_000_400,
          name: "Maya",
          hue: "hue",
          text: "in the pod",
        },
      ],
      hasMore: false,
      nextBeforeTs: 0,
      nextBeforeSeq: 0,
    });
    expect(chatBridge.notes().map((n) => n.text)).toEqual(["in the pod"]);
    expect(state.regionNotes("pod1")).toHaveLength(1);
    state.pushChat({
      id: "r-pending",
      ts: 1_700_000_000_410,
      status: "pending",
      kind: "region",
      room: "pod1",
      me: true,
      who: "Alex",
      hue: "hue",
      text: "mine pending",
    });
    hud.onChatHistory({
      channel: "region",
      room: "pod1",
      items: [],
      hasMore: false,
      nextBeforeTs: 0,
      nextBeforeSeq: 0,
    });
    expect(chatBridge.notes().map((n) => n.text)).toEqual(["mine pending"]);
    expect(toast).not.toHaveBeenCalled();

    // DM threads paginate via `dm-history` without bumping unread.
    hud.onDmThreads([
      {
        thread_key: "dm:alex:maya",
        is_group: false,
        members: ["alex", "maya"],
        last_text: "recent",
        last_who: "Maya",
        last_username: "maya",
        last_hue: "hue",
        last_has_attachment: false,
        last_ts: 1_700_000_000_200,
      },
    ]);
    chatBridge.selectTab("whisper");
    chatBridge.selectThread("dm:alex:maya");
    expect(sendDmHistoryRequest).toHaveBeenCalledWith("dm:alex:maya", { limit: 20 });
    hud.onDmHistoryPage({
      threadKey: "dm:alex:maya",
      members: ["alex", "maya"],
      items: [
        {
          kind: "everyone",
          id: "w-1",
          ts: 1_700_000_000_100,
          name: "Maya",
          username: "maya",
          hue: "hue",
          text: "recent",
        },
        {
          kind: "everyone",
          id: "w-2",
          ts: 1_700_000_000_200,
          name: "Alex",
          username: "alex",
          hue: state.meHue,
          text: "mine",
        },
      ],
      hasMore: true,
      nextBeforeTs: 1_700_000_000_100,
      nextBeforeSeq: 77,
    });
    expect(chatBridge.notes().map((n) => n.text)).toEqual(["recent", "mine"]);
    expect(chatBridge.historyHasMore()).toBe(true);
    chatBridge.requestLoadOlderHistory();
    expect(sendDmHistoryRequest).toHaveBeenLastCalledWith("dm:alex:maya", {
      beforeTs: 1_700_000_000_100,
      beforeSeq: 77,
      limit: 20,
    });
    chatBridge.resetSession();
  });

  test("onChat dedupes repeated ids and preserves stable metadata", () => {
    const { state, hud } = makeChatHud();
    hud.onChat(chatNote({ id: "stable-1", ts: 555, text: "once" }));
    hud.onChat(chatNote({ id: "stable-1", ts: 555, text: "once" }));
    expect(state.chat.nearby.map((n) => n.text)).toEqual(["once"]);
    expect(chatBridge.notes()[ZERO]).toMatchObject({
      id: "stable-1",
      ts: 555,
      status: "sent",
    });
  });

  test("ack reconciles pending→sent, correlated errors mark failed, retry reuses id and discard rolls back", () => {
    chatBridge.resetSession();
    const { state, hud } = makeHud();
    state.scopeOf.set("me1", new Set(["p2"]));
    const sendChat = vi.fn();
    const sendWhisper = vi.fn();
    const toast = vi.fn();
    hud.toast = toast;
    (hud as unknown as { conn: Record<string, unknown> }).conn = {
      connect: () => {},
      sendChat,
      sendWhisper,
    };
    chatBridge.setOfficeVisible(true);
    chatBridge.openLedger();

    chatBridge.sendMessage("hello");
    const note = state.chat.nearby[ZERO]!;
    expect(note).toMatchObject({ me: true, text: "hello", status: "pending", who: "Alex" });
    expect(note.id).toBeTruthy();
    expect(note.ts).toBeGreaterThan(0);
    expect(sendChat).toHaveBeenCalledWith("nearby", "hello", note.id, "", "");
    expect(chatBridge.notes()[ZERO]).toMatchObject({ id: note.id, status: "pending" });
    hud.onChatAck({ id: note.id, ts: 1_700_000_000_123 });
    expect(note.status).toBe("sent");
    expect(note.ts).toBe(1_700_000_000_123);
    expect(chatBridge.notes()[ZERO]).toMatchObject({ status: "sent", ts: 1_700_000_000_123 });
    expect(toast).not.toHaveBeenCalled();

    // Correlated rejection marks the existing optimistic note failed (no ghost).
    chatBridge.sendMessage("again");
    const failed = state.chat.nearby[ONE]!;
    expect(failed.status).toBe("pending");
    hud.onError({ code: "rate_limited", message: "chat", id: failed.id });
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("Slow down");
    expect(chatBridge.notes().at(-1)).toMatchObject({
      id: failed.id,
      status: "failed",
      error: expect.stringContaining("Slow down"),
    });
    expect(toast).toHaveBeenLastCalledWith("Slow down — try again in a moment", expect.anything());

    // Retry resets to pending, reuses the exact id, and reconciles on ack.
    sendChat.mockClear();
    chatBridge.requestRetryMessage(failed.id);
    expect(failed.status).toBe("pending");
    expect(failed.error).toBeUndefined();
    expect(sendChat).toHaveBeenCalledWith("nearby", "again", failed.id, "", "");
    hud.onChatAck({ id: failed.id, ts: 1_700_000_000_456 });
    expect(failed.status).toBe("sent");
    expect(failed.ts).toBe(1_700_000_000_456);
    expect(state.chat.nearby.map((n) => n.text)).toEqual(["hello", "again"]);
    expect(chatBridge.notes().map((n) => n.text)).toEqual(["hello", "again"]);

    // Discard rolls back a failed optimistic note from state + feed.
    chatBridge.sendMessage("third");
    const third = state.chat.nearby[TWO]!;
    hud.onError({ code: "rate_limited", message: "chat", id: third.id });
    expect(chatBridge.notes().map((n) => n.text)).toEqual(["hello", "again", "third"]);
    chatBridge.requestDiscardMessage(third.id);
    expect(state.chat.nearby.map((n) => n.text)).toEqual(["hello", "again"]);
    expect(chatBridge.notes().map((n) => n.text)).toEqual(["hello", "again"]);
    chatBridge.resetSession();
  });

  test("sendChat routes the active channel, echoes locally and validates region/whisper targets", () => {
    const { state, sendChat, sendWhisper, toast } = makeChatHud();
    state.meUsername = "alex";
    state.scopeOf.set("me1", new Set(["p1"]));

    chatBridge.sendMessage("  hello nearby  ");
    expect(sendChat).toHaveBeenCalledWith("nearby", "hello nearby", expect.any(String), "", "");
    expect(state.chat.nearby.map((n) => n.text)).toEqual(["hello nearby"]);
    expect(state.chat.nearby[ZERO]?.me).toBe(true);
    expect(chatBridge.notes().map((n) => n.text)).toEqual(["hello nearby"]);
    expect(toast).not.toHaveBeenCalled();

    chatBridge.selectTab("region");
    chatBridge.sendMessage("inside pod");
    expect(sendChat).toHaveBeenLastCalledWith("region", "inside pod", expect.any(String), "", "");
    expect(state.regionNotes("pod1").map((n) => n.text)).toEqual(["inside pod"]);

    state.meX = POD.x + POD.w + POD.w;
    state.meY = POD.y + POD.h + POD.h;
    const beforeOpenFloor = sendChat.mock.calls.length;
    chatBridge.sendMessage("no room");
    expect(sendChat.mock.calls.length).toBe(beforeOpenFloor);
    expect(toast).toHaveBeenCalledWith(
      "The open floor has no channel — walk into a region",
      expect.anything()
    );

    state.addParticipant({
      id: "p1", username: "maya", name: "Maya", hue: state.meHue, style: "megaman-x", x: state.meX, y: state.meY,
      dir: "right", run: false, mic: false, share: false, scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    chatBridge.selectTab("whisper");
    state.whisperTo = "p1";
    state.activeThreadKey = "dm:alex:maya";
    chatBridge.setWhisper("Maya");
    chatBridge.sendMessage("psst");
    expect(sendWhisper).toHaveBeenCalledWith("p1", "psst", expect.any(String), { replyTo: "", attachment: undefined });
    expect(state.chat.whisper[ZERO]?.to).toBe("Maya");
    expect(chatBridge.notes().map((n) => n.text)).toEqual(["psst"]);

    state.whisperTo = null;
    const beforeMissingTarget = sendWhisper.mock.calls.length;
    chatBridge.sendMessage("nobody");
    expect(sendWhisper.mock.calls.length).toBe(beforeMissingTarget);
    expect(toast).toHaveBeenCalledWith(
      "Choose a colleague first in Messages",
      expect.anything()
    );

    chatBridge.requestClearWhisper();
    expect(state.whisperTo).toBe(null);
    expect(chatBridge.whisperName()).toBe(null);
  });

  test("whisper sends to an offline directory member by durable username and explains delivery", () => {
    chatBridge.resetSession();
    const { state, sendWhisper, toast } = makeChatHud();
    state.meUsername = "alex";
    chatBridge.setDirectory([{ username: "maya", name: "Maya", hue: "hsl(30,55%,45%)", online: false }]);
    chatBridge.selectTab("whisper");
    state.whisperTo = "maya";
    state.activeThreadKey = "dm:alex:maya";
    chatBridge.setWhisper("Maya", { status: "offline", username: "maya" });
    chatBridge.sendMessage("  see you soon  ");
    expect(sendWhisper).toHaveBeenCalledWith("maya", "see you soon", expect.any(String), { replyTo: "", attachment: undefined });
    expect(state.chat.whisper.at(-1)).toMatchObject({
      kind: "whisper",
      me: true,
      to: "Maya",
      text: "see you soon",
      status: "sent",
      offline: true,
    });
    expect(chatBridge.notes().at(-1)?.to).toBe("Maya");
    expect(toast).toHaveBeenCalledWith(
      "Whisper left for Maya — delivered when they return",
      expect.anything()
    );
    chatBridge.resetSession();
  });

  test("whisperMember addresses directory colleagues by handle and reports offline/online status", () => {
    chatBridge.resetSession();
    const { state } = makeChatHud();
    state.meUsername = "alex";
    chatBridge.setDirectory([
      { username: "maya", name: "Maya", hue: "hsl(30,55%,45%)", online: false },
      { username: "lee", name: "Lee", hue: "hsl(140,55%,45%)", online: true },
    ]);
    chatBridge.requestWhisperMember("MAYA");
    expect(state.whisperTo).toBe("maya");
    expect(state.activeThreadKey).toBe("dm:alex:maya");
    expect(chatBridge.ledgerOpen()).toBe(true);
    expect(chatBridge.activeTab()).toBe("whisper");
    expect(chatBridge.whisperName()).toBe("Maya");
    expect(chatBridge.whisperStatus()).toBe("offline");
    expect(chatBridge.whisperHandle()).toBe("maya");

    chatBridge.requestClearWhisper();
    expect(state.whisperTo).toBe(null);
    expect(chatBridge.whisperName()).toBe(null);
    expect(chatBridge.whisperStatus()).toBe(null);

    chatBridge.requestWhisperMember("lee");
    expect(state.whisperTo).toBe("lee");
    expect(chatBridge.whisperStatus()).toBe("online");
    expect(chatBridge.whisperHandle()).toBe("lee");

    chatBridge.requestClearWhisper();
    chatBridge.requestWhisperMember("new.hire");
    expect(state.whisperTo).toBe("new.hire");
    expect(chatBridge.whisperName()).toBe("@new.hire");
    expect(chatBridge.whisperStatus()).toBe(null);
    expect(chatBridge.whisperHandle()).toBe("new.hire");
    chatBridge.resetSession();
  });

  test("replyWhisper targets an online sender by session id, or an offline sender handle", () => {
    chatBridge.resetSession();
    const { state, toast } = makeChatHud();
    state.meUsername = "alex";
    state.addParticipant({
      id: "p7", username: "maya", name: "Maya", hue: "hsl(30,55%,45%)", style: "megaman-x", x: state.meX, y: state.meY,
      dir: "right", run: false, mic: false, share: false, scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    chatBridge.requestReplyWhisper("p7", "Maya");
    expect(state.whisperTo).toBe("p7");
    expect(chatBridge.whisperName()).toBe("Maya");
    expect(chatBridge.whisperStatus()).toBe("online");
    expect(chatBridge.activeTab()).toBe("whisper");

    chatBridge.requestClearWhisper();
    chatBridge.setDirectory([{ username: "maya", name: "Maya", hue: "hsl(30,55%,45%)", online: false }]);
    chatBridge.requestReplyWhisper("maya", "Maya");
    expect(state.whisperTo).toBe("maya");
    expect(chatBridge.whisperName()).toBe("Maya");
    expect(chatBridge.whisperStatus()).toBe("offline");
    expect(chatBridge.whisperHandle()).toBe("maya");

    chatBridge.requestClearWhisper();
    chatBridge.requestReplyWhisper("old-session-id-123456", "Maya");
    expect(state.whisperTo).toBe("maya");
    chatBridge.requestClearWhisper();
    chatBridge.setDirectory([]);
    chatBridge.requestReplyWhisper("gone-session-id-123456", "Ghost");
    expect(toast).toHaveBeenLastCalledWith(
      "Couldn't address Ghost — pick them in the Whispers directory",
      expect.anything()
    );
    chatBridge.resetSession();
  });

  test("group whispers start from directory handles, fan out, retry and reply in-thread", () => {
    chatBridge.resetSession();
    const { state, hud, sendWhisperGroup, toast } = makeChatHud();
    state.meUsername = "alex";
    state.addParticipant({
      id: "p7",
      username: "maya",
      name: "Maya",
      hue: "hsl(30,55%,45%)",
      style: "megaman-x",
      x: state.meX,
      y: state.meY,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      scope: new Set(),
      scopeRegion: null,
      scopeVersion: 0,
    });
    chatBridge.setDirectory([
      { username: "maya", name: "Maya", hue: "hsl(30,55%,45%)", online: true },
      { username: "lee", name: "Lee", hue: "hsl(140,55%,45%)", online: false },
    ]);

    chatBridge.requestWhisperGroup(["MAYA", "lee", "alex", "maya"]);
    expect(state.whisperTo).toBe(null);
    expect(state.whisperTargets).toEqual(["maya", "lee"]);
    expect(state.whisperGroupId).toBeTruthy();
    expect(state.activeThreadKey).toBe(`group:${state.whisperGroupId}`);
    expect(chatBridge.activeTab()).toBe("whisper");
    expect(chatBridge.whisperName()).toBe("Maya, Lee");
    expect(chatBridge.whisperGroupMembers()).toEqual([
      { username: "maya", name: "Maya", hue: "hsl(30,55%,45%)" },
      { username: "lee", name: "Lee", hue: "hsl(140,55%,45%)" },
    ]);
    expect(chatBridge.whisperHandle()).toBe(null);
    expect(chatBridge.whisperStatus()).toBe(null);

    chatBridge.sendMessage("hello team");
    const first = state.chat.whisper.at(-1)!;
    expect(first).toMatchObject({
      kind: "whisper",
      me: true,
      text: "hello team",
      to: "Maya, Lee",
      status: "sent",
      wireTargets: ["maya", "lee"],
      groupId: state.whisperGroupId,
      members: ["alex", "lee", "maya"],
    });
    expect(sendWhisperGroup).toHaveBeenCalledWith(
      ["maya", "lee"],
      "hello team",
      first.id,
      state.whisperGroupId,
      { replyTo: "", attachment: undefined }
    );
    expect(toast).toHaveBeenLastCalledWith("Group whisper sent", state.meHue);

    sendWhisperGroup.mockClear();
    sendWhisperGroup.mockImplementation(() => {});
    chatBridge.sendMessage("try again");
    const failed = state.chat.whisper.at(-1)!;
    expect(failed.status).toBe("pending");
    hud.onError({ code: "rate_limited", message: "chat", id: failed.id });
    expect(failed.status).toBe("failed");
    chatBridge.requestRetryMessage(failed.id);
    expect(sendWhisperGroup).toHaveBeenCalledWith(
      ["maya", "lee"],
      "try again",
      failed.id,
      state.whisperGroupId,
      { replyTo: undefined, attachment: undefined }
    );

    chatBridge.closeLedger();
    chatBridge.selectTab("nearby");
    const incoming: ChatNote = {
      id: "w-g-in",
      ts: 1_700_000_100_000,
      status: "sent",
      kind: "whisper",
      me: false,
      who: "Maya",
      hue: "hsl(30,55%,45%)",
      text: "hey team",
      from: "p7",
      groupId: "g-7",
      members: ["alex", "maya", "lee"],
    };
    hud.onChat(incoming);
    expect(state.chat.whisper.at(-1)).toMatchObject({
      id: "w-g-in",
      groupId: "g-7",
      members: ["alex", "maya", "lee"],
    });
    expect(toast).toHaveBeenLastCalledWith("Maya sent a group whisper", incoming.hue);
    expect(chatBridge.tabUnread().whisper).toBe(ONE);

    // Replying to a group note reopens the thread with the same id and all
    // visible members minus self (durable handles).
    chatBridge.requestClearWhisper();
    chatBridge.requestReplyWhisper("p7", "Maya", {
      groupId: "g-7",
      members: ["alex", "maya", "lee"],
    });
    expect(state.whisperTo).toBe(null);
    expect(state.whisperTargets).toEqual(["maya", "lee"]);
    expect(state.whisperGroupId).toBe("g-7");
    expect(chatBridge.activeTab()).toBe("whisper");
    expect(chatBridge.whisperGroupMembers().map((m) => m.username)).toEqual(["maya", "lee"]);
    expect(chatBridge.whisperName()).toBe("Maya, Lee");

    // Home view: clearing removes both single and group recipient state.
    chatBridge.requestClearWhisper();
    expect(state.whisperTargets).toEqual([]);
    expect(state.whisperGroupId).toBe(null);
    expect(chatBridge.whisperName()).toBe(null);
    expect(chatBridge.whisperGroupMembers()).toEqual([]);
    expect(chatBridge.activeTab()).toBe("whisper");

    // Switching to a single target also drops stale group state.
    chatBridge.requestReplyWhisper("p7", "Maya");
    expect(state.whisperTo).toBe("p7");
    expect(state.whisperTargets).toEqual([]);
    expect(state.whisperGroupId).toBe(null);
    expect(chatBridge.whisperGroupMembers()).toEqual([]);
    chatBridge.resetSession();
  });

  test("refreshDirectory fetches GET /members, sanitizes rows and surfaces errors", async () => {
    chatBridge.resetSession();
    makeChatHud();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        members: [
          { username: "Maya", name: "Maya", hue: "hsl(30,55%,45%)", online: false },
          { username: "maya", name: "dup", hue: "h", online: true },
          { username: "lee", name: "Lee", hue: "hsl(140,55%,45%)", online: true },
          { username: "bad" },
        ],
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      chatBridge.requestDirectoryRefresh();
      await vi.waitFor(() => expect(chatBridge.directoryPhase()).toBe("ready"));
      expect(fetchMock).toHaveBeenCalledWith(
        "/members",
        expect.objectContaining({ credentials: "same-origin" })
      );
      expect(chatBridge.directory()).toEqual([
        { username: "maya", name: "Maya", hue: "hsl(30,55%,45%)", online: false },
        { username: "lee", name: "Lee", hue: "hsl(140,55%,45%)", online: true },
      ]);

      vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 500 })));
      chatBridge.requestDirectoryRefresh();
      await vi.waitFor(() => expect(chatBridge.directoryPhase()).toBe("error"));
    } finally {
      vi.unstubAllGlobals();
      chatBridge.resetSession();
    }
  });

  test("onConnectionStatus mirrors phase into bridges and blocks sendChat while disconnected", () => {
    const { state, hud, sendChat, toast } = makeChatHud();
    state.scopeOf.set("me1", new Set(["p2"]));
    const conn = (hud as unknown as { conn: Record<string, unknown> }).conn;
    let live = false;
    conn.isLive = () => live;

    hud.onConnectionStatus({ phase: "reconnecting", attempt: 2 });
    expect(statusBridge.connectionPhase()).toBe("reconnecting");
    expect(statusBridge.connectionAttempt()).toBe(2);
    expect(chatBridge.sendBlocked()).toBe(true);
    expect(chatBridge.sendPausedReason()).toContain("Reconnecting (2)");

    chatBridge.sendMessage("lost while down");
    expect(sendChat).not.toHaveBeenCalled();
    expect(state.chat.nearby).toEqual([]);
    expect(toast).toHaveBeenCalledWith(
      "Chat paused while disconnected — your note wasn't sent",
      expect.anything()
    );

    live = true;
    hud.onConnectionStatus({ phase: "live", attempt: 0 });
    expect(statusBridge.connectionPhase()).toBe("live");
    expect(chatBridge.sendBlocked()).toBe(false);
    chatBridge.sendMessage("delivered");
    expect(sendChat).toHaveBeenCalledWith("nearby", "delivered", expect.any(String), "", "");
    expect(state.chat.nearby.map((n) => n.text)).toEqual(["delivered"]);
  });

  test("regionSign follows the room and refreshes Region feed on a crossing", () => {
    const { state, hud } = makeChatHud();
    hud.regionSign();
    expect(chatBridge.roomName()).not.toBeNull();
    chatBridge.selectTab("region");
    hud.onChat(chatNote({ kind: "region", hue: state.meHue, text: "pod hello" }));
    expect(chatBridge.notes().map((n) => n.text)).toEqual(["pod hello"]);

    state.meX = POD.x + POD.w + POD.w;
    state.meY = POD.y + POD.h + POD.h;
    hud.regionSign();
    expect(chatBridge.roomName()).toBe(null);
    expect(chatBridge.notes()).toEqual([]);
  });
});

describe("presenter stage + share audience (S1)", () => {
  test("publishes audience count and scope for remote presenter stage and local share preview", () => {
    presenterBridge.resetSession();
    const { state, hud } = makeHud();
    state.participants.get("me1")!.scopeRegion = "pod1";
    state.addParticipant({
      id: "p1", name: "Maya", hue: "hsl(30,55%,45%)", style: "megaman-x", x: 160, y: 160,
      dir: "right", run: false, mic: false, share: true, scope: new Set(), scopeRegion: "pod1", scopeVersion: 0,
    });
    state.addParticipant({
      id: "p2", name: "Lee", hue: "hsl(140,55%,45%)", style: "megaman-x", x: 544, y: 532,
      dir: "right", run: false, mic: false, share: false, scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    state.scopeOf.set("me1", new Set(["p1", "p2"]));
    hud.renderDots();
    presenterBridge.setLabel("Maya is sharing their screen");
    presenterBridge.setPresenter({ peerId: "p1", name: "Maya" });
    presenterBridge.show();
    hud.updatePresenterAudience();
    expect(presenterBridge.audienceCount()).toBe(2); // me + Lee (presenter excluded)
    expect(presenterBridge.audienceScope()).toBe("Pod 1");

    // Someone leaves the scope: the audience hint shrinks without a presenter event.
    state.removeParticipant("p2");
    hud.renderDots();
    expect(presenterBridge.audienceCount()).toBe(1);

    // Same mechanism powers the local sharer's preview "Visible to N in <scope>".
    presenterBridge.resetSession();
    state.participantById("p1")!.share = false;
    state.shareLive = true;
    hud.syncSelfCard();
    expect(selfCardBridge.shareAudienceCount()).toBe(1); // Maya can see my share
    expect(selfCardBridge.shareAudienceScope()).toBe("Pod 1");

    state.shareLive = false;
    hud.syncSelfCard();
    expect(selfCardBridge.shareAudienceCount()).toBeNull();
    expect(selfCardBridge.shareAudienceScope()).toBe("");
    selfCardBridge.setShareAudience(null, "");
    presenterBridge.resetSession();
  });
});

describe("audio settings bridge (V1)", () => {
  function makeAudioHud() {
    const { state, hud } = makeHud();
    const toast = vi.fn();
    hud.toast = toast;
    const prefs = {
      pttEnabled: false,
      chimeEnabled: true,
      noiseSuppression: true,
      echoCancellation: true,
      inputDeviceId: "mic1" as string | undefined,
      outputVolume: 0.7,
      peerVolumes: new Map<string, number>(),
      peerMuted: new Set<string>(),
    };
    const media = {
      preferences: prefs,
      mediaState: "active",
      micLevel: vi.fn(() => 0.6),
      listAudioDevices: vi.fn(async () => [
        { deviceId: "mic1", label: "Desk Mic", kind: "audioinput", groupId: "g" },
        { deviceId: "mic2", label: "", kind: "audioinput", groupId: "g" },
      ]),
      selectInputDevice: vi.fn(async (id: string | undefined) => {
        if (id === "bad") return false;
        if (id) prefs.inputDeviceId = id;
        else delete prefs.inputDeviceId;
        return true;
      }),
      setOutputVolume: vi.fn((value: number) => {
        prefs.outputVolume = value;
      }),
      setPushToTalk: vi.fn((enabled: boolean) => {
        prefs.pttEnabled = enabled;
      }),
      setChimeEnabled: vi.fn((enabled: boolean) => {
        prefs.chimeEnabled = enabled;
      }),
      setNoiseSuppression: vi.fn((enabled: boolean) => {
        prefs.noiseSuppression = enabled;
      }),
      setEchoCancellation: vi.fn((enabled: boolean) => {
        prefs.echoCancellation = enabled;
      }),
      setPeerVolume: vi.fn(),
      setPeerMuted: vi.fn(),
      setMic: vi.fn(async (on: boolean) => on),
      closeAll: vi.fn(),
    };
    (hud as unknown as { media: unknown }).media = media;
    return { state, hud, media, prefs, toast };
  }

  test("self-card audio action opens the panel, loads devices, mirrors prefs and polls the meter", async () => {
    vi.useFakeTimers();
    try {
      const { media } = makeAudioHud();
      selfCardBridge.requestAudio();
      expect(audioBridge.open()).toBe(true);
      expect(selfCardBridge.audioExpanded()).toBe(true);
      expect(audioBridge.inputDeviceId()).toBe("mic1");
      expect(audioBridge.outputVolume()).toBe(0.7);
      expect(audioBridge.micState()).toBe("active");
      await Promise.resolve();
      await Promise.resolve();
      expect(audioBridge.devices()).toEqual([
        { deviceId: "mic1", label: "Desk Mic" },
        { deviceId: "mic2", label: "Microphone 2" },
      ]);
      vi.advanceTimersByTime(80);
      expect(media.micLevel).toHaveBeenCalled();
      expect(audioBridge.micLevel()).toBeCloseTo(0.6);

      audioBridge.requestPushToTalk(true);
      expect(media.setPushToTalk).toHaveBeenCalledWith(true);
      expect(audioBridge.pttEnabled()).toBe(true);

      audioBridge.requestOutputVolume(0.4);
      expect(media.setOutputVolume).toHaveBeenCalledWith(0.4);
      expect(audioBridge.outputVolume()).toBe(0.4);

      audioBridge.requestChimeEnabled(false);
      expect(media.setChimeEnabled).toHaveBeenCalledWith(false);
      expect(audioBridge.chimeEnabled()).toBe(false);

      audioBridge.requestNoiseSuppression(false);
      expect(media.setNoiseSuppression).toHaveBeenCalledWith(false);
      expect(audioBridge.noiseSuppression()).toBe(false);
      audioBridge.requestEchoCancellation(false);
      expect(media.setEchoCancellation).toHaveBeenCalledWith(false);
      expect(audioBridge.echoCancellation()).toBe(false);

      audioBridge.requestSelectDevice("mic2");
      await Promise.resolve();
      await Promise.resolve();
      expect(media.selectInputDevice).toHaveBeenCalledWith("mic2");
      expect(audioBridge.inputDeviceId()).toBe("mic2");

      audioBridge.requestSelectDevice("bad");
      await Promise.resolve();
      await Promise.resolve();
      expect(audioBridge.inputDeviceId()).toBe("mic2");

      const polls = media.micLevel.mock.calls.length;
      audioBridge.close();
      expect(audioBridge.open()).toBe(false);
      expect(selfCardBridge.audioExpanded()).toBe(false);
      vi.advanceTimersByTime(240);
      expect(media.micLevel.mock.calls.length).toBe(polls);
    } finally {
      vi.useRealTimers();
    }
  });

  test("mic toggle explains push-to-talk instead of arming an unheld mic", async () => {
    const { state, hud, media, toast } = makeAudioHud();
    state.micLive = false;
    state.participants.get("me1")!.scopeRegion = "pod1";
    hud.toggleMic();
    await Promise.resolve();
    await Promise.resolve();
    expect(media.setMic).toHaveBeenCalledTimes(1); // ptt initially false
    expect(state.micLive).toBe(true);

    media.preferences.pttEnabled = true;
    state.micLive = false;
    hud.toggleMic();
    expect(toast).toHaveBeenCalledWith(
      "Push-to-talk is on — hold Space to talk",
      expect.anything()
    );
    expect(media.setMic).toHaveBeenCalledTimes(1);
  });
});

describe("voice scope UX (V2)", () => {
  function makeVoiceHud() {
    const { state, hud } = makeHud();
    const toast = vi.fn();
    hud.toast = toast;
    const scene = {
      setPeerMedia: vi.fn(),
      setPeerSpeaking: vi.fn(),
      avatarScreenPos: () => ({ x: 0, y: 0 }),
    };
    (hud as unknown as { scene: unknown }).scene = scene;
    const media = {
      micLevel: vi.fn(() => 0.5),
      peerLevels: vi.fn(() => new Map<string, number>([["p1", 0.6]])),
      preferences: {
        pttEnabled: false,
        chimeEnabled: true,
        inputDeviceId: undefined as string | undefined,
        outputVolume: 1,
        peerVolumes: new Map<string, number>(),
        peerMuted: new Set<string>(),
      },
    };
    (hud as unknown as { media: unknown }).media = media;
    state.addParticipant({
      id: "p1",
      name: "Maya",
      hue: "hsl(210,55%,45%)",
      style: "megaman-x",
      x: 150,
      y: 150,
      dir: "right",
      run: false,
      mic: true,
      share: false,
      scope: new Set(),
      scopeRegion: null,
      scopeVersion: 0,
    });
    state.scopeOf.set("me1", new Set(["p1"]));
    state.participants.get("me1")!.scopeRegion = "pod1";
    return { state, hud, toast, scene, media };
  }

  test("publishes the in-voice roster and announces join-muted once per session", () => {
    const { state, hud, toast, media } = makeVoiceHud();
    (hud as unknown as { officeActive: boolean }).officeActive = true;
    hud.renderDots();
    expect(voiceBridge.active()).toBe(true);
    expect(voiceBridge.label()).toBe("In voice with 1");
    expect(voiceBridge.space()).toBe("Pod 1");
    expect(voiceBridge.otherCount()).toBe(1);
    expect(voiceBridge.speakingIds()).toEqual([]);
    const members = voiceBridge.members();
    expect(members).toHaveLength(2);
    expect(members[0]).toMatchObject({
      id: "me1",
      name: "Alex",
      isMe: true,
      micLive: false,
      speaking: false,
    });
    expect(members[1]).toMatchObject({
      id: "p1",
      name: "Maya",
      isMe: false,
      micLive: true,
      speaking: false,
    });
    const notices = toast.mock.calls.filter((call) =>
      String(call[0]).includes("mic starts muted")
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]?.[0]).toBe("Pod 1 voice with 1 — mic starts muted");

    // Repeated render ticks never re-announce; local mic changes update roster.
    hud.renderDots();
    expect(
      toast.mock.calls.filter((call) => String(call[0]).includes("mic starts muted"))
    ).toHaveLength(1);
    state.micLive = true;
    hud.syncSelfCard();
    expect(voiceBridge.members()[0]?.micLive).toBe(true);

    // Leaving the voice scope flips to the clear outside-scope copy.
    state.micLive = false;
    state.scopeOf.set("me1", new Set());
    state.participants.get("me1")!.scopeRegion = null;
    hud.renderDots();
    expect(voiceBridge.active()).toBe(false);
    expect(voiceBridge.label()).toBe("Outside voice area");
    expect(voiceBridge.space()).toBe("");
    expect(voiceBridge.otherCount()).toBe(0);
    expect(voiceBridge.members()).toEqual([]);
    expect(media.micLevel).toBeTruthy();

    // First voice entry outside a region uses the Nearby label.
    (hud as unknown as { voiceJoinAnnounced: boolean }).voiceJoinAnnounced = false;
    state.scopeOf.set("me1", new Set(["p1"]));
    hud.renderDots();
    expect(voiceBridge.active()).toBe(true);
    expect(voiceBridge.label()).toBe("In voice with 1");
    expect(voiceBridge.space()).toBe("Nearby");
    expect(
      toast.mock.calls.some((call) => call[0] === "Nearby voice with 1 — mic starts muted")
    ).toBe(true);
  });

  test("tickSpeaking marks local/remote speaking on scene avatars and roster with hold decay", () => {
    const { state, hud, scene, media } = makeVoiceHud();
    state.micLive = true;
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      (hud as unknown as { tickSpeaking(): void }).tickSpeaking();
      expect(media.micLevel).toHaveBeenCalled();
      expect(media.peerLevels).toHaveBeenCalled();
      expect(scene.setPeerSpeaking).toHaveBeenCalledWith("me1", true);
      expect(scene.setPeerSpeaking).toHaveBeenCalledWith("p1", true);
      expect(voiceBridge.speakingIds()).toEqual(["me1", "p1"]);
      expect(voiceBridge.members().map((m) => m.speaking)).toEqual([true, true]);

      // Quiet inside the hold window: indicator stays (no churn).
      media.micLevel.mockReturnValue(0);
      media.peerLevels.mockReturnValue(new Map());
      scene.setPeerSpeaking.mockClear();
      now.mockReturnValue(1200);
      (hud as unknown as { tickSpeaking(): void }).tickSpeaking();
      expect(scene.setPeerSpeaking).not.toHaveBeenCalled();
      expect(voiceBridge.speakingIds()).toEqual(["me1", "p1"]);

      // Past hold: clears both on avatars and roster.
      now.mockReturnValue(1501);
      (hud as unknown as { tickSpeaking(): void }).tickSpeaking();
      expect(scene.setPeerSpeaking).toHaveBeenCalledWith("me1", false);
      expect(scene.setPeerSpeaking).toHaveBeenCalledWith("p1", false);
      expect(voiceBridge.speakingIds()).toEqual([]);
      expect(voiceBridge.members().map((m) => m.speaking)).toEqual([false, false]);
    } finally {
      now.mockRestore();
    }
  });
});

describe("filing cabinet bridge (Angular-owned cabinet)", () => {
  const ZERO = "".length;
  const ONE = "x".length;
  const TWO = "xx".length;
  const THREE = "xxx".length;

  function makeCabinetHud() {
    const { state, hud } = makeHud();
    const sendKick = vi.fn();
    const sendBan = vi.fn();
    const sendUnban = vi.fn();
    const sendBansRequest = vi.fn();
    const toast = vi.fn();
    hud.toast = toast;
    (hud as unknown as { conn: Record<string, unknown> }).conn = {
      connect: () => {},
      sendKick,
      sendBan,
      sendUnban,
      sendBansRequest,
    };
    state.addParticipant({
      id: "p1", name: "Maya", hue: state.meHue, style: "megaman-x", x: state.meX, y: state.meY,
      dir: "right", run: false, mic: false, share: false, scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    state.addParticipant({
      id: "p2", name: "Sam", hue: state.meHue, style: "megaman-x", x: state.meX, y: state.meY,
      dir: "right", run: false, mic: false, share: false, scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    return { state, hud, sendKick, sendBan, sendUnban, sendBansRequest, toast };
  }

  test("open snapshots people/bans and moderation actions drive WS frames", () => {
    const { state, hud, sendKick, sendBan, sendUnban, sendBansRequest, toast } = makeCabinetHud();
    cabinetBridge.show();
    expect(cabinetBridge.open()).toBe(true);
    expect(cabinetBridge.activeTab()).toBe("people");
    expect(cabinetBridge.people().map((p) => p.name)).toEqual(["Maya", "Sam"]);
    // First open requests bans eagerly so the Banned tab count is fresh without
    // first activating that tab.
    expect(sendBansRequest).toHaveBeenCalledTimes(ONE);

    cabinetBridge.kick({ id: "p1", name: "Maya", hue: "hue" });
    expect(sendKick).toHaveBeenCalledWith("p1");
    expect(toast).toHaveBeenCalledWith("Kicked Maya", "hue");

    cabinetBridge.ban({ id: "p1", name: "Maya", hue: "hue" });
    expect(sendBan).toHaveBeenCalledWith("p1");
    expect(sendBansRequest).toHaveBeenCalledTimes(TWO);
    expect(toast).toHaveBeenCalledWith("Maya filed away", "hue");

    cabinetBridge.selectTab("banned");
    expect(sendBansRequest).toHaveBeenCalledTimes(THREE);
    expect(cabinetBridge.activeTab()).toBe("banned");

    const rows = [
      { username: "maya.account", name: "Maya", hue: "hue", bannedAt: ZERO },
      { username: "sam.account", name: "Sam", hue: "hue", bannedAt: ONE },
    ];
    cabinetBridge.setBans(rows);
    cabinetBridge.unban("maya.account");
    expect(sendUnban).toHaveBeenCalledWith("maya.account");
    expect(sendBansRequest).toHaveBeenCalledTimes(THREE + ONE);

    // Presence changes refresh the open People snapshot in place.
    cabinetBridge.selectTab("people");
    state.addParticipant({
      id: "p3", name: "Lee", hue: state.meHue, style: "megaman-x", x: state.meX, y: state.meY,
      dir: "right", run: false, mic: false, share: false, scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    hud.renderDots();
    expect(cabinetBridge.people().map((p) => p.name)).toEqual(["Maya", "Sam", "Lee"]);
    state.removeParticipant("p2");
    hud.renderDots();
    expect(cabinetBridge.people().map((p) => p.name)).toEqual(["Maya", "Lee"]);

    // Closed-pane bans still land in state and reappear on the next open.
    state.banRows = rows;
    cabinetBridge.close();
    cabinetBridge.show();
    expect(cabinetBridge.people().map((p) => p.name)).toEqual(["Maya", "Lee"]);
    expect(cabinetBridge.bans()).toEqual(rows);
  });

  test("onBans updates the Banned snapshot without switching the active tab", () => {
    const { hud } = makeCabinetHud();
    cabinetBridge.show();
    expect(cabinetBridge.activeTab()).toBe("people");
    const rows = [{ username: "gone.user", name: "Gone", hue: "hue", bannedAt: ONE }];
    hud.onBans(rows);
    expect(cabinetBridge.activeTab()).toBe("people");
    expect(cabinetBridge.bans()).toEqual(rows);

    cabinetBridge.close();
    hud.onBans([]);
    expect(cabinetBridge.bans()).toEqual(rows);
    cabinetBridge.show();
    expect(cabinetBridge.bans()).toEqual([]);
  });
});

describe("avatar menu bridge (Angular-owned avatar menu)", () => {
  const ONE = "x".length;

  function makeAvatarHud() {
    const { state, hud } = makeHud();
    const sendPoke = vi.fn();
    const sendWhisper = vi.fn();
    const toast = vi.fn();
    const peerVolumeMap = new Map<string, number>();
    const peerMutedSet = new Set<string>();
    const prefs = {
      pttEnabled: false,
      chimeEnabled: true,
      inputDeviceId: undefined as string | undefined,
      outputVolume: 1,
      peerVolumes: peerVolumeMap,
      peerMuted: peerMutedSet,
    };
    const setPeerVolume = vi.fn((id: string, value: number) => {
      peerVolumeMap.set(id, value);
    });
    const setPeerMuted = vi.fn((id: string, muted: boolean) => {
      if (muted) peerMutedSet.add(id);
      else peerMutedSet.delete(id);
    });
    hud.toast = toast;
    (hud as unknown as { media: Record<string, unknown> }).media = {
      preferences: prefs,
      setPeerVolume,
      setPeerMuted,
    };
    (hud as unknown as { conn: Record<string, unknown> }).conn = {
      connect: () => {},
      sendPoke,
      sendWhisper,
    };
    state.addParticipant({
      id: "p1", name: "Maya", hue: "hsl(30,55%,45%)", style: "megaman-x",
      x: state.meX, y: state.meY, dir: "right", run: false, mic: false, share: false,
      scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    avatarMenuBridge.resetSession();
    return { state, hud, sendPoke, sendWhisper, toast, prefs, setPeerVolume, setPeerMuted };
  }

  test("per-peer volume/mute controls read saved prefs and update MediaController", () => {
    const { hud, prefs, setPeerVolume, setPeerMuted } = makeAvatarHud();
    prefs.peerVolumes.set("p1", 0.4);
    prefs.peerMuted.add("p1");
    hud.openAvMenu("p1");
    expect(avatarMenuBridge.peerVolume()).toBe(0.4);
    expect(avatarMenuBridge.peerMuted()).toBe(true);
    avatarMenuBridge.requestPeerVolume(0.75);
    expect(setPeerVolume).toHaveBeenCalledWith("p1", 0.75);
    expect(avatarMenuBridge.peerVolume()).toBe(0.75);
    expect(avatarMenuBridge.peerMuted()).toBe(true);
    avatarMenuBridge.requestPeerMute(false);
    expect(setPeerMuted).toHaveBeenCalledWith("p1", false);
    expect(avatarMenuBridge.peerMuted()).toBe(false);
    // Reopening reflects the persisted media preference values.
    hud.openAvMenu("p1");
    expect(avatarMenuBridge.peerVolume()).toBe(0.75);
    expect(avatarMenuBridge.peerMuted()).toBe(false);
    avatarMenuBridge.requestClose();
  });

  test("open targets another participant and Poke/Whisper/close route through the HUD", () => {
    const { state, hud, sendPoke, sendWhisper } = makeAvatarHud();
    hud.openAvMenu("p1");
    expect(avatarMenuBridge.open()).toBe(true);
    expect(avatarMenuBridge.target()).toEqual({
      id: "p1",
      name: "Maya",
      hue: "hsl(30,55%,45%)",
      anchor: { x: 260, y: 220 },
    });

    avatarMenuBridge.requestPoke();
    expect(sendPoke).toHaveBeenCalledTimes(ONE);
    expect(sendPoke).toHaveBeenCalledWith("p1");
    expect(avatarMenuBridge.open()).toBe(false);

    hud.openAvMenu("p1");
    avatarMenuBridge.requestWhisper();
    expect(sendWhisper).not.toHaveBeenCalled();
    expect(avatarMenuBridge.open()).toBe(false);
    expect(state.whisperTo).toBe("p1");
    expect(chatBridge.ledgerOpen()).toBe(true);
    expect(chatBridge.activeTab()).toBe("whisper");
    expect(chatBridge.whisperName()).toBe("Maya");

    hud.openAvMenu("p1");
    avatarMenuBridge.requestClose();
    expect(avatarMenuBridge.open()).toBe(false);
    expect(avatarMenuBridge.target()).toBe(null);
  });

  test("self/unknown targets do not open; closed close requests are no-ops", () => {
    const { state, hud } = makeAvatarHud();
    hud.openAvMenu(state.meId ?? "me1");
    expect(avatarMenuBridge.open()).toBe(false);
    hud.openAvMenu("ghost");
    expect(avatarMenuBridge.open()).toBe(false);
    avatarMenuBridge.requestClose();
    expect(avatarMenuBridge.open()).toBe(false);
    avatarMenuBridge.show({ id: "p1", name: "Maya", hue: "h", anchor: null });
    expect(avatarMenuBridge.open()).toBe(true);
    avatarMenuBridge.resetSession();
    expect(avatarMenuBridge.open()).toBe(false);
    expect(avatarMenuBridge.target()).toBe(null);
  });
});

describe("self-card bridge actions", () => {
  const ONE = "x".length;

  function makeSelfCardHud() {
    const { state, hud } = makeHud();
    const setMic = vi.fn().mockResolvedValue(true);
    const setShare = vi.fn().mockResolvedValue(true);
    const replaceShare = vi.fn().mockResolvedValue(true);
    const setShareAudioMuted = vi.fn(() => true);
    const toggleObjectNames = vi.fn(() => true);
    const runHomeTo = vi.fn(() => true);
    const scene = {
      setPeerMedia: vi.fn(),
      setAvatarHue: vi.fn(),
      setAvatarName: vi.fn(),
      toggleObjectNames,
      runHomeTo,
      avatarScreenPos: () => ({ x: 10, y: 10 }),
    };
    const toast = vi.fn();
    hud.toast = toast;
    (hud as unknown as { scene: unknown }).scene = scene;
    (hud as unknown as { media: unknown }).media = {
      setMic,
      setShare,
      replaceShare,
      setShareAudioMuted,
      shareAudioAvailable: () => true,
      shareAudioMuted: () => false,
    };
    return {
      state,
      hud,
      setMic,
      setShare,
      replaceShare,
      setShareAudioMuted,
      toggleObjectNames,
      runHomeTo,
      scene,
      toast,
    };
  }

  async function flushPromises(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  }

  test("mic/share/home/names actions drive media/scene and update bridge signals", async () => {
    const { state, hud, setMic, setShare, toggleObjectNames, runHomeTo } = makeSelfCardHud();
    hud.enterOffice("Alex", "hsl(210,55%,45%)", false);
    expect(selfCardBridge.officeVisible()).toBe(true);
    expect(selfCardBridge.name()).toBe("Alex");
    expect(selfCardBridge.canTalk()).toBe(true);

    selfCardBridge.requestMic();
    expect(setMic).toHaveBeenCalledWith(true);
    await flushPromises();
    expect(selfCardBridge.micLive()).toBe(true);
    selfCardBridge.requestMic();
    expect(setMic).toHaveBeenLastCalledWith(false);
    await flushPromises();
    expect(selfCardBridge.micLive()).toBe(false);

    selfCardBridge.requestShare();
    expect(setShare).toHaveBeenCalledWith(true);
    await flushPromises();
    expect(selfCardBridge.shareLive()).toBe(true);
    selfCardBridge.requestShare();
    expect(setShare).toHaveBeenLastCalledWith(false);
    await flushPromises();
    expect(selfCardBridge.shareLive()).toBe(false);

    state.home = "pod1";
    state.meX = 500;
    state.meY = 500;
    hud.syncSelfCard();
    expect(selfCardBridge.hasHome()).toBe(true);
    expect(selfCardBridge.homeLabel()).toBe("Pod 1");
    selfCardBridge.requestHome();
    expect(runHomeTo).toHaveBeenCalledTimes(ONE);

    selfCardBridge.requestNames();
    expect(toggleObjectNames).toHaveBeenCalledTimes(ONE);
    expect(selfCardBridge.namesPressed()).toBe(true);
    expect(statusBridge.characterCueVisible()).toBe(true);
    expect(statusBridge.characterCueText()).toContain("Object names on");
  });

  test("screen share Replace calls media.replaceShare without stopping, and starts share when idle", async () => {
    const { state, hud, setShare, replaceShare, toast } = makeSelfCardHud();
    hud.enterOffice("Alex", "hsl(210,55%,45%)", false);
    state.shareLive = true;
    hud.syncSelfCard();
    selfCardBridge.requestReplaceShare();
    expect(replaceShare).toHaveBeenCalledTimes(ONE);
    await flushPromises();
    expect(toast).toHaveBeenCalledWith("Screen share replaced", state.meHue);
    expect(setShare).not.toHaveBeenCalled();

    state.shareLive = false;
    hud.syncSelfCard();
    selfCardBridge.requestReplaceShare();
    expect(setShare).toHaveBeenCalledWith(true);
    await flushPromises();
    expect(selfCardBridge.shareLive()).toBe(true);
  });

  test("S2 share audio: no-audio notice, mute toggle, ended-audio notice and stop cleanup", async () => {
    const { state, hud, setShareAudioMuted, toast } = makeSelfCardHud();
    hud.enterOffice("Alex", "hsl(210,55%,45%)", false);
    state.shareLive = true;
    hud.syncSelfCard();

    hud.onShareAudio(false, false);
    expect(selfCardBridge.shareHasAudio()).toBe(false);
    expect(toast).toHaveBeenLastCalledWith(
      "Sharing video only — no tab or system audio was included",
      expect.anything()
    );
    const noAudioCount = toast.mock.calls.filter(
      ([text]) => String(text) === "Sharing video only — no tab or system audio was included"
    ).length;
    hud.onShareAudio(false, false);
    expect(
      toast.mock.calls.filter(
        ([text]) => String(text) === "Sharing video only — no tab or system audio was included"
      ).length
    ).toBe(noAudioCount); // once per share session

    hud.onShareAudio(true, false);
    expect(selfCardBridge.shareHasAudio()).toBe(true);
    expect(selfCardBridge.shareAudioMuted()).toBe(false);
    selfCardBridge.requestToggleShareAudio();
    expect(setShareAudioMuted).toHaveBeenCalledWith(true);
    await flushPromises();
    expect(selfCardBridge.shareAudioMuted()).toBe(true);
    selfCardBridge.requestToggleShareAudio();
    expect(setShareAudioMuted).toHaveBeenLastCalledWith(false);
    await flushPromises();
    expect(selfCardBridge.shareAudioMuted()).toBe(false);

    // Audio track ended while video continues: explicit notice + unavailable.
    hud.onShareAudio(false, false);
    expect(selfCardBridge.shareHasAudio()).toBe(false);
    expect(toast).toHaveBeenLastCalledWith(
      "Screen audio ended — video is still sharing",
      expect.anything()
    );

    // Share twice: capture with audio then stop; stop must clear UI silently.
    hud.onShareAudio(true, false);
    expect(selfCardBridge.shareHasAudio()).toBe(true);
    state.shareLive = false;
    hud.syncSelfCard();
    expect(selfCardBridge.shareHasAudio()).toBe(false);
    expect(selfCardBridge.shareAudioMuted()).toBe(false);
    const callsBefore = toast.mock.calls.length;
    hud.onShareAudio(false, false);
    expect(toast.mock.calls.length).toBe(callsBefore);
  });

  test("S2 toggleShareAudio refuses when no share audio exists", () => {
    const { state, hud, setShareAudioMuted, toast } = makeSelfCardHud();
    hud.enterOffice("Alex", "hsl(210,55%,45%)", false);
    state.shareLive = true;
    hud.syncSelfCard();
    (hud as unknown as { media: { setShareAudioMuted: () => boolean } }).media.setShareAudioMuted =
      vi.fn(() => false);
    selfCardBridge.requestToggleShareAudio();
    expect(setShareAudioMuted).not.toHaveBeenCalled(); // replaced mock isn't used
    expect(toast).toHaveBeenLastCalledWith(
      "No screen audio is being shared",
      expect.anything()
    );
  });

  test("presenter_taken conflict rolls back the local share and names the current presenter", async () => {
    const { state, hud, setShare, toast } = makeSelfCardHud();
    hud.enterOffice("Alex", "hsl(210,55%,45%)", false);
    state.addParticipant({
      id: "p2", name: "Maya", hue: "hsl(30,55%,45%)", style: "megaman-x", x: 160, y: 160,
      dir: "right", run: false, mic: false, share: true, scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    state.scopeOf.set(state.meId!, new Set(["p2"]));
    selfCardBridge.requestShare();
    expect(setShare).toHaveBeenCalledWith(true);
    await flushPromises();
    expect(state.shareLive).toBe(true);

    hud.onError({ code: "presenter_taken", message: "another presenter is sharing" });
    expect(setShare).toHaveBeenLastCalledWith(false);
    expect(state.shareLive).toBe(false);
    expect(selfCardBridge.shareLive()).toBe(false);
    expect(toast).toHaveBeenLastCalledWith(
      "Maya is already presenting — request to present to be added",
      expect.anything()
    );
    await flushPromises();
    expect(state.shareLive).toBe(false);
  });

  test("account action carries the profile and rename updates the self-card snapshot", () => {
    const { state, hud, scene, toast } = makeSelfCardHud();
    hud.enterOffice("Alex", "hsl(210,55%,45%)", true);
    expect(selfCardBridge.isAdmin()).toBe(true);

    selfCardBridge.requestAccount();
    expect(accountBridge.profile()).toEqual({
      name: "Alex",
      hue: "hsl(210,55%,45%)",
      isAdmin: true,
      email: null,
      emailVerified: false,
      pendingEmail: null,
    });
    accountBridge.close();

    accountBridge.rename({
      name: "Maya R.",
      hue: "hsl(30,55%,45%)",
      isAdmin: false,
    });
    expect(state.meName).toBe("Maya R.");
    expect(state.meHue).toBe("hsl(30,55%,45%)");
    expect(selfCardBridge.name()).toBe("Maya R.");
    expect(selfCardBridge.hue()).toBe("hsl(30,55%,45%)");
    expect(selfCardBridge.isAdmin()).toBe(false);
    expect(scene.setAvatarName).toHaveBeenCalledWith("me1", "Maya R.");
    expect(scene.setAvatarHue).toHaveBeenCalledWith("me1", "hsl(30,55%,45%)");
    expect(toast).toHaveBeenCalledWith("Now known as Maya R.", "hsl(30,55%,45%)");
  });
});

describe("server error toasts", () => {
  test("repeated invalid_move resyncs keep one move-rejected toast instead of stacking", () => {
    toastBridge.resetSession();
    const { hud } = makeHud();
    hud.onError({ code: "invalid_move", message: "move rejected" });
    hud.onError({ code: "invalid_move", message: "move rejected" });
    hud.onError({ code: "invalid_move", message: "move rejected" });
    expect(toastBridge.toasts()).toHaveLength(1);
    expect(toastBridge.toasts()[0]?.text).toBe("move rejected");
    expect(toastBridge.toasts()[0]?.color).toBe(PALETTE.brass);

    // Undeliverable copy now distinguishes self/unknown-handle from generic.
    hud.onError({ code: "undeliverable", message: "cannot whisper yourself" });
    hud.onError({ code: "undeliverable", message: "addressee not connected" });
    expect(toastBridge.toasts().map((toast) => toast.text)).toEqual([
      "move rejected",
      "That's you — pick someone else to whisper to",
      "No colleague with that handle — check the spelling",
    ]);
    toastBridge.resetSession();

    // Other errors are unaffected and still surface normally.
    hud.onError({ code: "other", message: "Something else" });
    expect(toastBridge.toasts().map((toast) => toast.text)).toEqual(["Something else"]);
    toastBridge.resetSession();
  });
});

describe("online roster snapshot", () => {
  test("renderDots publishes each member's region, self flag and stable count", () => {
    statusBridge.resetSession();
    const { state, hud } = makeHud();
    statusBridge.setOfficeVisible(true);
    state.addParticipant({
      id: "p1", username: "maya", name: "Maya", hue: "hsl(210,55%,45%)", style: "megaman-x", x: 150, y: 150,
      dir: "right", run: false, mic: false, share: false, scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    state.addParticipant({
      id: "p2", username: "lee", name: "Lee", hue: "hsl(140,55%,45%)", style: "megaman-x", x: 500, y: 500,
      dir: "right", run: false, mic: false, share: false, scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    hud.renderDots();
    const users = statusBridge.onlineUsers();
    expect(statusBridge.onlineCount()).toBe(3);
    expect(statusBridge.onlineHues()).toEqual(users.map((u) => u.hue));
    expect(users.map((u) => u.name)).toEqual(["Alex", "Lee", "Maya"]);
    expect(users[0]).toMatchObject({ id: "me1", isMe: true, where: "Pod 1" });
    expect(users[1]).toMatchObject({ id: "p2", username: "lee", isMe: false, where: "Open floor" });
    expect(users[2]).toMatchObject({ id: "p1", username: "maya", isMe: false, where: "Pod 1" });

    state.removeParticipant("p2");
    hud.renderDots();
    expect(statusBridge.onlineUsers().map((u) => u.name)).toEqual(["Alex", "Maya"]);
    expect(statusBridge.onlineCount()).toBe(2);

    statusBridge.resetSession();
    expect(statusBridge.onlineUsers()).toEqual([]);
    expect(statusBridge.onlineCount()).toBe(0);
  });

  test("roster whisper requests open the chat ledger on the whisper tab to that member", () => {
    chatBridge.resetSession();
    statusBridge.resetSession();
    const { state } = makeHud();
    state.addParticipant({
      id: "p7", name: "Maya", hue: "hsl(210,55%,45%)", style: "megaman-x", x: 160, y: 160,
      dir: "right", run: false, mic: false, share: false, scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    statusBridge.requestWhisper("p7");
    expect(chatBridge.ledgerOpen()).toBe(true);
    expect(chatBridge.activeTab()).toBe("whisper");
    expect(chatBridge.whisperName()).toBe("Maya");
    expect(state.whisperTo).toBe("p7");
    chatBridge.resetSession();
    statusBridge.resetSession();
  });

  test("directory roster profiles whisper offline colleagues by durable handle and poke live peers", () => {
    chatBridge.resetSession();
    statusBridge.resetSession();
    const { state, hud } = makeHud();
    const sendPoke = vi.fn();
    (hud as unknown as { conn: Record<string, unknown> }).conn = {
      connect: () => {},
      sendPoke,
    };
    state.addParticipant({
      id: "p7", username: "maya", name: "Maya", hue: "hsl(210,55%,45%)", style: "megaman-x", x: 160, y: 160,
      dir: "right", run: false, mic: false, share: false, scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    statusBridge.requestWhisper("p7", "maya");
    expect(chatBridge.whisperHandle()).toBe("maya");
    expect(state.whisperTo).toBe("p7");
    statusBridge.requestPoke("p7");
    expect(sendPoke).toHaveBeenCalledWith("p7");

    // Offline directory row: synthetic `member:<handle>` id falls back to
    // the durable @handle and shows the colleague in chat even before /members
    // is refreshed.
    chatBridge.closeLedger();
    statusBridge.requestWhisper("member:zoe", "zoe");
    expect(chatBridge.ledgerOpen()).toBe(true);
    expect(chatBridge.activeTab()).toBe("whisper");
    expect(chatBridge.whisperHandle()).toBe("zoe");
    expect(state.whisperTo).toBe("zoe");
    chatBridge.resetSession();
    statusBridge.resetSession();
  });
});

describe("private pod lock/knock HUD wiring", () => {
  test("claims drive lock chip/plaque, knock prompts route owner decisions, and guest actions toast", () => {
    statusBridge.resetSession();
    const { state, hud } = makeHud();
    const sendPodLock = vi.fn();
    const sendKnock = vi.fn();
    const sendPodGuest = vi.fn();
    const toast = vi.fn();
    hud.toast = toast;
    (hud as unknown as { conn: Record<string, unknown> }).conn = {
      connect: () => {},
      sendPodLock,
      sendKnock,
      sendPodGuest,
    };

    // Owning pod1 while standing inside shows the lock chip.
    hud.onClaims(
      [{ regionId: "pod1", owner: { name: "Alex", hue: state.meHue }, locked: false, admitted: [] }],
      "pod1"
    );
    expect(state.home).toBe("pod1");
    expect(statusBridge.lockVisible()).toBe(true);
    expect(statusBridge.lockRegion()).toBe("pod1");
    expect(statusBridge.lockLocked()).toBe(false);
    expect(statusBridge.lockLabel()).toBe("Lock pod");

    statusBridge.requestPodLock("pod1", true);
    expect(sendPodLock).toHaveBeenCalledWith("pod1", true);
    hud.onClaims(
      [{ regionId: "pod1", owner: { name: "Alex", hue: state.meHue }, locked: true, admitted: [] }],
      "pod1"
    );
    expect(statusBridge.lockLocked()).toBe(true);
    expect(statusBridge.lockLabel()).toBe("Unlock pod");
    expect(toast).toHaveBeenLastCalledWith("Pod 1 locked — outsiders must knock", state.meHue);
    hud.renderPlaques();
    const pod = overlayBridge.plaques().find((p) => p.id === "pod1");
    expect(pod?.label).toContain("LOCKED");

    statusBridge.requestPodLock("pod1", false);
    expect(sendPodLock).toHaveBeenLastCalledWith("pod1", false);

    // Stepping outside clears the lock chip; the owner isn't prompted to knock
    // on their own pod.
    state.meX = 260;
    state.meY = 150;
    state.isAdmin = false;
    hud.regionSign();
    expect(statusBridge.lockVisible()).toBe(false);
    expect(statusBridge.knockTarget()).toBeNull();
    expect(statusBridge.keeperTarget()).toBeNull();

    // Someone else's locked pod nearby: knock button + pending/result toasts.
    state.home = null;
    state.meUsername = "alex";
    hud.onClaims(
      [{ regionId: "pod1", owner: { name: "Maya", hue: "h" }, locked: true, admitted: [] }],
      null
    );
    expect(statusBridge.knockTarget()).toEqual({
      region: "pod1",
      podName: "Pod 1",
      ownerName: "Maya",
    });
    expect(statusBridge.keeperTarget()).toBeNull();
    statusBridge.requestKnock("pod1");
    expect(sendKnock).toHaveBeenCalledWith("pod1");
    expect(statusBridge.knockPending()).toBe("pod1");
    expect(toast).toHaveBeenLastCalledWith(
      "Knocked on Pod 1 — waiting for the owner",
      state.meHue
    );
    hud.onKnockResult({ region: "pod1", accepted: false, by: "Maya" });
    expect(statusBridge.knockPending()).toBeNull();
    expect(toast).toHaveBeenLastCalledWith(
      "Maya declined your knock on Pod 1",
      PALETTE.brass
    );
    hud.onKnockResult({ region: "pod1", accepted: true, by: "Maya" });
    expect(toast).toHaveBeenLastCalledWith(
      "Maya let you into Pod 1 — head in",
      state.meHue
    );

    // Owner receives a knock prompt and admits/declines by durable handle.
    hud.onPodKnock({
      region: "pod1",
      from: "p9",
      username: "bob",
      name: "Bob",
      hue: "hsl(200,55%,45%)",
    });
    expect(statusBridge.knockRequests()).toEqual([
      {
        region: "pod1",
        podName: "Pod 1",
        username: "bob",
        name: "Bob",
        hue: "hsl(200,55%,45%)",
      },
    ]);
    statusBridge.requestRespondKnock("pod1", "bob", true);
    expect(sendPodGuest).toHaveBeenCalledWith("pod1", "bob", true);
    expect(statusBridge.knockRequests()).toEqual([]);
    expect(toast).toHaveBeenLastCalledWith("Admitted Bob to Pod 1", state.meHue);
    hud.onPodKnock({
      region: "pod1",
      from: "p8",
      username: "zed",
      name: "Zed",
      hue: "h",
    });
    statusBridge.requestRespondKnock("pod1", "zed", false);
    expect(sendPodGuest).toHaveBeenLastCalledWith("pod1", "zed", false);
    expect(toast).toHaveBeenLastCalledWith("Declined Zed for Pod 1", PALETTE.brass);

    // Admitted guests stop seeing the knock affordance.
    hud.onClaims(
      [{ regionId: "pod1", owner: { name: "Maya", hue: "h" }, locked: true, admitted: ["ALEX"] }],
      null
    );
    expect(statusBridge.knockTarget()).toBeNull();

    // Owner's own locked pod publishes admitted guests for the Remove action.
    hud.onClaims(
      [{ regionId: "pod1", owner: { name: "Alex", hue: state.meHue }, locked: true, admitted: ["bob"] }],
      "pod1"
    );
    expect(statusBridge.podGuests()).toEqual([
      { region: "pod1", podName: "Pod 1", username: "bob", name: "bob", hue: state.meHue },
    ]);
    statusBridge.requestRespondKnock("pod1", "bob", false);
    expect(sendPodGuest).toHaveBeenLastCalledWith("pod1", "bob", false);
    expect(toast).toHaveBeenLastCalledWith("Removed bob from Pod 1", PALETTE.brass);
    state.home = null;

    // Keeper (admin) near a locked pod gets a force-unlock action.
    state.isAdmin = true;
    state.meUsername = "root";
    hud.onClaims(
      [{ regionId: "pod1", owner: { name: "Maya", hue: "h" }, locked: true, admitted: [] }],
      null
    );
    expect(statusBridge.keeperTarget()).toEqual({
      region: "pod1",
      podName: "Pod 1",
      ownerName: "Maya",
    });
    statusBridge.requestKeeperUnlock("pod1");
    expect(sendPodLock).toHaveBeenLastCalledWith("pod1", false);
    expect(toast).toHaveBeenLastCalledWith("Unlocked Pod 1 (keeper override)", state.meHue);
    statusBridge.resetSession();
  });

  test("pod error codes map to friendly copy and clear pending knocks", () => {
    statusBridge.resetSession();
    const { hud } = makeHud();
    const toast = vi.fn();
    hud.toast = toast;
    statusBridge.setKnockPending("pod1");
    hud.onError({ code: "not_near_pod", message: "x" });
    expect(statusBridge.knockPending()).toBeNull();
    expect(toast).toHaveBeenLastCalledWith("Move closer to the pod door to knock", PALETTE.brass);
    statusBridge.setKnockPending("pod1");
    hud.onError({ code: "owner_offline", message: "x" });
    expect(statusBridge.knockPending()).toBeNull();
    expect(toast).toHaveBeenLastCalledWith(
      "The pod owner is away — try again later",
      PALETTE.brass
    );
    hud.onError({ code: "pod_locked", message: "x" });
    expect(toast).toHaveBeenLastCalledWith(
      "That pod is locked — knock to ask its owner",
      PALETTE.brass
    );
    hud.onError({ code: "pod_not_owned", message: "x" });
    expect(toast).toHaveBeenLastCalledWith("Only the pod's owner can do that", PALETTE.brass);
    hud.onError({ code: "pod_evicted", message: "x" });
    expect(toast).toHaveBeenLastCalledWith("You were removed from the locked pod", PALETTE.brass);
    hud.onError({ code: "rate_limited", message: "knock" });
    expect(toast).toHaveBeenLastCalledWith(
      "Slow down — try knocking again in a moment",
      PALETTE.brass
    );
  });
});

describe("chat polish HUD wiring", () => {
  function makePolishChatHud() {
    const { state, hud } = makeHud();
    state.meUsername = "alex";
    const sendHistoryRequest = vi.fn();
    const sendChat = vi.fn(
      (_kind: string, _text: string, id?: string, _attachment?: string) => {
        if (typeof id === "string") hud.onChatAck({ id, ts: 1_700_000_000_123 });
      }
    );
    const sendWhisper = vi.fn();
    const sendWhisperGroup = vi.fn();
    const sendChatEdit = vi.fn();
    const sendChatDelete = vi.fn();
    const sendReaction = vi.fn();
    const sendChatSearch = vi.fn();
    const toast = vi.fn();
    hud.toast = toast;
    (hud as unknown as { conn: Record<string, unknown> }).conn = {
      connect: () => {},
      sendChat,
      sendChatEdit,
      sendChatDelete,
      sendReaction,
      sendChatSearch,
      sendHistoryRequest,
      sendWhisper,
      sendWhisperGroup,
    };
    chatBridge.resetSession();
    chatBridge.setOfficeVisible(true);
    chatBridge.openLedger();
    return {
      state,
      hud,
      sendChat,
      sendChatEdit,
      sendChatDelete,
      sendReaction,
      sendChatSearch,
      sendHistoryRequest,
      sendWhisper,
      sendWhisperGroup,
      toast,
    };
  }

  test("edit/delete broadcasts update loaded notes using durable username ownership", () => {
    const { state, hud, sendChatEdit, sendChatDelete } = makePolishChatHud();
    state.meUsername = "alex";
    state.activeThreadKey = "dm:alex:otheralex";
    chatBridge.selectTab("whisper");
    chatBridge.selectThread("dm:alex:otheralex");
    hud.onDmHistoryPage({
      threadKey: "dm:alex:otheralex",
      members: ["alex", "otheralex"],
      items: [
        {
          kind: "everyone",
          id: "own-1",
          ts: 1_700_000_000_100,
          name: "Alex",
          hue: state.meHue,
          text: "mine",
          username: "alex",
          edited_ts: 0,
        },
        {
          kind: "everyone",
          id: "other-1",
          ts: 1_700_000_000_200,
          name: "Alex",
          hue: "hsl(30,55%,45%)",
          text: "not mine",
          username: "otheralex",
        },
      ],
      hasMore: false,
      nextBeforeTs: 0,
      nextBeforeSeq: 0,
    });
    const views = chatBridge.notes();
    expect(views.find((n) => n.id === "own-1")?.me).toBe(true);
    expect(views.find((n) => n.id === "other-1")?.me).toBe(false);

    chatBridge.requestEditMessage("own-1", "  fixed typo  ");
    expect(sendChatEdit).toHaveBeenCalledWith("own-1", "fixed typo");
    sendChatEdit.mockClear();
    chatBridge.requestEditMessage("other-1", "hijack");
    expect(sendChatEdit).not.toHaveBeenCalled();

    hud.onChatEdit({ id: "own-1", text: "mine again", edited_ts: 1_700_000_000_300 });
    expect(chatBridge.notes().find((n) => n.id === "own-1")).toMatchObject({
      text: "mine again",
      editedTs: 1_700_000_000_300,
    });
    hud.onChatEdit({ id: "other-1", text: "hey @Alex", edited_ts: 1_700_000_000_400 });
    expect(state.findChatNote("other-1")?.mentionsMe).toBe(true);

    chatBridge.requestDeleteMessage("other-1");
    expect(sendChatDelete).not.toHaveBeenCalled();
    chatBridge.requestDeleteMessage("own-1");
    expect(sendChatDelete).toHaveBeenCalledWith("own-1");

    hud.onChatDelete("own-1");
    expect(state.findChatNote("own-1")).toBeUndefined();
    expect(chatBridge.notes().some((n) => n.id === "own-1")).toBe(false);
    chatBridge.resetSession();
  });

  test("reaction broadcasts fold server counts/mine into loaded and search notes", () => {
    const { state, hud, sendReaction } = makePolishChatHud();
    hud.onChat(chatNoteTest("m1", "Maya", "hello"));

    chatBridge.requestReaction("m1", "👍", true);
    expect(sendReaction).toHaveBeenCalledWith("m1", "👍", true);

    // Self reaction echo marks mine=true; another viewer's add keeps mine but
    // updates the authoritative count; duplicate broadcast is idempotent.
    hud.onReaction({ target: "m1", emoji: "👍", add: true, from: "me1", count: 1 });
    expect(chatBridge.notes()[0]?.reactions).toEqual([{ emoji: "👍", count: 1, mine: true }]);
    hud.onReaction({ target: "p2", emoji: "👍", add: true, from: "p2", count: 2 });
    hud.onReaction({ target: "m1", emoji: "👍", add: true, from: "p2", count: 2 });
    expect(state.findChatNote("m1")?.reactions).toEqual([{ emoji: "👍", count: 2, mine: true }]);
    hud.onReaction({ target: "m1", emoji: "🎉", add: true, from: "p2", count: 1 });
    expect(chatBridge.notes()[0]?.reactions).toEqual([
      { emoji: "👍", count: 2, mine: true },
      { emoji: "🎉", count: 1, mine: false },
    ]);

    // Toggle off clears mine + removes when count hits 0.
    chatBridge.requestReaction("m1", "👍", false);
    expect(sendReaction).toHaveBeenLastCalledWith("m1", "👍", false);
    hud.onReaction({ target: "m1", emoji: "👍", add: false, from: "me1", count: 0 });
    expect(chatBridge.notes()[0]?.reactions).toEqual([
      { emoji: "🎉", count: 1, mine: false },
    ]);

    // Invalid emoji in a broadcast is ignored; unknown target is a no-op.
    hud.onReaction({ target: "m1", emoji: "🦄", add: true, from: "p2", count: 9 });
    expect(chatBridge.notes()[0]?.reactions).toEqual([
      { emoji: "🎉", count: 1, mine: false },
    ]);
    hud.onReaction({ target: "missing", emoji: "👍", add: true, from: "p2", count: 1 });
    chatBridge.resetSession();
  });

  test("search round-trips retained DM results, guards stale/tab responses, and filters local tabs", () => {
    const { state, hud, sendChatSearch } = makePolishChatHud();
    state.meUsername = "alex";
    state.activeThreadKey = "dm:alex:maya";
    chatBridge.selectTab("whisper");
    chatBridge.selectThread("dm:alex:maya");
    chatBridge.openSearch();
    chatBridge.setSearchQuery("hello");
    chatBridge.requestSearch("hello");
    expect(sendChatSearch).toHaveBeenCalledWith("everyone", "hello", { threadKey: "dm:alex:maya" });
    expect(chatBridge.searchLoading()).toBe(true);

    hud.onChatSearchResults({
      channel: "everyone",
      room: "dm:alex:maya",
      threadKey: "dm:alex:maya",
      query: "hello",
      truncated: true,
      items: [
        {
          kind: "everyone",
          id: "m-old",
          ts: 1_700_000_000_050,
          name: "Maya",
          hue: "hsl(30,55%,45%)",
          text: "hello older",
          username: "maya",
          edited_ts: 1_700_000_000_060,
          reactions: [
            { emoji: "👍", count: 2, mine: true },
            { emoji: "🦄", count: 9, mine: true },
          ],
          attachment: { id: "a_1234567890", mime: "image/png", width: 120, height: 80 },
        },
      ],
    });
    expect(chatBridge.searchLoading()).toBe(false);
    expect(chatBridge.searchTruncated()).toBe(true);
    const results = chatBridge.searchResults();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      id: "m-old",
      text: "hello older",
      username: "maya",
      me: false,
      editedTs: 1_700_000_000_060,
      reactions: [{ emoji: "👍", count: 2, mine: true }],
      attachment: { id: "a_1234567890", mime: "image/png", width: 120, height: 80 },
    });
    // Search hits are not silently merged into the live channel ledger.
    expect(state.findChatNote("m-old")).toBeUndefined();

    // Stale response (query no longer matches) is ignored.
    chatBridge.setSearchQuery("different");
    hud.onChatSearchResults({
      channel: "everyone",
      room: "",
      query: "hello",
      truncated: false,
      items: [{ kind: "everyone", id: "stale", ts: 1, name: "Old", hue: "h", text: "hello stale" }],
    });
    expect(chatBridge.searchResults().map((n) => n.id)).toEqual(["m-old"]);

    // Wrong tab/channel response is ignored too.
    chatBridge.setSearchQuery("hello");
    chatBridge.selectTab("region");
    hud.onChatSearchResults({
      channel: "everyone",
      room: "",
      query: "hello",
      truncated: false,
      items: [{ kind: "everyone", id: "wrong-tab", ts: 1, name: "Old", hue: "h", text: "hello" }],
    });
    expect(chatBridge.searchOpen()).toBe(false);
    expect(chatBridge.searchResults()).toEqual([]);

    // Nearby search runs locally over loaded notes (no server frame).
    state.pushChat({
      id: "n-1",
      ts: 1,
      status: "sent",
      kind: "nearby",
      me: false,
      who: "Sam",
      hue: "h",
      text: "anyone around?",
    });
    state.pushChat({
      id: "n-2",
      ts: 2,
      status: "sent",
      kind: "nearby",
      me: false,
      who: "Maya",
      hue: "h",
      text: "hello there",
    });
    sendChatSearch.mockClear();
    chatBridge.selectTab("nearby");
    chatBridge.openSearch();
    chatBridge.setSearchQuery("hello");
    chatBridge.requestSearch("hello");
    expect(sendChatSearch).not.toHaveBeenCalled();
    expect(chatBridge.searchResults().map((n) => n.id)).toEqual(["n-2"]);
    expect(chatBridge.searchResults()[0]?.me).toBe(false);

    // Region search is client-side over loaded RAM session notes; no server
    // chat-search request is sent, and any spoofed region response is ignored.
    state.meX = POD.x + 1;
    state.meY = POD.y + 1;
    hud.regionSign();
    state.pushChat({
      id: "r-old",
      ts: 10,
      status: "sent",
      kind: "region",
      room: "pod1",
      me: false,
      who: "Maya",
      hue: "h",
      text: "pod note",
      username: "maya",
    });
    chatBridge.selectTab("region");
    chatBridge.openSearch();
    chatBridge.setSearchQuery("pod");
    chatBridge.requestSearch("pod");
    expect(sendChatSearch).not.toHaveBeenCalled();
    expect(chatBridge.searchResults().map((n) => n.id)).toEqual(["r-old"]);
    hud.onChatSearchResults({
      channel: "region",
      room: "pod1",
      query: "pod",
      truncated: false,
      items: [{ kind: "region", id: "wrong-room", ts: 11, name: "Maya", hue: "h", text: "pod other" }],
    });
    expect(chatBridge.searchResults().map((n) => n.id)).toEqual(["r-old"]);

    // Reaction broadcast patches a search-only hit too.
    hud.onReaction({ target: "r-old", emoji: "🎉", add: true, from: "me1", count: 1 });
    expect(chatBridge.searchResults()[0]?.reactions).toEqual([
      { emoji: "🎉", count: 1, mine: true },
    ]);
    chatBridge.resetSession();
  });

  test("image attachments can accompany Here (ephemeral) and DM sends and retry the same id", () => {
    const { state, hud, sendChat, sendWhisper } = makePolishChatHud();
    state.meUsername = "alex";
    state.scopeOf.set("me1", new Set(["p2"]));
    const att = { id: "a_1234567890", mime: "image/png" as const, width: 640, height: 480 };
    chatBridge.sendMessage("", att);
    const note = state.chat.nearby[0]!;
    expect(note).toMatchObject({ me: true, text: "", attachment: att, status: "sent" });
    expect(sendChat).toHaveBeenCalledWith("nearby", "", note.id, "a_1234567890", "");

    sendChat.mockClear();
    chatBridge.sendMessage("plain");
    expect(sendChat).toHaveBeenCalledWith("nearby", "plain", expect.any(String), "", "");

    sendChat.mockImplementationOnce(() => {});
    chatBridge.sendMessage("caption", att);
    const pendingNote = state.chat.nearby.at(-1)!;
    hud.onError({ code: "rate_limited", message: "chat", id: pendingNote.id });
    sendChat.mockClear();
    chatBridge.requestRetryMessage(pendingNote.id);
    expect(sendChat).toHaveBeenCalledWith("nearby", "caption", pendingNote.id, "a_1234567890", "");

    // Open DM thread attaches persistently.
    sendWhisper.mockClear();
    chatBridge.selectTab("whisper");
    state.whisperTo = "maya";
    state.activeThreadKey = "dm:alex:maya";
    chatBridge.setWhisper("Maya");
    chatBridge.sendMessage("pic", att);
    expect(sendWhisper).toHaveBeenCalledWith("maya", "pic", expect.any(String), {
      replyTo: "",
      attachment: "a_1234567890",
    });
    chatBridge.resetSession();
  });

  test("error codes surface friendly toasts without failing settled notes", () => {
    const { hud, toast } = makePolishChatHud();
    hud.onError({ code: "unknown_target", message: "message not found", id: "m-old" });
    expect(toast).toHaveBeenLastCalledWith("That note is no longer here", expect.any(String));
    hud.onError({
      code: "forbidden",
      message: "only the author can change this note",
      id: "m-old",
    });
    expect(toast).toHaveBeenLastCalledWith(
      "Only the author can change that note",
      expect.any(String)
    );
    hud.onError({ code: "reaction_limit", message: "full" });
    expect(toast).toHaveBeenLastCalledWith(
      "That note has all its reactions used",
      expect.any(String)
    );
    hud.onError({ code: "attachment_unavailable", message: "x" });
    expect(toast).toHaveBeenLastCalledWith(
      "Images are unavailable in this channel",
      expect.any(String)
    );
    hud.onError({ code: "rate_limited", message: "reaction" });
    expect(toast).toHaveBeenLastCalledWith(
      "Slow down — try again in a moment",
      expect.any(String)
    );
    chatBridge.resetSession();
  });
});

function chatNoteTest(id: string, who: string, text: string): ChatNote {
  return {
    id,
    ts: 1_700_000_000_000,
    status: "sent",
    kind: "nearby",
    me: false,
    who,
    hue: "hsl(30,55%,45%)",
    text,
  };
}

describe("listen-only stage UX and speaker queue", () => {
  function makeStageHud() {
    const { state, hud } = makeHud();
    const toast = vi.fn();
    hud.toast = toast;
    const scene = {
      setPeerMedia: vi.fn(),
      setPeerSpeaking: vi.fn(),
      avatarScreenPos: () => ({ x: 0, y: 0 }),
    };
    (hud as unknown as { scene: unknown }).scene = scene;
    const media = {
      micLevel: vi.fn(() => 0.5),
      peerLevels: vi.fn(() => new Map<string, number>([["p1", 0.6]])),
      preferences: {
        pttEnabled: false,
        chimeEnabled: true,
        noiseSuppression: true,
        echoCancellation: true,
        outputVolume: 1,
        peerVolumes: new Map<string, number>(),
        peerMuted: new Set<string>(),
      },
      setMic: vi.fn(async (on: boolean) => on),
      setShare: vi.fn(async () => true),
      setNoiseSuppression: vi.fn(),
      setEchoCancellation: vi.fn(),
      forceMute: vi.fn(),
    };
    (hud as unknown as { media: unknown }).media = media;
    const sendStage = vi.fn();
    (hud as unknown as { conn: unknown }).conn = {
      connect: () => {},
      sendStage,
      sendChat: vi.fn(),
      sendWhisper: vi.fn(),
      sendWhisperGroup: vi.fn(),
      sendHistoryRequest: vi.fn(),
      isLive: () => true,
    };
    voiceBridge.resetSession();
    voiceBridge.setOfficeVisible(true);
    for (const [id, name, hue, mic] of [
      ["p1", "Maya", "hsl(210,55%,45%)", true],
      ["p2", "Lee", "hsl(140,55%,45%)", false],
      ["p3", "Sam", "hsl(20,55%,45%)", false],
    ] as const) {
      state.addParticipant({
        id,
        name,
        hue,
        style: "megaman-x",
        x: 130 + state.participants.size * 4,
        y: 140,
        dir: "right",
        run: false,
        mic,
        share: false,
        scope: new Set(),
        scopeRegion: "pod1",
        scopeVersion: 0,
      });
    }
    state.participants.get("me1")!.scopeRegion = "pod1";
    state.scopeOf.set("me1", new Set());
    return { state, hud, toast, scene, media, sendStage };
  }

  test("listener stage snapshot publishes speakers, queue and listening count; raise goes to the wire", () => {
    const { state, hud, toast, sendStage } = makeStageHud();
    state.meVoiceRole = "listener";
    state.meListenOnly = true;
    state.stage = {
      region: "pod1",
      active: true,
      speakers: ["p1", "p2"],
      queue: ["p3"],
      maxSpeakers: 3,
    };
    (hud as unknown as { officeActive: boolean }).officeActive = true;
    (hud as unknown as { voiceSpeaking: Set<string> }).voiceSpeaking = new Set(["p1"]);
    hud.syncSelfCard();

    expect(voiceBridge.active()).toBe(true);
    expect(voiceBridge.label()).toBe("Listening to stage");
    expect(voiceBridge.space()).toBe("Pod 1");
    expect(voiceBridge.ownRole()).toBe("listener");
    expect(voiceBridge.listenOnly()).toBe(true);
    expect(selfCardBridge.canTalk()).toBe(false);
    const stage = voiceBridge.stage();
    expect(stage).toMatchObject({
      active: true,
      region: "pod1",
      maxSpeakers: 3,
      listeningCount: 2, // me + queued Sam (3 speakers + 2 listeners = 5 occupants)
    });
    expect(stage?.speakers.map((p) => p.name)).toEqual(["Maya", "Lee"]);
    expect(stage?.speakers[0]).toMatchObject({
      id: "p1",
      isMe: false,
      micLive: true,
      speaking: true,
    });
    expect(stage?.queue).toHaveLength(1);
    expect(stage?.queue[0]).toMatchObject({ id: "p3", name: "Sam", isMe: false });

    // Announce the listen-only stage once per stage episode, not per tick.
    const stageNotices = toast.mock.calls.filter((call) =>
      String(call[0]).includes("listen-only")
    );
    expect(stageNotices).toHaveLength(1);
    expect(stageNotices[0]?.[0]).toBe("Pod 1 is listen-only — raise your hand to speak");
    hud.syncSelfCard();
    expect(
      toast.mock.calls.filter((call) => String(call[0]).includes("listen-only"))
    ).toHaveLength(1);

    voiceBridge.requestStageAction("raise");
    expect(sendStage).toHaveBeenCalledWith("raise");
    voiceBridge.requestStageAction("cancel");
    expect(sendStage).toHaveBeenLastCalledWith("cancel");
  });

  test("speaker promotion unlocks the mic; stage dissolve returns to active voice", () => {
    const { state, hud } = makeStageHud();
    state.meVoiceRole = "speaker";
    state.meListenOnly = false;
    state.stage = {
      region: "pod1",
      active: true,
      speakers: ["me1", "p1", "p2"],
      queue: [],
      maxSpeakers: 3,
    };
    state.scopeOf.set("me1", new Set(["p1", "p2"]));
    hud.syncSelfCard();
    expect(voiceBridge.label()).toBe("On stage");
    expect(voiceBridge.ownRole()).toBe("speaker");
    expect(voiceBridge.listenOnly()).toBe(false);
    expect(selfCardBridge.canTalk()).toBe(true);
    expect(voiceBridge.stage()?.speakers[0]?.isMe).toBe(true);
    expect(voiceBridge.stage()?.listeningCount).toBe(1); // queued Sam only

    // Dissolving the stage drops the snapshot and returns the normal roster.
    state.stage = null;
    state.meVoiceRole = "active";
    state.scopeOf.set("me1", new Set(["p1"]));
    hud.syncSelfCard();
    expect(voiceBridge.stage()).toBeNull();
    expect(voiceBridge.ownRole()).toBe("active");
    expect(voiceBridge.label()).toBe("In voice with 1");
    expect(selfCardBridge.canTalk()).toBe(true);
    voiceBridge.resetSession();
  });
});

describe("presenter depth: share requests, multi-presenter stage, quality, viewer names", () => {
  function makePresenterDepthHud() {
    const { state, hud } = makeHud();
    const toast = vi.fn();
    hud.toast = toast;
    const sendShareRequest = vi.fn();
    const sendMediaState = vi.fn();
    (hud as unknown as { conn: unknown }).conn = {
      connect: () => {},
      sendShareRequest,
      sendMediaState,
      sendChat: vi.fn(),
      sendWhisper: vi.fn(),
      sendWhisperGroup: vi.fn(),
      sendHistoryRequest: vi.fn(),
      isLive: () => true,
    };
    const media = {
      preferences: {
        pttEnabled: false,
        chimeEnabled: true,
        noiseSuppression: true,
        echoCancellation: true,
        shareQuality: "balanced",
        outputVolume: 1,
        peerVolumes: new Map<string, number>(),
        peerMuted: new Set<string>(),
      },
      mediaState: "muted",
      setMic: vi.fn(async (on: boolean) => on),
      setShare: vi.fn(async (on: boolean) => on),
      replaceShare: vi.fn(async () => true),
      setShareAudioMuted: vi.fn(() => true),
      shareAudioAvailable: () => false,
      shareAudioMuted: () => false,
      setShareQuality: vi.fn((quality: string) => {
        media.preferences.shareQuality = quality;
      }),
      selectPresenter: vi.fn(),
      forceMute: vi.fn(),
      closeAll: vi.fn(),
    };
    (hud as unknown as { media: unknown }).media = media;
    selfCardBridge.resetSession();
    selfCardBridge.setOfficeVisible(true);
    presenterBridge.resetSession();
    state.addParticipant({
      id: "p1",
      username: "maya",
      name: "Maya",
      hue: "hsl(30,55%,45%)",
      style: "megaman-x",
      x: 160,
      y: 160,
      dir: "right",
      run: false,
      mic: false,
      share: true,
      scope: new Set(),
      scopeRegion: "pod1",
      scopeVersion: 0,
    });
    state.addParticipant({
      id: "p2",
      username: "lee",
      name: "Lee",
      hue: "hsl(140,55%,45%)",
      style: "megaman-x",
      x: 170,
      y: 160,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      scope: new Set(),
      scopeRegion: "pod1",
      scopeVersion: 0,
    });
    state.scopeOf.set("me1", new Set(["p1", "p2"]));
    state.participants.get("me1")!.scopeRegion = "pod1";
    return { state, hud, toast, sendShareRequest, sendMediaState, media };
  }

  const flush = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };

  test("a share click while someone presents asks the presenter; approval gates the next click", async () => {
    const { state, hud, toast, sendShareRequest, media } = makePresenterDepthHud();
    hud.toggleShare();
    expect(sendShareRequest).toHaveBeenCalledWith("request");
    expect(media.setShare).not.toHaveBeenCalled();
    expect(selfCardBridge.shareRequestPending()).toBe(true);
    expect(toast).toHaveBeenLastCalledWith("Asked the presenter to let you share", expect.any(String));

    // Second click while pending doesn't spam the wire.
    hud.toggleShare();
    expect(sendShareRequest).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenLastCalledWith(
      "Waiting for the presenter to approve your request",
      expect.anything()
    );

    // Server approval flips the pending strip into an approved notice; the
    // next Share click starts capture directly.
    hud.onShareEvent({ kind: "approved", requester: "me1" });
    expect(selfCardBridge.shareRequestPending()).toBe(false);
    expect(selfCardBridge.shareRequestApproved()).toBe(true);
    expect(toast).toHaveBeenLastCalledWith(
      "Approved to present — click Share to start",
      expect.any(String)
    );
    hud.toggleShare();
    expect(media.setShare).toHaveBeenCalledWith(true);
    await flush();
    expect(state.shareLive).toBe(true);
    expect(selfCardBridge.shareRequestApproved()).toBe(false);
    expect(selfCardBridge.shareRequestPending()).toBe(false);

    // Denial clears pending/approved and explains.
    state.shareLive = false;
    hud.onShareEvent({ kind: "approved", requester: "me1" });
    expect(selfCardBridge.shareRequestApproved()).toBe(true);
    hud.onShareEvent({ kind: "denied", requester: "me1" });
    expect(selfCardBridge.shareRequestPending()).toBe(false);
    expect(selfCardBridge.shareRequestApproved()).toBe(false);
    expect(toast).toHaveBeenLastCalledWith(
      "Your screen-share request was declined",
      expect.any(String)
    );

    // Withdrawing an outbound request sends cancel.
    selfCardBridge.setShareRequestPending(true);
    selfCardBridge.requestCancelShareRequest();
    expect(sendShareRequest).toHaveBeenLastCalledWith("cancel");
    expect(selfCardBridge.shareRequestPending()).toBe(false);
    expect(toast).toHaveBeenLastCalledWith("Presenter request withdrawn", expect.any(String));
  });

  test("incoming prompts show only while presenting; Allow/Decline respond and close", async () => {
    const { state, hud, toast, sendShareRequest, media } = makePresenterDepthHud();
    // Not presenting: defensive prompt event is ignored.
    hud.onShareEvent({ kind: "prompt", requester: "p2", name: "Lee", hue: "h" });
    expect(selfCardBridge.shareRequests()).toEqual([]);

    state.shareLive = true;
    hud.onShareEvent({ kind: "prompt", requester: "p2", name: "Lee", hue: "hsl(140,55%,45%)" });
    expect(selfCardBridge.shareRequests()).toEqual([
      { id: "p2", name: "Lee", hue: "hsl(140,55%,45%)" },
    ]);
    expect(toast).toHaveBeenLastCalledWith("Lee asks to present", "hsl(140,55%,45%)");
    // Duplicate prompt dedupes.
    hud.onShareEvent({ kind: "prompt", requester: "p2", name: "Lee", hue: "hsl(140,55%,45%)" });
    expect(selfCardBridge.shareRequests()).toHaveLength(1);

    selfCardBridge.requestRespondShareRequest("p2", true);
    expect(sendShareRequest).toHaveBeenCalledWith("approve", "p2");
    expect(selfCardBridge.shareRequests()).toEqual([]);
    expect(toast).toHaveBeenLastCalledWith("Allowed Lee to present", expect.any(String));

    hud.onShareEvent({ kind: "prompt", requester: "p2", name: "Lee", hue: "h" });
    hud.onShareEvent({ kind: "closed", requester: "p2" });
    expect(selfCardBridge.shareRequests()).toEqual([]);

    hud.onShareEvent({ kind: "prompt", requester: "p2", name: "Lee", hue: "h" });
    selfCardBridge.requestRespondShareRequest("p2", false);
    expect(sendShareRequest).toHaveBeenLastCalledWith("deny", "p2");
    expect(toast).toHaveBeenLastCalledWith("Declined Lee's request", expect.any(String));

    // Lost presenter right triggers rollback when the server rejects share.
    media.setShare.mockClear();
    hud.onError({ code: "presenter_limit", message: "full" });
    expect(media.setShare).toHaveBeenLastCalledWith(false);
    expect(toast).toHaveBeenLastCalledWith(
      "Only one person can present at once — someone needs to stop sharing",
      expect.anything()
    );
  });

  test("share-quality presets persist through media, source audience lists names and stream switching delegates", async () => {
    const { state, hud, toast, media } = makePresenterDepthHud();
    hud.syncSelfCard();
    expect(selfCardBridge.shareQuality()).toBe("balanced");
    selfCardBridge.requestShareQuality("sharp");
    expect(media.setShareQuality).toHaveBeenCalledWith("sharp");
    expect(selfCardBridge.shareQuality()).toBe("sharp");
    expect(toast).toHaveBeenLastCalledWith(
      "Screen-share quality: Sharp",
      expect.any(String)
    );
    hud.syncSelfCard();
    expect(selfCardBridge.shareQuality()).toBe("sharp");

    // Stage presenter audience + named viewers (me + Lee watching Maya).
    presenterBridge.setLabel("Maya is sharing their screen");
    presenterBridge.setPresenter({ peerId: "p1", name: "Maya" });
    presenterBridge.show();
    hud.updatePresenterAudience();
    expect(presenterBridge.audienceCount()).toBe(2);
    expect(presenterBridge.audienceScope()).toBe("Pod 1");
    expect(presenterBridge.viewers()).toEqual(["Alex", "Lee"]);

    // Presenter switcher selection forwards through the media transport.
    presenterBridge.requestSelectPresenter("p2");
    expect(media.selectPresenter).toHaveBeenCalledWith("p2");

    // Local sharp preview audience list names other scope peers.
    presenterBridge.resetSession();
    state.shareLive = true;
    hud.syncSelfCard();
    expect(selfCardBridge.shareAudienceCount()).toBe(2);
    expect(selfCardBridge.shareAudienceNames()).toEqual(["Maya", "Lee"]);
    state.shareLive = false;
    hud.syncSelfCard();
    expect(selfCardBridge.shareAudienceNames()).toEqual([]);
    selfCardBridge.resetSession();
  });
});

describe("moderation depth: roles, mute/timeout, room moderation HUD wiring", () => {
  test("roles drive moderator gear, role labels, cabinet authority and actions", () => {
    statusBridge.resetSession();
    cabinetBridge.resetSession();
    selfCardBridge.resetSession();
    const { state, hud } = makeHud();
    state.meUsername = "alex";
    const toast = vi.fn();
    hud.toast = toast;
    const sendRoleAction = vi.fn();
    const sendModAction = vi.fn();
    const sendBansRequest = vi.fn();
    (hud as unknown as { conn: Record<string, unknown> }).conn = {
      connect: () => {},
      sendRoleAction,
      sendModAction,
      sendBansRequest,
    };
    state.addParticipant({
      id: "p2",
      username: "bob",
      name: "Bob",
      hue: "hsl(140,55%,45%)",
      style: "megaman-x",
      x: 160,
      y: 160,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      muted: true,
      timedOut: true,
      scope: new Set(),
      scopeRegion: null,
      scopeVersion: 0,
    });

    // Promoted live: state + gear + self-card role reflect it.
    hud.onRoles([{ username: "alex", name: "Alex", hue: state.meHue }]);
    expect(state.isModerator).toBe(true);
    expect(state.moderators).toEqual([{ username: "alex", name: "Alex", hue: state.meHue }]);
    expect(statusBridge.gearVisible()).toBe(true);
    expect(selfCardBridge.isModerator()).toBe(true);
    expect(toast).toHaveBeenLastCalledWith("You're now a moderator", state.meHue);

    // Opening the cabinet snapshots moderator role + per-person sanction flags.
    cabinetBridge.show();
    expect(cabinetBridge.keeper()).toBe(false);
    expect(cabinetBridge.moderator()).toBe(true);
    expect(cabinetBridge.canModerate()).toBe(true);
    const bob = cabinetBridge.people().find((p) => p.username === "bob");
    expect(bob).toMatchObject({ username: "bob", muted: true, timedOut: true, isModerator: false });

    // Moderator actions route mod-action frames and copy toasts.
    cabinetBridge.mute(bob!, false);
    expect(sendModAction).toHaveBeenLastCalledWith("unmute", "bob");
    expect(toast).toHaveBeenLastCalledWith("Unmuted Bob", bob!.hue);
    cabinetBridge.timeout(bob!, 300);
    expect(sendModAction).toHaveBeenLastCalledWith("timeout", "bob", { durationS: 300 });
    expect(toast).toHaveBeenLastCalledWith("Bob timed out for 5 minutes", bob!.hue);
    cabinetBridge.timeout(bob!, 3600);
    expect(sendModAction).toHaveBeenLastCalledWith("timeout", "bob", { durationS: 3600 });
    expect(toast).toHaveBeenLastCalledWith("Bob timed out for 1 hour", bob!.hue);
    cabinetBridge.clearTimeout(bob!);
    expect(sendModAction).toHaveBeenLastCalledWith("untimeout", "bob");
    expect(toast).toHaveBeenLastCalledWith("Bob's timeout cleared", bob!.hue);

    // Co-moderators cannot grant roles; keepers can.
    cabinetBridge.setRoleAction(bob!, true);
    expect(sendRoleAction).not.toHaveBeenCalled();
    state.isAdmin = true;
    cabinetBridge.setRoleAction(bob!, true);
    cabinetBridge.setRoleAction(bob!, false);
    expect(sendRoleAction).toHaveBeenCalledWith("grant", "bob");
    expect(sendRoleAction).toHaveBeenCalledWith("revoke", "bob");
    expect(toast).toHaveBeenLastCalledWith("Bob is no longer a moderator", bob!.hue);

    // Live demotion clears gear + closes the cabinet with a notice.
    state.isAdmin = false;
    hud.onRoles([]);
    expect(state.isModerator).toBe(false);
    expect(statusBridge.gearVisible()).toBe(false);
    expect(selfCardBridge.isModerator()).toBe(false);
    expect(cabinetBridge.open()).toBe(false);
    expect(toast).toHaveBeenLastCalledWith("Moderator role removed", PALETTE.brass);

    // Role rows also flow through renderDots tag resolution when cabinet is open.
    state.isModerator = true;
    hud.onRoles([{ username: "alex", name: "Alex", hue: state.meHue }]);
    hud.renderDots();
    state.moderators.push({ username: "bob", name: "Bob", hue: "h" });
    cabinetBridge.show();
    expect(cabinetBridge.people().find((p) => p.username === "bob")?.isModerator).toBe(true);
    cabinetBridge.resetSession();
    statusBridge.resetSession();
    selfCardBridge.resetSession();
  });

  test("moderation state locks media/chat, forces capture off, and unlocks on expiry", () => {
    statusBridge.resetSession();
    selfCardBridge.resetSession();
    chatBridge.resetSession();
    const { state, hud } = makeHud();
    const toast = vi.fn();
    hud.toast = toast;
    const setMic = vi.fn().mockResolvedValue(true);
    const setShare = vi.fn().mockResolvedValue(true);
    const forceMute = vi.fn();
    (hud as unknown as { media: Record<string, unknown> }).media = {
      setMic,
      setShare,
      forceMute,
      preferences: {},
    };
    state.meUsername = "alex";

    // Server mute locks mic/share but leaves text chat available.
    hud.onModerationState({ muted: true, timeoutMs: 0, roomTimeouts: [] });
    expect(state.meMuted).toBe(true);
    expect(state.meTimedOut).toBe(false);
    expect(selfCardBridge.moderationMuted()).toBe(true);
    expect(selfCardBridge.moderated()).toBe(true);
    expect(chatBridge.moderationBlocked()).toBe(false);
    expect(state.participantById("me1")?.muted).toBe(true);
    expect(toast).toHaveBeenLastCalledWith(
      "You've been server-muted — mic and share are locked",
      PALETTE.brass
    );
    hud.toggleMic();
    expect(setMic).not.toHaveBeenCalled();
    expect(toast).toHaveBeenLastCalledWith(
      "Server-muted — microphone is locked",
      PALETTE.brass
    );

    // Timeout adds chat + media locks; live capture is force-stopped.
    state.micLive = true;
    state.shareLive = true;
    hud.onModerationState({
      muted: true,
      timeoutMs: 30_000,
      roomTimeouts: [{ region: "pod1", timeoutMs: 300_000 }],
    });
    expect(state.meTimedOut).toBe(true);
    expect(state.meRoomTimeouts).toEqual([{ region: "pod1", timeoutMs: 300_000 }]);
    expect(selfCardBridge.moderationTimedOut()).toBe(true);
    expect(chatBridge.moderationBlocked()).toBe(true);
    expect(chatBridge.sendBlocked()).toBe(true);
    expect(chatBridge.sendPausedReason()).toContain("Timed out");
    expect(forceMute).toHaveBeenCalledTimes(1);
    expect(state.micLive).toBe(false);
    expect(state.shareLive).toBe(false);
    expect(toast).toHaveBeenLastCalledWith(
      "You've been timed out — chat and media are locked",
      PALETTE.brass
    );
    hud.toggleShare();
    expect(setShare).not.toHaveBeenCalled();
    expect(toast).toHaveBeenLastCalledWith(
      "Timed out — screen share is locked",
      PALETTE.brass
    );

    // Server error copy for moderation denials / pod room timeout.
    const chatChannel = (hud as unknown as { chatChannel: { send: () => void } }).chatChannel;
    const timedToast = vi.fn();
    toast.mockImplementation(() => {});
    void chatChannel;
    hud.toast = timedToast;
    hud.onError({ code: "timed_out", message: "timed out — try again in 20s" });
    expect(timedToast).toHaveBeenLastCalledWith(
      "You're timed out — wait for it to end",
      PALETTE.brass
    );
    hud.onError({ code: "muted", message: "you are server-muted — mic and share are locked" });
    expect(timedToast).toHaveBeenLastCalledWith(
      "You're server-muted — mic and share are locked",
      PALETTE.brass
    );
    hud.onError({ code: "room_timeout", message: "blocked" });
    expect(timedToast).toHaveBeenLastCalledWith(
      "That pod is temporarily off-limits — try again later",
      PALETTE.brass
    );

    // Mute lifts while timeout ends: chat unlocks, toasts announce both.
    hud.toast = toast;
    hud.onModerationState({ muted: false, timeoutMs: 0, roomTimeouts: [] });
    expect(state.meMuted).toBe(false);
    expect(state.meTimedOut).toBe(false);
    expect(selfCardBridge.moderationMuted()).toBe(false);
    expect(chatBridge.moderationBlocked()).toBe(false);
    expect(chatBridge.sendBlocked()).toBe(false);
    expect(toast).toHaveBeenCalledWith("Your server mute was lifted", state.meHue);
    expect(toast).toHaveBeenLastCalledWith("Your timeout has ended", state.meHue);
    selfCardBridge.resetSession();
    chatBridge.resetSession();
  });

  test("claimed-pod occupants show a Remove 5m control that routes room_timeout", () => {
    statusBridge.resetSession();
    cabinetBridge.resetSession();
    const { state, hud } = makeHud();
    state.meName = "Alex";
    state.meUsername = "alex";
    const toast = vi.fn();
    hud.toast = toast;
    const sendModAction = vi.fn();
    (hud as unknown as { conn: Record<string, unknown> }).conn = {
      connect: () => {},
      sendModAction,
      sendBansRequest: vi.fn(),
    };
    state.addParticipant({
      id: "p2",
      username: "bob",
      name: "Bob",
      hue: "hsl(140,55%,45%)",
      style: "megaman-x",
      x: 150,
      y: 150,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      scope: new Set(),
      scopeRegion: null,
      scopeVersion: 0,
    });
    // Claiming pod1 while standing inside surfaces pod occupants (self excluded).
    hud.onClaims(
      [{ regionId: "pod1", owner: { name: "Alex", hue: state.meHue }, locked: false, admitted: [] }],
      "pod1"
    );
    expect(state.home).toBe("pod1");
    expect(statusBridge.podOccupants()).toEqual([
      { region: "pod1", podName: "Pod 1", username: "bob", name: "Bob", hue: "hsl(140,55%,45%)" },
    ]);
    statusBridge.requestRoomTimeout("pod1", "bob");
    expect(sendModAction).toHaveBeenCalledWith("room_timeout", "bob", {
      durationS: 300,
      region: "pod1",
    });
    expect(toast).toHaveBeenLastCalledWith(
      "Removed Bob from Pod 1 for 5 minutes",
      state.meHue
    );

    // Stepping outside clears the owner occupant panel.
    state.meX = 260;
    state.meY = 150;
    hud.regionSign();
    expect(statusBridge.podOccupants()).toEqual([]);
    statusBridge.resetSession();
    cabinetBridge.resetSession();
  });
});

describe("HUD wiring: share state resets, hand-over, truthful stage, scope errors", () => {
  function setupController() {
    const { state, hud } = makeHud();
    const toast = vi.fn();
    hud.toast = toast;
    const forceMute = vi.fn();
    const setShare = vi.fn(async (on: boolean) => on);
    const setMovementPinned = vi.fn();
    (hud as unknown as { media: unknown }).media = {
      preferences: {},
      setShare,
      setMic: vi.fn(async () => true),
      forceMute,
      closeAll: vi.fn(),
    };
    (hud as unknown as { scene: unknown }).scene = {
      setPeerMedia: vi.fn(),
      setAvatarHue: vi.fn(),
      setAvatarName: vi.fn(),
      setMovementPinned,
    };
    return { state, hud, toast, setShare, forceMute, setMovementPinned };
  }

  test("resetTransientShareUi clears pending/approved/requests/pin and unpins the scene", async () => {
    const { state, hud, setMovementPinned } = setupController();
    state.shareLive = true;
    selfCardBridge.setShareRequestPending(true);
    selfCardBridge.setShareRequestApproved(true);
    selfCardBridge.setShareRequests([{ id: "p2", name: "Maya", hue: "h" }]);
    selfCardBridge.setShareStartPopoverOpen(true);
    selfCardBridge.setSharePreviewCollapsed(true);
    selfCardBridge.setSharePinMovement(true);
    hud.syncSelfCard();
    expect(selfCardBridge.shareAudiencePreviewCount()).not.toBeNull();

    hud.resetTransientShareUi();
    expect(selfCardBridge.shareRequestPending()).toBe(false);
    expect(selfCardBridge.shareRequestApproved()).toBe(false);
    expect(selfCardBridge.shareRequests()).toEqual([]);
    expect(selfCardBridge.shareStartPopoverOpen()).toBe(false);
    expect(selfCardBridge.sharePreviewCollapsed()).toBe(false);
    expect(selfCardBridge.sharePinMovement()).toBe(false);
    expect(selfCardBridge.shareGrantExpiresAt()).toBeNull();
    expect(selfCardBridge.shareGrantSecondsLeft()).toBeNull();
    expect(setMovementPinned).toHaveBeenCalledWith(false);
  });

  test("Option B handed_over stops the previous presenter capture and explains", async () => {
    const { state, hud, toast, setShare } = setupController();
    state.shareLive = true;
    hud.onShareEvent({ kind: "handed_over", requester: "p2", name: "Bob", hue: "h" });
    expect(state.shareLive).toBe(false);
    expect(setShare).toHaveBeenCalledWith(false);
    expect(toast).toHaveBeenCalledWith("Handed screen share over to Bob", state.meHue);
    expect(selfCardBridge.shareRequestPending()).toBe(false);
    expect(selfCardBridge.shareRequestApproved()).toBe(false);
    expect(selfCardBridge.shareRequests()).toEqual([]);
  });

  test("not_in_scope error force-mutes local media and clears cards", () => {
    const { state, hud, forceMute } = setupController();
    state.micLive = true;
    state.shareLive = true;
    selfCardBridge.setShareRequestPending(true);
    hud.onError({ code: "not_in_scope", message: "Listen-only stage — mic and share are off" });
    expect(forceMute).toHaveBeenCalledTimes(1);
    expect(state.micLive).toBe(false);
    expect(state.shareLive).toBe(false);
    expect(selfCardBridge.shareRequestPending()).toBe(false);
  });

  test("listed status hole: pin movement handler refuses outside a live share and toggles inside", () => {
    const { state, setMovementPinned } = setupController();
    state.shareLive = false;
    selfCardBridge.requestSetSharePinMovement(true);
    expect(selfCardBridge.sharePinMovement()).toBe(false);
    expect(setMovementPinned).not.toHaveBeenCalledWith(true);
    expect(setMovementPinned).toHaveBeenLastCalledWith(false);
    // canTalk requires in-region/scope; me at POD.x+1, POD.y+1 inside pod1
    state.shareLive = true;
    selfCardBridge.requestSetSharePinMovement(true);
    expect(selfCardBridge.sharePinMovement()).toBe(true);
    expect(setMovementPinned).toHaveBeenLastCalledWith(true);
  });

  test("truthful large-room stage audience separates speaker WebRTC peers from chat-only listeners", () => {
    const { state, hud } = makeHud();
    const add = (id: string, name: string, share = false) =>
      state.addParticipant({
        id, name, hue: "h", style: "megaman-x", x: 150, y: 150, dir: "right",
        run: false, mic: false, share, scope: new Set(), scopeRegion: "pod1", scopeVersion: 0,
      });
    add("p1", "Maya", true);
    add("p3", "Lee");
    for (let i = 0; i < 9; i++) add(`l${i}`, `Listener ${i}`);
    state.meX = 150;
    state.meY = 150;
    state.participantById("me1")!.scopeRegion = "pod1";
    state.scopeOf.set("me1", new Set(["p1", "p3"]));
    state.meVoiceRole = "speaker";
    state.stage = {
      region: "pod1",
      active: true,
      speakers: ["p1", "me1", "p3"],
      queue: [],
      maxSpeakers: 3,
    };

    // Local sharer preview (speaker): only 2 speaker peers can actually see
    // video; 9 listeners are chat-only.
    state.shareLive = true;
    hud.syncSelfCard();
    expect(selfCardBridge.shareAudienceDetail()).toBe(
      "Visible to 2 on stage · 9 listening (chat only)"
    );
    expect(selfCardBridge.shareAudienceCount()).toBe(2);
    expect(selfCardBridge.shareAudienceNames()).toEqual(["Maya", "Lee"]);
    expect(selfCardBridge.activePresenterName()).toBe("Maya");

    // Remote presenter stage: truthful detail replaces "Visible to N in...".
    state.shareLive = false;
    presenterBridge.resetSession();
    presenterBridge.setPresenter({ peerId: "p1", name: "Maya" });
    presenterBridge.show();
    hud.updatePresenterAudience();
    expect(presenterBridge.audienceDetail()).toBe(
      "Visible to 2 on stage · 9 listening (chat only)"
    );
    expect(presenterBridge.audienceCount()).toBe(2);
    expect(presenterBridge.viewers()).toEqual(["Alex", "Lee"]);
    presenterBridge.resetSession();
  });

  test("presenter_taken names the actual scoped presenter, not an incoming requester", () => {
    const { state, hud, toast } = setupController();
    state.addParticipant({
      id: "p2", name: "Real Holder", hue: "h", style: "megaman-x", x: 150, y: 150,
      dir: "right", run: false, mic: false, share: true, scope: new Set(),
      scopeRegion: null, scopeVersion: 0,
    });
    // No scope relation -> not in scope; fall back to presenter stage name.
    presenterBridge.resetSession();
    presenterBridge.setPresenter({ peerId: "p2", name: "Real Holder" });
    selfCardBridge.setShareRequests([{ id: "p3", name: "Requester", hue: "h" }]);
    hud.onError({ code: "presenter_taken", message: "conflict" });
    expect(toast).toHaveBeenLastCalledWith(
      "Real Holder is already presenting — request to present to be added",
      PALETTE.brass
    );
    presenterBridge.resetSession();
  });
});
