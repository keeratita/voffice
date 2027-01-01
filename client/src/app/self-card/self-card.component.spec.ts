import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hslToHex } from "../../colors";
import { mediaShortcutAriaLabels, mediaShortcutLabels } from "../media-shortcuts";
import { CHAT_BRIDGE, ChatBridge } from "../chat-bridge";
import { SELF_CARD_BRIDGE, SelfCardBridge } from "../self-card-bridge";
import { VOICE_BRIDGE, VoiceBridge, type VoiceMemberView } from "../voice-bridge";
import { SelfCardComponent } from "./self-card.component";

const ZERO = "".length;
const ONE = "x".length;
const TWO = "xx".length;
const FIVE = "xxxxx".length;
const SHORTCUTS = mediaShortcutLabels();
const SHORTCUT_ARIA = mediaShortcutAriaLabels();

describe("SelfCardComponent (Angular signal self-card)", () => {
  let fixture: ComponentFixture<SelfCardComponent>;
  let bridge: SelfCardBridge;
  let voice: VoiceBridge;
  let chat: ChatBridge;
  const stageActions: string[] = [];
  const shareQualities: string[] = [];
  const shareResponses: Array<[string, boolean]> = [];
  let shareCancels = ZERO;
  const sharePins: boolean[] = [];
  const calls = {
    mic: ZERO,
    share: ZERO,
    home: ZERO,
    customizer: ZERO,
    account: ZERO,
    names: ZERO,
    audio: ZERO,
    replace: ZERO,
    toggleShareAudio: ZERO,
  };

  beforeEach(async () => {
    bridge = new SelfCardBridge();
    voice = new VoiceBridge();
    chat = new ChatBridge();
    chat.setOfficeVisible(true);
    voice.setOfficeVisible(true);
    stageActions.length = ZERO;
    shareQualities.length = ZERO;
    shareResponses.length = ZERO;
    shareCancels = ZERO;
    sharePins.length = ZERO;
    voice.register({
      stageAction: (action) => {
        stageActions.push(action);
      },
    });
    calls.mic = ZERO;
    calls.share = ZERO;
    calls.home = ZERO;
    calls.customizer = ZERO;
    calls.account = ZERO;
    calls.names = ZERO;
    calls.audio = ZERO;
    calls.replace = ZERO;
    calls.toggleShareAudio = ZERO;
    bridge.register({
      mic: () => {
        calls.mic++;
      },
      share: () => {
        calls.share++;
      },
      home: () => {
        calls.home++;
      },
      customizer: () => {
        calls.customizer++;
      },
      account: () => {
        calls.account++;
      },
      names: () => {
        calls.names++;
      },
      audio: () => {
        calls.audio++;
      },
      replaceShare: () => {
        calls.replace++;
      },
      toggleShareAudio: () => {
        calls.toggleShareAudio++;
      },
      setShareQuality: (quality) => {
        shareQualities.push(quality);
        bridge.setShareQuality(quality);
      },
      respondShareRequest: (id, approve) => {
        shareResponses.push([id, approve]);
        bridge.removeShareRequest(id);
      },
      cancelShareRequest: () => {
        shareCancels++;
        bridge.setShareRequestPending(false);
      },
      setSharePinMovement: (pinned) => {
        sharePins.push(pinned);
        bridge.setSharePinMovement(pinned);
      },
    });
    await TestBed.configureTestingModule({
      imports: [SelfCardComponent],
      providers: [
        { provide: SELF_CARD_BRIDGE, useValue: bridge },
        { provide: VOICE_BRIDGE, useValue: voice },
        { provide: CHAT_BRIDGE, useValue: chat },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(SelfCardComponent);
    await fixture.whenStable();
  });

  afterEach(() => {
    document.body.classList.remove("is-share-preview-enlarged");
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

  async function show(): Promise<void> {
    bridge.setOfficeVisible(true);
    await settle();
  }

  function btn(id: string): HTMLButtonElement {
    return root().querySelector(`#${id}`) as HTMLButtonElement;
  }

  it("renders the preserved self-card contract hidden until the office is visible", async () => {
    const card = root().querySelector("#selfCard") as HTMLElement;
    expect(card.classList.contains("is-hidden")).toBe(true);
    for (const id of [
      "meDot",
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
      "sharePreviewVideo",
      "sharePreviewLabel",
      "sharePreviewAudience",
      "shareAudioToggle",
      "shareStop",
      "shareReplace",
    ]) {
      expect(root().querySelector(`#${id}`)).toBeTruthy();
    }
    expect(root().querySelectorAll(".self-actions .tool").length).toBe(FIVE + TWO);
    expect(root().querySelectorAll(".self-actions > .self-actions-sep").length).toBe(2);
    expect(
      [...root().querySelectorAll<HTMLElement>(".hud-icon")].map((i) => i.dataset.icon)
    ).toEqual(["mic", "share", "run_home", "customize", "account"]);
    expect(btn("micBtn").getAttribute("aria-label")).toBe(
      "Microphone locked — step into a region or near someone"
    );
    expect(btn("shareBtn").getAttribute("aria-label")).toBe(
      "Screen share locked — step into a region or near someone"
    );
    expect(btn("micBtn").getAttribute("aria-pressed")).toBe("false");
    expect(btn("micBtn").getAttribute("aria-disabled")).toBe("true");
    expect(btn("homeBtn").getAttribute("aria-label")).toBe("Run home — no pod claimed");
    expect(btn("customizerBtn").getAttribute("aria-haspopup")).toBe("dialog");
    expect(btn("customizerBtn").getAttribute("aria-controls")).toBe("customizerModal");
    expect(btn("customizerBtn").getAttribute("aria-expanded")).toBe("false");
    expect(btn("namesBtn").getAttribute("aria-label")).toBe("Show object names");
    expect(btn("namesBtn").getAttribute("aria-pressed")).toBe("false");
    expect(btn("audioBtn").getAttribute("aria-label")).toBe("Audio settings");
    expect(btn("audioBtn").getAttribute("aria-haspopup")).toBe("dialog");
    expect(btn("audioBtn").getAttribute("aria-controls")).toBe("audioModal");
    expect(btn("audioBtn").getAttribute("aria-expanded")).toBe("false");
    expect(btn("accountBtn").getAttribute("aria-label")).toBe("Account settings");

    const voiceToggle = root().querySelector("#voiceToggle") as HTMLButtonElement;
    expect(root().querySelector("#voiceLabel")?.textContent).toBe("Outside voice area");
    expect(voiceToggle.classList.contains("outside")).toBe(true);
    expect(voiceToggle.getAttribute("aria-expanded")).toBe("false");
    expect(voiceToggle.getAttribute("aria-controls")).toBe("voiceRoster");
    expect(voiceToggle.getAttribute("aria-label")).toContain("walk into a region");
    expect(root().querySelector("#voiceRoster")?.classList.contains("is-hidden")).toBe(true);

    const preview = root().querySelector("#sharePreview") as HTMLElement;
    expect(preview.classList.contains("is-hidden")).toBe(true);
    expect(preview.getAttribute("aria-hidden")).toBe("true");
    const video = root().querySelector("#sharePreviewVideo") as HTMLVideoElement;
    expect(video.getAttribute("muted")).not.toBeNull();
    expect(video.getAttribute("autoplay")).not.toBeNull();
    expect(video.getAttribute("playsinline")).not.toBeNull();
    expect(video.getAttribute("aria-label")).toBe("Your screen preview");
    expect(root().querySelector("#sharePreviewAudience")).toBeTruthy();
    expect(root().querySelector("#shareStop")).toBeTruthy();
    expect(root().querySelector("#shareReplace")).toBeTruthy();

    await show();
    expect(card.classList.contains("is-hidden")).toBe(false);
    expect(root().querySelector("#meName")?.textContent).toBe("you");
    expect(root().querySelector("#meRole")?.textContent).toBe("you");
  });

  it("reflects the profile name, role and hue dot through the bridge", async () => {
    bridge.setProfile("Maya", "hsl(30,55%,45%)", false);
    await show();
    expect(root().querySelector("#meName")?.textContent).toBe("Maya");
    expect(root().querySelector("#meRole")?.textContent).toBe("you");
    bridge.setProfile("Maya", "hsl(30,55%,45%)", false, true);
    await settle();
    expect(root().querySelector("#meRole")?.textContent).toBe("you · moderator");
    const dot = root().querySelector("#meDot") as HTMLElement;
    const probe = document.createElement("div");
    probe.style.background = hslToHex("hsl(30,55%,45%)");
    expect(dot.style.background).toBe(probe.style.background);

    bridge.setProfile("Root", "", true);
    await settle();
    expect(root().querySelector("#meName")?.textContent).toBe("Root");
    expect(root().querySelector("#meRole")?.textContent).toBe("you · the keeper");
    expect(dot.style.background).toBe("");
  });

  it("derives locked/live classes, labels, tooltips and ARIA for mic and share", async () => {
    await show();
    expect(btn("micBtn").classList.contains("locked")).toBe(true);
    expect(btn("micBtn").dataset.tooltip).toBe(
      "Microphone locked — step into a region or near someone to talk"
    );
    expect(btn("shareBtn").dataset.tooltip).toBe(
      "Screen share locked — step into a region or near someone"
    );
    btn("micBtn").click();
    expect(calls.mic).toBe(ONE);
    // Idle share starts immediately in 1 click (Gather-style); popover only
    // opens for takeover confirmation or when Mini mode is open.
    btn("shareBtn").click();
    await settle();
    expect(root().querySelector("#shareStartPopover")).toBeNull();
    expect(calls.share).toBe(ONE);

    bridge.setMediaState(true, false, false);
    await settle();
    expect(btn("micBtn").classList.contains("locked")).toBe(false);
    expect(btn("micBtn").getAttribute("aria-disabled")).toBe("false");
    expect(btn("micBtn").dataset.tooltip).toBe(`Unmute microphone — ${SHORTCUTS.mic}`);
    expect(btn("micBtn").getAttribute("aria-keyshortcuts")).toBe(SHORTCUT_ARIA.mic);
    expect(btn("shareBtn").dataset.tooltip).toBe(`Share your screen — ${SHORTCUTS.share}`);
    expect(btn("shareBtn").getAttribute("aria-keyshortcuts")).toBe(SHORTCUT_ARIA.share);

    bridge.setMediaState(true, true, true);
    await settle();
    expect(btn("micBtn").classList.contains("live")).toBe(true);
    expect(btn("micBtn").getAttribute("aria-pressed")).toBe("true");
    expect(btn("micBtn").getAttribute("aria-label")).toBe("Mute microphone");
    expect(btn("micBtn").dataset.tooltip).toBe(`Mute microphone — ${SHORTCUTS.mic}`);
    expect(btn("shareBtn").classList.contains("live")).toBe(true);
    expect(btn("shareBtn").getAttribute("aria-pressed")).toBe("true");
    expect(btn("shareBtn").getAttribute("aria-label")).toBe("Stop sharing your screen");
    expect(btn("shareBtn").dataset.tooltip).toBe(`Stop sharing your screen — ${SHORTCUTS.share}`);
    const preview = root().querySelector("#sharePreview") as HTMLElement;
    expect(preview.classList.contains("is-hidden")).toBe(false);
    expect(preview.getAttribute("aria-hidden")).toBe("false");

    bridge.setMediaState(false, true, true);
    await settle();
    expect(btn("micBtn").dataset.tooltip).toBe(
      "Microphone locked — step into a region or near someone to talk"
    );
    expect(btn("shareBtn").dataset.tooltip).toBe(
      "Screen share locked — step into a region or near someone"
    );
    expect(btn("shareBtn").classList.contains("locked")).toBe(true);
  });

  it("drives run-home lock/aria/tooltip state and account/customizer/names actions", async () => {
    await show();
    expect(btn("homeBtn").classList.contains("locked")).toBe(true);
    expect(btn("homeBtn").getAttribute("aria-disabled")).toBe("true");
    expect(btn("homeBtn").dataset.tooltip).toBe("Run home to your pod — claim a pod first");
    btn("homeBtn").click();

    bridge.setHome(true, "Pod 1");
    await settle();
    expect(btn("homeBtn").classList.contains("locked")).toBe(false);
    expect(btn("homeBtn").getAttribute("aria-disabled")).toBe("false");
    expect(btn("homeBtn").getAttribute("aria-label")).toBe("Run home to Pod 1");
    expect(btn("homeBtn").dataset.tooltip).toBe("Run home to Pod 1");
    btn("homeBtn").click();
    expect(calls.home).toBe(TWO);

    bridge.setHome(true, "");
    await settle();
    expect(btn("homeBtn").dataset.tooltip).toBe("Run home to your pod");
    bridge.setHome(false, "");
    await settle();
    expect(btn("homeBtn").classList.contains("locked")).toBe(true);

    bridge.setNamesPressed(true);
    bridge.setCustomizerExpanded(true);
    bridge.setAudioExpanded(true);
    await settle();
    expect(btn("namesBtn").getAttribute("aria-label")).toBe("Hide object names");
    expect(btn("namesBtn").getAttribute("aria-pressed")).toBe("true");
    expect(btn("namesBtn").getAttribute("title")).toBe("Object names: on");
    expect(btn("customizerBtn").getAttribute("aria-expanded")).toBe("true");
    expect(btn("audioBtn").getAttribute("aria-expanded")).toBe("true");

    btn("namesBtn").click();
    btn("customizerBtn").click();
    btn("audioBtn").click();
    btn("accountBtn").click();
    expect(calls.names).toBe(ONE);
    expect(calls.customizer).toBe(ONE);
    expect(calls.audio).toBe(ONE);
    expect(calls.account).toBe(ONE);
    expect(btn("customizerBtn").getAttribute("aria-controls")).toBe("customizerModal");
  });

  it("renders the voice trigger, outside-scope copy and active roster with mic/speaking badges", async () => {
    await show();
    const toggle = root().querySelector("#voiceToggle") as HTMLButtonElement;
    const roster = root().querySelector("#voiceRoster") as HTMLElement;
    toggle.click();
    await settle();
    expect(roster.classList.contains("is-hidden")).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(root().querySelector("#voiceOutsideCopy")?.textContent).toContain(
      "Outside voice area — walk into a region or near someone to use voice, mic and screen share."
    );
    expect(root().querySelector(".voice-roster-title")?.textContent).toBe("Voice");

    const members: VoiceMemberView[] = [
      {
        id: "me1",
        name: "Alex",
        hue: "hsl(30,55%,45%)",
        isMe: true,
        micLive: false,
        speaking: false,
      },
      {
        id: "p1",
        name: "Maya",
        hue: "hsl(210,55%,45%)",
        isMe: false,
        micLive: true,
        speaking: true,
      },
    ];
    voice.setSnapshot({
      active: true,
      label: "In voice with 1",
      space: "West Lounge",
      otherCount: 1,
      members,
      speakingIds: ["p1"],
    });
    await settle();
    expect(root().querySelector("#voiceLabel")?.textContent).toBe("In voice with 1");
    expect(toggle.classList.contains("outside")).toBe(false);
    expect(toggle.getAttribute("aria-label")).toBe("In voice with 1 — open voice roster");
    expect(root().querySelector(".voice-roster-title")?.textContent).toBe("In voice · West Lounge");
    expect(root().querySelector(".voice-roster-count")?.textContent?.trim()).toBe("2 in voice");
    expect(root().querySelector("#voiceOutsideCopy")).toBeNull();
    const rows = [...root().querySelectorAll<HTMLElement>(".voice-member")];
    expect(rows.length).toBe(TWO);
    expect(rows[0]?.classList.contains("is-me")).toBe(true);
    expect(rows[0]?.textContent).toContain("Alex");
    expect(rows[0]?.textContent).toContain("You");
    expect(rows[0]?.textContent).toContain("Muted");
    expect(rows[0]?.dataset.mic).toBe("off");
    expect(rows[0]?.dataset.speaking).toBe("false");
    expect(rows[1]?.dataset.mic).toBe("on");
    expect(rows[1]?.dataset.speaking).toBe("true");
    expect(rows[1]?.classList.contains("speaking")).toBe(true);
    expect(rows[1]?.textContent).toContain("Maya");
    expect(rows[1]?.textContent).toContain("Mic on");
    expect(rows[1]?.textContent).toContain("Speaking");
    expect(rows[1]?.getAttribute("aria-label")).toBe("Maya — mic on, speaking");

    // Self speaking + local mic live updates both the trigger and row badge.
    voice.setSnapshot({
      active: true,
      label: "In voice with 1",
      space: "West Lounge",
      otherCount: 1,
      members: [
        { ...members[0]!, micLive: true, speaking: true },
        { ...members[1]!, micLive: false, speaking: false },
      ],
      speakingIds: ["me1"],
    });
    await settle();
    expect(toggle.classList.contains("speaking")).toBe(true);
    const rows2 = [...root().querySelectorAll<HTMLElement>(".voice-member")];
    expect(rows2[0]?.dataset.mic).toBe("on");
    expect(rows2[0]?.textContent).toContain("Mic on");
    expect(rows2[0]?.textContent).toContain("Speaking");
    expect(rows2[1]?.classList.contains("speaking")).toBe(false);
  });

  it("renders listen-only stage speakers/queue and routes raise/cancel/yield controls", async () => {
    await show();
    bridge.setMediaState(false, false, false);
    const toggle = root().querySelector("#voiceToggle") as HTMLButtonElement;
    toggle.click();
    await settle();

    voice.setSnapshot({
      active: true,
      label: "Listening to stage",
      space: "Large 1",
      otherCount: 0,
      members: [],
      speakingIds: ["p1"],
      ownRole: "listener",
      listenOnly: true,
      stage: {
        active: true,
        region: "large1",
        maxSpeakers: 3,
        listeningCount: 4,
        speakers: [
          {
            id: "p1",
            name: "Maya",
            hue: "hsl(210,55%,45%)",
            isMe: false,
            micLive: true,
            speaking: true,
          },
          {
            id: "p2",
            name: "Lee",
            hue: "hsl(140,55%,45%)",
            isMe: false,
            micLive: false,
            speaking: false,
          },
        ],
        queue: [
          {
            id: "p3",
            name: "Sam",
            hue: "hsl(20,55%,45%)",
            isMe: false,
            micLive: false,
            speaking: false,
          },
        ],
      },
    });
    await settle();
    expect(root().querySelector("#voiceLabel")?.textContent).toBe("Listening to stage");
    expect(toggle.getAttribute("aria-label")).toBe(
      "Listening to stage — open speaker queue and roster"
    );
    expect(root().querySelector(".voice-roster-title")?.textContent).toBe(
      "Listen-only stage · Large 1"
    );
    expect(root().querySelector(".voice-roster-count")?.textContent?.trim()).toBe(
      "2 on stage · 4 listening"
    );
    expect(root().querySelector("#voiceStage")).toBeTruthy();
    expect(root().querySelector("#voiceStageNote")?.textContent).toContain("Listen-only stage");
    const speakers = [...root().querySelectorAll<HTMLElement>(".stage-speaker")];
    expect(speakers).toHaveLength(TWO);
    expect(speakers[0]?.textContent).toContain("Maya");
    expect(speakers[0]?.textContent).toContain("Speaker");
    expect(speakers[0]?.textContent).toContain("Mic on");
    expect(speakers[0]?.textContent).toContain("Speaking");
    expect(speakers[0]?.getAttribute("aria-label")).toBe("Maya — speaker, mic on, speaking");
    expect(speakers[1]?.textContent).toContain("Muted");
    const queue = root().querySelectorAll<HTMLElement>(".voice-stage-queue-item");
    expect(queue).toHaveLength(ONE);
    expect(queue[0]?.textContent).toContain("Sam");
    expect(queue[0]?.querySelector(".stage-queue-pos")?.textContent).toBe("1");
    expect(root().querySelector("#micBtn")?.getAttribute("aria-disabled")).toBe("true");
    expect(root().querySelector("#micBtn")?.getAttribute("aria-label")).toBe(
      "Microphone locked on listen-only stage"
    );
    expect(root().querySelector("#micBtn")?.getAttribute("data-tooltip")).toBe(
      "Listen-only stage — raise your hand to speak"
    );
    expect(root().querySelector("#shareBtn")?.getAttribute("aria-label")).toBe(
      "Screen share locked on listen-only stage"
    );

    // Listener raises hand; queued view swaps to cancel + queue position.
    (root().querySelector("#raiseHandBtn") as HTMLButtonElement).click();
    await settle();
    expect(stageActions).toEqual(["raise"]);

    voice.setSnapshot({
      active: true,
      label: "Listening to stage",
      space: "Large 1",
      otherCount: 0,
      members: [],
      speakingIds: [],
      ownRole: "listener",
      listenOnly: true,
      stage: {
        active: true,
        region: "large1",
        maxSpeakers: 3,
        listeningCount: 5,
        speakers: [
          {
            id: "p1",
            name: "Maya",
            hue: "hsl(210,55%,45%)",
            isMe: false,
            micLive: false,
            speaking: false,
          },
        ],
        queue: [
          {
            id: "me1",
            name: "Alex",
            hue: "hsl(30,55%,45%)",
            isMe: true,
            micLive: false,
            speaking: false,
          },
        ],
      },
    });
    await settle();
    expect(root().querySelector("#raiseHandBtn")).toBeNull();
    expect(root().querySelector("#cancelHandBtn")).toBeTruthy();
    expect(root().querySelector("#voiceStageQueueStatus")?.textContent).toContain(
      "You're #1 in line for the stage."
    );
    expect(root().querySelector(".voice-stage-queue-item.is-me")?.textContent).toContain("You");
    (root().querySelector("#cancelHandBtn") as HTMLButtonElement).click();
    await settle();
    expect(stageActions).toEqual(["raise", "cancel"]);

    // Speaker on stage can leave; controls swap to yield.
    bridge.setMediaState(true, false, false);
    voice.setSnapshot({
      active: true,
      label: "On stage",
      space: "Large 1",
      otherCount: 2,
      members: [],
      speakingIds: [],
      ownRole: "speaker",
      listenOnly: false,
      stage: {
        active: true,
        region: "large1",
        maxSpeakers: 3,
        listeningCount: 3,
        speakers: [
          {
            id: "me1",
            name: "Alex",
            hue: "hsl(30,55%,45%)",
            isMe: true,
            micLive: false,
            speaking: false,
          },
          {
            id: "p1",
            name: "Maya",
            hue: "hsl(210,55%,45%)",
            isMe: false,
            micLive: true,
            speaking: false,
          },
        ],
        queue: [],
      },
    });
    await settle();
    expect(root().querySelector("#voiceLabel")?.textContent).toBe("On stage");
    expect(root().querySelector("#raiseHandBtn")).toBeNull();
    expect(root().querySelector("#yieldStageBtn")).toBeTruthy();
    expect(root().querySelector("#voiceStageQueueEmpty")?.textContent).toContain(
      "No one is waiting to speak."
    );
    expect(root().querySelector("#micBtn")?.getAttribute("aria-disabled")).toBe("false");
    (root().querySelector("#yieldStageBtn") as HTMLButtonElement).click();
    await settle();
    expect(stageActions).toEqual(["raise", "cancel", "yield"]);

    // Stage dissolves → ordinary voice roster renders again.
    voice.setSnapshot({
      active: true,
      label: "In voice with 1",
      space: "Large 1",
      otherCount: 1,
      members: [
        {
          id: "me1",
          name: "Alex",
          hue: "hsl(30,55%,45%)",
          isMe: true,
          micLive: false,
          speaking: false,
        },
      ],
      speakingIds: [],
      ownRole: "active",
      listenOnly: false,
      stage: null,
    });
    await settle();
    expect(root().querySelector("#voiceStage")).toBeNull();
    expect(root().querySelector(".voice-roster-title")?.textContent).toBe("In voice · Large 1");
    expect(root().querySelectorAll(".voice-member")).toHaveLength(ONE);
  });

  it("closes the voice roster on outside pointerdown and Escape with focus return", async () => {
    await show();
    const toggle = root().querySelector("#voiceToggle") as HTMLButtonElement;
    const roster = root().querySelector("#voiceRoster") as HTMLElement;
    toggle.click();
    await settle();
    expect(roster.classList.contains("is-hidden")).toBe(false);
    roster.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await settle();
    expect(roster.classList.contains("is-hidden")).toBe(false);
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await settle();
    expect(roster.classList.contains("is-hidden")).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    toggle.click();
    await settle();
    expect(roster.classList.contains("is-hidden")).toBe(false);
    roster.tabIndex = -1;
    roster.focus();
    expect(document.activeElement).toBe(roster);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    expect(roster.classList.contains("is-hidden")).toBe(true);
    expect(document.activeElement).toBe(toggle);
  });

  it("clears the guest badge and profile state on resetSession", async () => {
    bridge.setProfile("Visitor", "hsl(30,55%,45%)", false, false, true);
    await show();
    expect(root().querySelector("#meRole")?.textContent?.trim()).toBe("you · guest");
    bridge.resetSession();
    await settle();
    expect(root().querySelector("#meRole")?.textContent?.trim()).toBe("you");
    expect(bridge.isGuest()).toBe(false);
  });

  it("renders local share audience and wires clear Stop sharing / Replace actions", async () => {
    await show();
    bridge.setProfile("Alex", "hsl(210,55%,45%)", false);
    bridge.setMediaState(true, false, true);
    bridge.setShareAudience(1, "Pod 1");
    await settle();
    const preview = root().querySelector("#sharePreview") as HTMLElement;
    expect(preview.classList.contains("is-hidden")).toBe(false);
    expect(root().querySelector("#sharePreviewAudience")?.textContent?.trim()).toBe(
      "Visible to 1 in Pod 1"
    );
    const stop = root().querySelector("#shareStop") as HTMLButtonElement;
    const replace = root().querySelector("#shareReplace") as HTMLButtonElement;
    expect(stop.getAttribute("aria-label")).toBe("Stop sharing your screen");
    expect(replace.getAttribute("aria-label")).toBe("Replace the shared screen");
    expect(stop.textContent?.trim()).toBe("Stop sharing");
    expect(replace.textContent?.trim()).toBe("Switch");
    stop.click();
    replace.click();
    await settle();
    expect(calls.share).toBe(ONE);
    expect(calls.replace).toBe(ONE);
  });

  it("S2 renders the share-audio mute control with no-audio fallback and mute states", async () => {
    await show();
    bridge.setMediaState(true, false, true);
    await settle();
    const audio = root().querySelector("#shareAudioToggle") as HTMLButtonElement;
    expect(audio).toBeTruthy();
    expect(audio.disabled).toBe(true);
    expect(audio.getAttribute("aria-disabled")).toBe("true");
    expect(audio.getAttribute("aria-pressed")).toBe("false");
    expect(audio.textContent?.trim()).toBe("No shared audio");
    audio.click();
    await settle();
    expect(calls.toggleShareAudio).toBe(ZERO); // disabled button ignores clicks

    bridge.setShareAudio(true, false);
    await settle();
    expect(audio.disabled).toBe(false);
    expect(audio.getAttribute("aria-disabled")).toBe("false");
    expect(audio.getAttribute("aria-label")).toBe("Mute screen audio");
    expect(audio.textContent?.trim()).toBe("Mute screen audio");
    expect(audio.classList.contains("muted")).toBe(false);
    audio.click();
    await settle();
    expect(calls.toggleShareAudio).toBe(ONE);

    bridge.setShareAudio(true, true);
    await settle();
    expect(audio.getAttribute("aria-label")).toBe("Unmute screen audio");
    expect(audio.textContent?.trim()).toBe("Unmute screen audio");
    expect(audio.getAttribute("aria-pressed")).toBe("true");
    expect(audio.classList.contains("muted")).toBe(true);
    audio.click();
    await settle();
    expect(calls.toggleShareAudio).toBe(TWO);

    bridge.setShareAudio(false, true); // invalid combo normalizes muted=false
    await settle();
    expect(audio.disabled).toBe(true);
    expect(audio.getAttribute("aria-pressed")).toBe("false");
    expect(audio.textContent?.trim()).toBe("No shared audio");
  });

  it("resetSession hides the card, clears profile/media/home/toggles and preview state", async () => {
    bridge.setProfile("Maya", "hsl(30,55%,45%)", true);
    bridge.setMediaState(true, true, true);
    bridge.setHome(true, "Pod 1");
    bridge.setNamesPressed(true);
    bridge.setCustomizerExpanded(true);
    bridge.setAudioExpanded(true);
    await show();
    expect(root().querySelector("#selfCard")?.classList.contains("is-hidden")).toBe(false);
    expect(root().querySelector("#sharePreview")?.classList.contains("is-hidden")).toBe(false);

    bridge.resetSession();
    await settle();
    expect(root().querySelector("#selfCard")?.classList.contains("is-hidden")).toBe(true);
    expect(root().querySelector("#meName")?.textContent).toBe("you");
    expect(root().querySelector("#meRole")?.textContent).toBe("you");
    expect(btn("micBtn").getAttribute("aria-pressed")).toBe("false");
    expect(btn("micBtn").getAttribute("aria-disabled")).toBe("true");
    expect(btn("shareBtn").classList.contains("live")).toBe(false);
    expect(root().querySelector("#sharePreview")?.classList.contains("is-hidden")).toBe(true);
    expect(btn("homeBtn").classList.contains("locked")).toBe(true);
    expect(btn("customizerBtn").getAttribute("aria-expanded")).toBe("false");
    expect(btn("namesBtn").getAttribute("aria-pressed")).toBe("false");
    expect(btn("audioBtn").getAttribute("aria-expanded")).toBe("false");
  });
  it("renders share quality presets, watcher names, requests and request state", async () => {
    await show();
    bridge.setShareAudience(2, "West Lounge", ["Maya", "Lee"]);
    bridge.setShareRequests([{ id: "p2", name: "Maya", hue: "hsl(30,55%,45%)" }]);
    bridge.setMediaState(true, false, true);
    bridge.setShareQuality("sharp");
    await settle();
    const preview = root().querySelector("#sharePreview") as HTMLElement;
    expect(preview.classList.contains("is-hidden")).toBe(false);
    const viewers = root().querySelector("#shareAudienceNames") as HTMLElement;
    expect(viewers.getAttribute("role")).toBe("list");
    expect(
      [...viewers.querySelectorAll(".share-viewer")].map((el) => el.textContent?.trim())
    ).toEqual(["Maya", "Lee"]);
    const quality = root().querySelector("#shareQuality") as HTMLElement;
    expect(quality.getAttribute("role")).toBe("group");
    expect(quality.getAttribute("aria-label")).toBe("Screen-share quality");
    const buttons = [...quality.querySelectorAll<HTMLButtonElement>(".share-quality-btn")];
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(["Data saver", "Balanced", "Sharp"]);
    expect(buttons.map((b) => b.id)).toEqual([
      "shareQuality-data",
      "shareQuality-balanced",
      "shareQuality-sharp",
    ]);
    expect(buttons[2]?.getAttribute("aria-pressed")).toBe("true");
    expect(buttons[0]?.getAttribute("aria-label")).toBe("Data saver screen-share quality");
    buttons[1]!.click();
    await settle();
    expect(shareQualities).toEqual(["balanced"]);
    expect(bridge.shareQuality()).toBe("balanced");
    expect(root().querySelector("#shareQuality-balanced")?.getAttribute("aria-pressed")).toBe(
      "true"
    );

    // Incoming presenter request: Allow/Decline route back to the controller.
    const requests = root().querySelector("#shareRequests") as HTMLElement;
    expect(requests.getAttribute("aria-label")).toBe("People asking to present");
    const row = root().querySelector('.share-request-row[data-requester="p2"]') as HTMLElement;
    expect(row.textContent).toContain("Maya wants to present");
    expect(row.querySelector(".share-approve")?.textContent?.trim()).toBe("Hand over");
    expect(row.querySelector(".share-approve")?.getAttribute("aria-label")).toBe(
      "Hand over to Maya"
    );
    expect(row.querySelector(".share-deny")?.getAttribute("aria-label")).toBe(
      "Decline Maya's request to present"
    );
    expect(row.querySelector(".share-deny")?.textContent?.trim()).toBe("Decline");
    (row.querySelector(".share-approve") as HTMLButtonElement).click();
    await settle();
    expect(shareResponses).toEqual([["p2", true]]);
    expect(root().querySelector("#shareRequests")).toBeNull();

    bridge.setShareRequests([{ id: "p3", name: "Sam", hue: "hsl(140,55%,45%)" }]);
    await settle();
    (root().querySelector(".share-deny") as HTMLButtonElement).click();
    await settle();
    expect(shareResponses).toEqual([
      ["p2", true],
      ["p3", false],
    ]);

    // Outgoing request pending strip with cancel; then approved strip flips.
    bridge.setMediaState(true, false, false);
    bridge.setShareRequestPending(true);
    await settle();
    const pending = root().querySelector("#shareRequestPending") as HTMLElement;
    expect(pending.getAttribute("role")).toBe("status");
    expect(pending.textContent).toContain("Waiting for the presenter — cancel request");
    (root().querySelector("#cancelShareRequest") as HTMLButtonElement).click();
    await settle();
    expect(shareCancels).toBe(1);
    expect(root().querySelector("#shareRequestPending")).toBeNull();

    bridge.setShareRequestApproved(true);
    await settle();
    const approved = root().querySelector("#shareRequestApproved") as HTMLElement;
    expect(approved.textContent).toContain("Approved to present");
    bridge.setShareRequestApproved(false);
    await settle();
    expect(root().querySelector("#shareRequestApproved")).toBeNull();
  });
  it("reflects server mute/timeout restrictions with locked controls and a note", async () => {
    await show();
    bridge.setMediaState(true, false, false);
    bridge.setModeration(true, false);
    await settle();
    expect(btn("micBtn").classList.contains("locked")).toBe(true);
    expect(btn("shareBtn").classList.contains("locked")).toBe(true);
    expect(btn("micBtn").getAttribute("aria-label")).toBe("Microphone locked — server-muted");
    expect(btn("shareBtn").getAttribute("aria-label")).toBe("Screen share locked — server-muted");
    expect(btn("micBtn").dataset.tooltip).toContain("Server-muted");
    expect(btn("shareBtn").dataset.tooltip).toContain("Server-muted");
    const note = root().querySelector("#moderationNote") as HTMLElement;
    expect(note.getAttribute("role")).toBe("status");
    expect(note.textContent).toContain("Server-muted");

    // Clicking while locked still routes the handler (HUD guards), state stays.
    btn("micBtn").click();
    expect(calls.mic).toBe(ONE);

    bridge.setModeration(true, true);
    await settle();
    expect(root().querySelector("#moderationNote")?.textContent).toContain("Timed out");
    expect(root().querySelector("#moderationNote")?.textContent).toContain("server-muted");
    expect(btn("micBtn").getAttribute("aria-label")).toBe("Microphone locked — timed out");
    expect(btn("shareBtn").getAttribute("aria-label")).toBe("Screen share locked — timed out");

    bridge.setModeration(false, false);
    await settle();
    expect(root().querySelector("#moderationNote")).toBeNull();
    expect(btn("micBtn").classList.contains("locked")).toBe(false);
    expect(btn("shareBtn").classList.contains("locked")).toBe(false);
    expect(btn("micBtn").getAttribute("aria-label")).toBe("Unmute microphone");
    expect(btn("shareBtn").getAttribute("aria-label")).toBe("Share your screen");
  });
  it("pre-share popover, Ask to take over, countdown, collapse and pin toggle", async () => {
    await show();
    bridge.setMediaState(true, true, false);
    bridge.setShareAudience(1, "Pod 1", ["Maya"]);
    bridge.setShareAudiencePreview(3, "Pod 1");
    await settle();
    expect(root().querySelector("#sharePreview")?.classList.contains("is-hidden")).toBe(true);

    // Approved grant countdown renders on the Share button (tabular text, no
    // per-second aria-live requirement) and click starts capture immediately.
    bridge.setShareRequestApproved(true);
    bridge.setShareGrantSecondsLeft(45);
    await settle();
    expect(btn("shareBtn").classList.contains("approved")).toBe(true);
    expect(btn("shareBtn").getAttribute("aria-label")).toBe(
      "Your turn — click to start sharing (0:45)"
    );
    btn("shareBtn").click();
    await settle();
    expect(calls.share).toBe(ONE);
    expect(root().querySelector("#shareStartPopover")).toBeNull();

    // Pending request: clicking Share withdraws it; label says waiting.
    bridge.setShareRequestApproved(false);
    bridge.setMediaState(true, true, false);
    bridge.setShareRequestPending(true);
    await settle();
    expect(btn("shareBtn").getAttribute("aria-label")).toContain("Waiting for the presenter");
    btn("shareBtn").click();
    await settle();
    expect(shareCancels).toBe(ONE);
    expect(calls.share).toBe(ONE); // no new capture attempt
  });

  it("collapsible preview bar, requests badge, beside-share roster and pin toggle", async () => {
    await show();
    bridge.setMediaState(true, true, true);
    bridge.setShareAudience(2, "West Lounge", ["Maya", "Lee"]);
    bridge.setShareRequests([{ id: "p2", name: "Maya", hue: "hsl(30,55%,45%)" }]);
    await settle();
    const preview = root().querySelector("#sharePreview") as HTMLElement;
    expect(preview.classList.contains("is-collapsed")).toBe(false);
    expect(root().querySelector("#sharePreviewCollapse")).toBeTruthy();

    // Voice roster sits beside the expanded preview on desktop.
    bridge.setMediaState(true, true, true);
    const toggle = root().querySelector("#shareToggle") as HTMLButtonElement | null;
    expect(toggle).toBeNull();
    (root().querySelector("#voiceToggle") as HTMLButtonElement).click();
    await settle();
    expect(root().querySelector("#voiceRoster")?.classList.contains("beside-share")).toBe(true);
    (root().querySelector("#voiceToggle") as HTMLButtonElement).click();
    await settle();

    // Collapse to the 1-line bar with watching + requests badge + Stop/Expand.
    (root().querySelector("#sharePreviewCollapse") as HTMLButtonElement).click();
    await settle();
    expect(preview.classList.contains("is-collapsed")).toBe(true);
    expect(document.activeElement).toBe(root().querySelector("#sharePreviewExpand"));
    const bar = root().querySelector("#sharePreviewCollapsedBar") as HTMLElement;
    expect(bar.textContent).toContain("Sharing");
    expect(bar.textContent).toContain("2 watching");
    expect(root().querySelector("#sharePreviewRequestsBtn")?.textContent?.trim()).toBe(
      "Requests 1"
    );
    expect(root().querySelector("#shareStopCollapsed")).toBeTruthy();
    (root().querySelector("#sharePreviewRequestsBtn") as HTMLButtonElement).click();
    await settle();
    expect(preview.classList.contains("is-collapsed")).toBe(false);
    expect(document.activeElement).toBe(root().querySelector("#sharePreviewCollapse"));
    expect(root().querySelector("#shareRequests")).toBeTruthy();

    // Pin movement while sharing toggles aria-pressed through the bridge handler.
    const pin = root().querySelector("#sharePinMovement") as HTMLButtonElement;
    expect(pin.getAttribute("aria-pressed")).toBe("false");
    pin.click();
    await settle();
    expect(sharePins).toEqual([true]);
    expect(pin.getAttribute("aria-pressed")).toBe("true");
    pin.click();
    await settle();
    expect(sharePins).toEqual([true, false]);
  });

  it("enlarges the local preview (button/P), preserves the video node, closes with Escape/scrim and toggles chat", async () => {
    await show();
    bridge.setMediaState(true, false, true);
    chat.bumpUnread("region");
    await settle();
    const preview = root().querySelector("#sharePreview") as HTMLElement;
    const video = root().querySelector("#sharePreviewVideo") as HTMLVideoElement;
    const enlarge = root().querySelector("#sharePreviewEnlarge") as HTMLButtonElement;
    const scrim = root().querySelector(".share-preview-scrim") as HTMLElement;
    expect(preview.classList.contains("is-enlarged")).toBe(false);
    expect(enlarge.getAttribute("aria-pressed")).toBe("false");
    expect(scrim.classList.contains("is-visible")).toBe(false);

    enlarge.click();
    await settle();
    expect(preview.classList.contains("is-enlarged")).toBe(true);
    expect(document.body.classList.contains("is-share-preview-enlarged")).toBe(true);
    expect(enlarge.getAttribute("aria-pressed")).toBe("true");
    expect(enlarge.getAttribute("aria-label")).toBe("Restore preview panel");
    expect(root().querySelector("#sharePreviewVideo")).toBe(video);
    expect(scrim.classList.contains("is-visible")).toBe(true);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "p" }));
    await settle();
    expect(preview.classList.contains("is-enlarged")).toBe(false);
    expect(document.body.classList.contains("is-share-preview-enlarged")).toBe(false);

    // Escape and backdrop click both return to the standard panel.
    enlarge.click();
    await settle();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    expect(preview.classList.contains("is-enlarged")).toBe(false);
    enlarge.click();
    await settle();
    scrim.click();
    await settle();
    expect(preview.classList.contains("is-enlarged")).toBe(false);
    expect(root().querySelector("#sharePreviewVideo")).toBe(video);

    // Preview chat companion exposes unread state and toggles the ledger.
    const chatBtn = root().querySelector("#sharePreviewChat") as HTMLButtonElement;
    expect(chatBtn.getAttribute("aria-label")).toContain("1 unread");
    expect(root().querySelector(".share-preview-chat-badge")?.textContent?.trim()).toBe("1");
    chatBtn.click();
    await settle();
    expect(chat.ledgerOpen()).toBe(true);
    expect(chatBtn.getAttribute("aria-pressed")).toBe("true");
    chatBtn.click();
    await settle();
    expect(chat.ledgerOpen()).toBe(false);
  });

  it("takeover confirmation popover, quality selection, cancellation and Escape focus return", async () => {
    await show();
    bridge.setMediaState(true, false, false);
    bridge.setShareAudiencePreview(2, "Pod 1");
    bridge.setActivePresenterName("Maya");
    await settle();
    expect(btn("shareBtn").getAttribute("aria-label")).toBe("Ask Maya to take over");
    expect(btn("shareBtn").dataset.tooltip).toBe(`Ask Maya to take over — ${SHORTCUTS.share}`);

    btn("shareBtn").click();
    await settle();
    const popover = root().querySelector("#shareStartPopover") as HTMLElement;
    expect(popover).toBeTruthy();
    expect(document.activeElement).toBe(root().querySelector("#shareStartPrimary"));
    expect(btn("shareBtn").getAttribute("aria-haspopup")).toBe("dialog");
    expect(btn("shareBtn").getAttribute("aria-controls")).toBe("shareStartPopover");
    expect(btn("shareBtn").getAttribute("aria-expanded")).toBe("true");
    expect(root().querySelector("#shareStartAudience")?.textContent?.trim()).toBe(
      "Will be visible to 2 in Pod 1"
    );
    expect(root().querySelector("#shareStartPrimary")?.textContent?.trim()).toBe(
      "Ask to take over"
    );
    expect(root().querySelector("#shareStartQuality-sharp")).toBeTruthy();
    (root().querySelector("#shareStartQuality-sharp") as HTMLButtonElement).click();
    await settle();
    expect(shareQualities).toEqual(["sharp"]);
    expect(root().querySelector("#shareStartSecondary")).toBeNull();
    expect(root().querySelector("#shareStartCancel")).toBeTruthy();

    // Escape closes the popover and returns focus to the Share button.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    expect(root().querySelector("#shareStartPopover")).toBeNull();
    expect(document.activeElement).toBe(btn("shareBtn"));

    // Cancel closes the popover without starting a share.
    btn("shareBtn").click();
    await settle();
    (root().querySelector("#shareStartCancel") as HTMLButtonElement).click();
    await settle();
    expect(root().querySelector("#shareStartPopover")).toBeNull();
    expect(calls.share).toBe(ZERO);

    // Opening the popover closes the voice roster (mutual exclusivity).
    (root().querySelector("#voiceToggle") as HTMLButtonElement).click();
    await settle();
    expect(root().querySelector("#voiceRoster")?.classList.contains("is-hidden")).toBe(false);
    btn("shareBtn").click();
    await settle();
    expect(root().querySelector("#voiceRoster")?.classList.contains("is-hidden")).toBe(true);
    expect(root().querySelector("#shareStartPopover")).toBeTruthy();
  });

  it("moves focus into the voice roster on open and restores #voiceToggle on close", async () => {
    await show();
    const toggle = root().querySelector("#voiceToggle") as HTMLButtonElement;
    toggle.focus();
    toggle.click();
    await settle();
    expect(root().querySelector("#voiceRoster")?.classList.contains("is-hidden")).toBe(false);
    expect(document.activeElement).toBe(root().querySelector("#voiceRoster"));
    toggle.click();
    await settle();
    expect(root().querySelector("#voiceRoster")?.classList.contains("is-hidden")).toBe(true);
    expect(document.activeElement).toBe(toggle);
  });

  it("hides the local preview when the transport clears its stream even if share intent stays live", async () => {
    await show();
    bridge.setMediaState(true, true, true);
    await settle();
    const preview = root().querySelector("#sharePreview") as HTMLElement;
    expect(preview.classList.contains("is-hidden")).toBe(false);
    expect(preview.getAttribute("aria-hidden")).toBe("false");

    bridge.setSharePreviewLive(false);
    await settle();
    expect(preview.classList.contains("is-hidden")).toBe(true);
    expect(preview.getAttribute("aria-hidden")).toBe("true");
    expect(btn("shareBtn").classList.contains("live")).toBe(true);

    bridge.setSharePreviewLive(true);
    await settle();
    expect(preview.classList.contains("is-hidden")).toBe(false);
    expect(preview.getAttribute("aria-hidden")).toBe("false");
  });

  it("restores focus to the dock share trigger after closing a dock-opened popover", async () => {
    const dockTrigger = document.createElement("button");
    dockTrigger.id = "dockShareBtn";
    document.body.appendChild(dockTrigger);
    try {
      await show();
      bridge.setMediaState(true, true, false);
      dockTrigger.focus();
      expect(document.activeElement).toBe(dockTrigger);
      bridge.setShareStartPopoverOpen(true);
      await settle();
      expect(root().querySelector("#shareStartPopover")).toBeTruthy();
      expect(document.activeElement).toBe(root().querySelector("#shareStartPrimary"));

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await settle();
      expect(root().querySelector("#shareStartPopover")).toBeNull();
      expect(document.activeElement).toBe(dockTrigger);
    } finally {
      dockTrigger.remove();
    }
  });

  it("truthful large-room stage share audience detail", async () => {
    await show();
    bridge.setMediaState(true, true, true);
    bridge.setShareAudience(
      2,
      "Large Room 1",
      ["Alex", "Lee"],
      "Visible to 2 on stage · 9 listening (chat only)"
    );
    await settle();
    expect(root().querySelector("#sharePreviewAudience")?.textContent?.trim()).toBe(
      "Visible to 2 on stage · 9 listening (chat only)"
    );
  });

  it("lets a higher-priority layer consume Escape while the share popover is open", async () => {
    await show();
    bridge.setMediaState(true, true, false);
    bridge.setShareStartPopoverOpen(true);
    await settle();
    const popover = root().querySelector("#shareStartPopover") as HTMLElement;
    const primary = root().querySelector("#shareStartPrimary") as HTMLButtonElement;
    const modal = document.createElement("div");
    modal.className = "modal";
    document.body.appendChild(modal);
    try {
      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      primary.dispatchEvent(escape);
      await settle();
      expect(escape.defaultPrevented).toBe(false);
      expect(bridge.shareStartPopoverOpen()).toBe(true);
      expect(root().querySelector("#shareStartPopover")).toBeTruthy();

      modal.remove();
      const close = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      primary.dispatchEvent(close);
      await settle();
      expect(close.defaultPrevented).toBe(true);
      expect(bridge.shareStartPopoverOpen()).toBe(false);
      expect(popover.isConnected).toBe(false);
    } finally {
      modal.remove();
    }
  });
});
