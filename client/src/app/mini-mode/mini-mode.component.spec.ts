import { ApplicationRef } from "@angular/core";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUDIO_BRIDGE, AudioBridge } from "../audio-bridge";
import { CHAT_BRIDGE, ChatBridge } from "../chat-bridge";
import { SELF_CARD_BRIDGE, SelfCardBridge } from "../self-card-bridge";
import { STATUS_BRIDGE, StatusBridge } from "../status-bridge";
import { VOICE_BRIDGE, VoiceBridge } from "../voice-bridge";
import { MINI_MODE_BRIDGE, MiniModeBridge } from "./mini-mode-bridge";
import { MiniModeComponent } from "./mini-mode.component";

describe("MiniModeComponent", () => {
  let fixture: ComponentFixture<MiniModeComponent>;
  let mini: MiniModeBridge;
  let voice: VoiceBridge;
  let status: StatusBridge;
  let self: SelfCardBridge;
  let chat: ChatBridge;
  let audio: AudioBridge;
  let handlers: {
    stage: string[];
    pttDown: number;
    pttUp: number;
    mic: number;
    share: number;
    presence: Array<[string, string]>;
    close: number;
    poke: string[];
    whisper: string[];
    peerMuted: Array<[string, boolean]>;
  };

  async function settle(): Promise<void> {
    TestBed.inject(ApplicationRef).tick();
    await fixture.whenStable();
  }

  function root(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function q(selector: string): HTMLElement {
    const el = root().querySelector(selector) as HTMLElement | null;
    if (!el) throw new Error(`missing ${selector}`);
    return el;
  }

  function btn(id: string): HTMLButtonElement {
    return q(`#${id}`) as HTMLButtonElement;
  }

  beforeEach(async () => {
    mini = new MiniModeBridge();
    mini.setSupported(true);
    mini.setOpen(true);
    voice = new VoiceBridge();
    status = new StatusBridge();
    self = new SelfCardBridge();
    chat = new ChatBridge();
    audio = new AudioBridge();
    handlers = {
      stage: [],
      pttDown: 0,
      pttUp: 0,
      mic: 0,
      share: 0,
      presence: [],
      close: 0,
      poke: [],
      whisper: [],
      peerMuted: [],
    };
    voice.register({
      stageAction: (action) => handlers.stage.push(action),
      pokePeer: (id) => handlers.poke.push(id),
      whisperPeer: (id) => handlers.whisper.push(id),
      setPeerMuted: (id, muted) => {
        handlers.peerMuted.push([id, muted]);
        voice.setPeerPlayback(id, 1, muted);
      },
    });
    self.register({
      mic: () => {
        handlers.mic++;
      },
      share: () => {
        handlers.share++;
      },
      pttDown: () => {
        handlers.pttDown++;
      },
      pttUp: () => {
        handlers.pttUp++;
      },
    });
    status.register({
      setPresence: (statusValue, text) => handlers.presence.push([statusValue, text]),
    });
    mini.register({
      requestClose: () => {
        handlers.close++;
      },
      requestOpen: () => {},
    });
    status.setOfficeVisible(true);
    status.setRegion("West Lounge");
    status.setOccupancy(4, 5);
    status.setConnection({ phase: "live", attempt: 0 });
    status.setSelfPresence("online", "");
    self.setOfficeVisible(true);
    self.setProfile("Mia", "hsl(30,55%,45%)", false, false, false);
    self.setUsername("mia");
    self.setMediaState(true, false, false);
    voice.setSnapshot({
      active: true,
      label: "In voice with 1",
      space: "West Lounge",
      otherCount: 1,
      members: [
        {
          id: "me",
          name: "Mia",
          hue: "hsl(30,55%,45%)",
          isMe: true,
          micLive: false,
          speaking: false,
        },
        {
          id: "p2",
          name: "Ben",
          hue: "hsl(200,55%,45%)",
          isMe: false,
          micLive: true,
          speaking: true,
        },
      ],
      speakingIds: ["p2"],
      ownRole: "active",
      listenOnly: false,
      stage: null,
    });
    await TestBed.configureTestingModule({
      imports: [MiniModeComponent],
      providers: [
        { provide: MINI_MODE_BRIDGE, useValue: mini },
        { provide: VOICE_BRIDGE, useValue: voice },
        { provide: STATUS_BRIDGE, useValue: status },
        { provide: SELF_CARD_BRIDGE, useValue: self },
        { provide: CHAT_BRIDGE, useValue: chat },
        { provide: AUDIO_BRIDGE, useValue: audio },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(MiniModeComponent);
    TestBed.inject(ApplicationRef).tick();
    await fixture.whenStable();
  });

  afterEach(() => {
    fixture.destroy();
    TestBed.resetTestingModule();
  });

  it("renders header, compact voice roster + speaking, counts-only chat and focuses mic", async () => {
    chat.tabUnread.set({ everyone: 0, nearby: 1, region: 2, whisper: 3 });
    chat.markMentionUnread();
    await settle();
    const rootEl = root().querySelector(".mini-mode-root") as HTMLElement;
    expect(rootEl.getAttribute("role")).toBe("region");
    expect(rootEl.getAttribute("aria-label")).toBe("vOffice mini mode");
    expect(q("#miniRegion").textContent).toContain("West Lounge");
    expect(q("#miniRegion").textContent).toContain("4/5 here");
    expect(q("#miniVoiceList").textContent).toContain("Mia (you)");
    expect(q("#miniVoiceList").textContent).toContain("Ben");
    expect(root().querySelector(".mini-member.speaking .mini-name")?.textContent).toContain("Ben");
    expect(q("#miniUnreadTotal").textContent?.trim()).toBe("Chat: 6 unread");
    expect(q("#miniHereUnread").textContent?.trim()).toBe("Here 3");
    expect(q("#miniMessagesUnread").textContent?.trim()).toBe("Messages 3");
    expect(q("#miniMention").textContent?.trim()).toBe("@mention");
    expect(q("#miniStatus").textContent).toContain("Online");
    // Initial focus lands on the mic control (enabled when in voice).
    expect(document.activeElement?.id).toBe("miniMicBtn");
    // No message-body previews exist in mini mode chrome.
    expect(root().querySelector("[data-message-preview]")).toBeNull();
    expect(q("#miniVoiceHeading").textContent).toContain("In voice · West Lounge");
    expect(q("#miniVoiceChip").textContent?.trim()).toBe("In voice");
    expect(root().querySelector(".mini-member .mini-avatar-disc")?.textContent?.trim()).toBe("M");
  });

  it("shows at-a-glance availability for self and nearby voice members", async () => {
    status.setSelfPresence("away", "Lunch");
    status.setOnline(
      2,
      ["hsl(30,55%,45%)", "hsl(200,55%,45%)"],
      [
        {
          id: "me",
          name: "Mia",
          hue: "hsl(30,55%,45%)",
          isMe: true,
          where: "West Lounge",
          status: "away",
          statusText: "Lunch",
        },
        {
          id: "p2",
          name: "Ben",
          hue: "hsl(200,55%,45%)",
          isMe: false,
          where: "West Lounge",
          status: "busy",
        },
      ]
    );
    await settle();
    const cards = [...root().querySelectorAll<HTMLButtonElement>(".mini-member")];
    const me = cards.find((card) => card.dataset["memberId"] === "me")!;
    const ben = cards.find((card) => card.dataset["memberId"] === "p2")!;
    expect(me.getAttribute("aria-disabled")).toBe("true");
    expect(me.getAttribute("tabindex")).toBe("-1");
    expect(me.getAttribute("data-presence")).toBe("away");
    expect(ben.getAttribute("data-presence")).toBe("busy");
    expect(ben.getAttribute("aria-label")).toContain("Busy");
    expect(ben.getAttribute("aria-label")).toContain("mic on, speaking");
    expect(ben.getAttribute("aria-expanded")).toBe("false");
    expect(ben.getAttribute("title")).toBe("Ben — Busy");
  });

  it("offers Poke, Whisper and Mute for a nearby member without leaving mini controls", async () => {
    const findBen = (): HTMLButtonElement =>
      [...root().querySelectorAll<HTMLButtonElement>(".mini-member")].find(
        (card) => card.dataset["memberId"] === "p2"
      )!;
    findBen().click();
    await settle();
    expect(findBen().getAttribute("aria-expanded")).toBe("true");
    expect(findBen().getAttribute("aria-controls")).toBe("miniMemberActions");
    const actions = q("#miniMemberActions");
    expect(actions.getAttribute("role")).toBe("group");
    expect(actions.getAttribute("aria-label")).toBe("Actions for Ben");
    expect(root().querySelector(".mini-console")).toBeNull();
    expect(btn("miniMemberPoke").getAttribute("aria-label")).toBe("Poke Ben");
    expect(btn("miniMemberWhisper").getAttribute("aria-label")).toContain(
      "opens a private chat in the main vOffice window"
    );
    expect(document.activeElement?.id).toBe("miniMemberPoke");

    btn("miniMemberMute").click();
    await settle();
    expect(handlers.peerMuted.at(-1)).toEqual(["p2", true]);
    expect(btn("miniMemberMute").getAttribute("aria-pressed")).toBe("true");
    expect(btn("miniMemberMute").textContent?.trim()).toBe("Unmute");
    btn("miniMemberMute").click();
    await settle();
    expect(handlers.peerMuted.at(-1)).toEqual(["p2", false]);

    btn("miniMemberPoke").click();
    await settle();
    expect(handlers.poke).toEqual(["p2"]);
    expect(q("#miniLive").textContent).toBe("Poked Ben");
    expect(root().querySelector("#miniMemberActions")).toBeNull();
    expect(findBen().getAttribute("aria-expanded")).toBe("false");

    findBen().click();
    await settle();
    const keydown = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    q("#miniMemberPoke").dispatchEvent(keydown);
    await settle();
    expect(root().querySelector("#miniMemberActions")).toBeNull();
    expect(document.activeElement).toBe(findBen());

    findBen().click();
    await settle();
    btn("miniMemberWhisper").click();
    await settle();
    expect(handlers.whisper).toEqual(["p2"]);
    expect(handlers.close).toBe(1);
    expect(root().querySelector("#miniMemberActions")).toBeNull();
  });

  it("toggles mic, status and DND through existing bridge handlers", async () => {
    btn("miniMicBtn").click();
    expect(handlers.mic).toBe(1);
    self.setMediaState(true, true, false);
    await settle();
    expect(btn("miniMicBtn").getAttribute("aria-pressed")).toBe("true");
    expect(btn("miniMicBtn").textContent).toContain("Mute");

    const select = q("#miniStatus") as HTMLSelectElement;
    select.value = "away";
    select.dispatchEvent(new Event("change"));
    expect(handlers.presence.at(-1)).toEqual(["away", ""]);
    btn("miniDnd").click();
    expect(handlers.presence.at(-1)).toEqual(["dnd", ""]);
    status.setSelfPresence("dnd", "Heads down");
    await settle();
    expect(btn("miniDnd").getAttribute("aria-pressed")).toBe("true");
    expect(q("#miniStatusNote").textContent).toContain("Do not disturb · Heads down");
    btn("miniDnd").click();
    expect(handlers.presence.at(-1)).toEqual(["online", "Heads down"]);
  });

  it("shows listen-only stage queue controls reusing raise/cancel/yield actions", async () => {
    voice.setSnapshot({
      active: true,
      label: "Listening to stage",
      space: "Large 1",
      otherCount: 3,
      members: [
        {
          id: "me",
          name: "Mia",
          hue: "hsl(30,55%,45%)",
          isMe: true,
          micLive: false,
          speaking: false,
        },
      ],
      speakingIds: [],
      ownRole: "listener",
      listenOnly: true,
      stage: {
        active: true,
        region: "large1",
        speakers: [
          { id: "s1", name: "Maya", hue: "#111", isMe: false, micLive: true, speaking: true },
        ],
        queue: [
          { id: "q1", name: "Lee", hue: "#222", isMe: false, micLive: false, speaking: false },
        ],
        maxSpeakers: 3,
        listeningCount: 2,
      },
    });
    self.setMediaState(false, false, false);
    await settle();
    expect(btn("miniMicBtn").disabled).toBe(true);
    expect(btn("miniMicBtn").textContent).toContain("Locked");
    expect(q("#miniStageSpeakers").textContent).toContain("Maya");
    expect(q("#miniVoiceChip").textContent?.trim()).toBe("Stage");
    btn("miniRaiseHand").click();
    expect(handlers.stage.at(-1)).toBe("raise");

    voice.ownRole.set("listener");
    voice.stage.update((s) =>
      s ? { ...s, queue: s.queue.map((p) => ({ ...p, isMe: true })) } : s
    );
    await settle();
    expect(q("#miniQueuePos").textContent).toContain("#1 in queue");
    btn("miniCancelHand").click();
    expect(handlers.stage.at(-1)).toBe("cancel");

    voice.ownRole.set("speaker");
    voice.listenOnly.set(false);
    await settle();
    expect(q("#miniVoiceChip").textContent?.trim()).toBe("On stage");
    btn("miniYield").click();
    expect(handlers.stage.at(-1)).toBe("yield");
  });

  it("collapses to private Sharing state while sharing (hides names and chat counts)", async () => {
    self.setMediaState(true, false, true);
    self.setShareAudience(3, "West Lounge", ["Ben", "Ana", "Lee"]);
    await settle();
    expect(q("#miniSharing").textContent).toContain("Sharing · 3 watching");
    expect(q("#miniSharing").textContent).toContain("Names and chat are hidden while you share");
    expect(q("#miniSharing").textContent).not.toContain("Ben");
    expect(root().querySelector("#miniVoiceList")).toBeNull();
    expect(root().querySelector("#miniUnreadTotal")).toBeNull();
    expect(root().querySelector("#miniStatus")).toBeNull();
    expect(root().textContent).not.toContain("Ana");
    btn("miniStopShare").click();
    expect(handlers.share).toBe(1);
  });

  it("handles outside voice, reconnecting/offline states and reduced controls", async () => {
    voice.setSnapshot({
      active: false,
      label: "Outside voice area",
      space: "",
      otherCount: 0,
      members: [],
      speakingIds: [],
      ownRole: "active",
      listenOnly: false,
      stage: null,
    });
    self.setMediaState(false, false, false);
    await settle();
    expect(q("#miniOutside").textContent).toContain("Outside voice area");
    expect(q("#miniOutside").textContent).toContain(
      "Move near someone in the office to start talking."
    );
    expect(q("#miniOutside .mini-empty-title").textContent?.trim()).toBe("Outside voice area");
    expect(q("#miniVoiceChip").textContent?.trim()).toBe("Outside voice");
    expect(btn("miniMicBtn").disabled).toBe(true);
    expect(root().querySelector("#miniPttHint")).toBeNull();

    status.setConnection({ phase: "reconnecting", attempt: 2 });
    await settle();
    expect(q("#miniConnection").textContent).toContain("Reconnecting (2)");
    for (const el of [btn("miniMicBtn"), q("#miniStatus") as HTMLSelectElement, btn("miniDnd")]) {
      expect(el.disabled).toBe(true);
    }
    status.setConnection({ phase: "offline", attempt: 3 });
    await settle();
    expect(q("#miniConnection").textContent).toContain("Offline");
  });

  it("announces mic changes and new mentions once via one polite live region", async () => {
    const live = q("#miniLive");
    expect(live.getAttribute("aria-live")).toBe("polite");
    expect(live.textContent).toBe("");
    self.setMediaState(true, true, false);
    await settle();
    expect(live.textContent).toBe("Microphone on");
    self.setMediaState(true, false, false);
    await settle();
    expect(live.textContent).toBe("Microphone muted");
    // Speaking changes never announce.
    voice.setSnapshot({
      active: true,
      label: "In voice",
      space: "West Lounge",
      otherCount: 0,
      members: [{ id: "p2", name: "Ben", hue: "#000", isMe: false, micLive: true, speaking: true }],
      speakingIds: ["p2"],
      ownRole: "active",
      listenOnly: false,
      stage: null,
    });
    await settle();
    expect(live.textContent).toBe("Microphone muted");
    chat.markMentionUnread();
    await settle();
    expect(live.textContent).toBe("New mention");
    expect(root().querySelectorAll('[aria-live="polite"]').length).toBe(1);
  });

  it("renders Hold Space PTT hint only when PTT is enabled and available", async () => {
    audio.setPreferences({
      inputDeviceId: undefined,
      outputVolume: 1,
      pttEnabled: true,
      chimeEnabled: true,
    });
    await settle();
    expect(q("#miniPttHint").textContent).toContain("Hold Space");
  });
});
