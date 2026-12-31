import { TestBed } from "@angular/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { presenterBridge } from "../presenter-bridge";
import { selfCardBridge } from "../self-card-bridge";
import { voiceBridge } from "../voice-bridge";
import { GroupStripComponent } from "./group-strip.component";

describe("GroupStripComponent (live voice strip & peer popover)", () => {
  afterEach(() => {
    voiceBridge.resetSession();
    presenterBridge.resetSession();
    selfCardBridge.resetSession();
    document.body.classList.remove("is-group-strip-open");
    TestBed.resetTestingModule();
  });

  it("stays hidden outside voice and toggles body.is-group-strip-open when active", async () => {
    await TestBed.configureTestingModule({ imports: [GroupStripComponent] }).compileComponents();
    const fixture = TestBed.createComponent(GroupStripComponent);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector("#groupStrip")).toBeNull();
    expect(document.body.classList.contains("is-group-strip-open")).toBe(false);

    voiceBridge.setOfficeVisible(true);
    voiceBridge.setSnapshot({
      active: true,
      label: "Pod 3",
      space: "pod3",
      otherCount: 2,
      members: [
        {
          id: "me",
          name: "You",
          hue: "hsl(200,50%,45%)",
          isMe: true,
          micLive: false,
          speaking: false,
        },
        {
          id: "p1",
          name: "Mia",
          hue: "hsl(10,60%,45%)",
          isMe: false,
          micLive: true,
          speaking: true,
        },
        {
          id: "p2",
          name: "Ben",
          hue: "hsl(120,40%,45%)",
          isMe: false,
          micLive: false,
          speaking: false,
        },
      ],
      speakingIds: ["p1"],
    });
    await fixture.whenStable();
    expect(root.querySelector("#groupStrip")).toBeTruthy();
    expect(document.body.classList.contains("is-group-strip-open")).toBe(true);
  });

  it("sorts presenter first, then speaking, unmuted, muted, and caps visible chips with overflow", async () => {
    await TestBed.configureTestingModule({ imports: [GroupStripComponent] }).compileComponents();
    const fixture = TestBed.createComponent(GroupStripComponent);
    presenterBridge.setPresenter({ peerId: "p-pres", name: "Zoe" });
    voiceBridge.setOfficeVisible(true);
    voiceBridge.setSnapshot({
      active: true,
      label: "Large 1",
      space: "large1",
      otherCount: 7,
      members: [
        {
          id: "m1",
          name: "Amy",
          hue: "hsl(1,50%,45%)",
          isMe: false,
          micLive: false,
          speaking: false,
        },
        {
          id: "m2",
          name: "Cal",
          hue: "hsl(20,50%,45%)",
          isMe: false,
          micLive: true,
          speaking: false,
        },
        {
          id: "m3",
          name: "Dan",
          hue: "hsl(40,50%,45%)",
          isMe: false,
          micLive: true,
          speaking: true,
        },
        {
          id: "m4",
          name: "Eve",
          hue: "hsl(60,50%,45%)",
          isMe: false,
          micLive: false,
          speaking: false,
        },
        {
          id: "m5",
          name: "Fay",
          hue: "hsl(80,50%,45%)",
          isMe: false,
          micLive: false,
          speaking: false,
        },
        {
          id: "m6",
          name: "Gil",
          hue: "hsl(100,50%,45%)",
          isMe: false,
          micLive: false,
          speaking: false,
        },
        {
          id: "p-pres",
          name: "Zoe",
          hue: "hsl(120,50%,45%)",
          isMe: false,
          micLive: false,
          speaking: false,
        },
        {
          id: "me",
          name: "Kai",
          hue: "hsl(140,50%,45%)",
          isMe: true,
          micLive: false,
          speaking: false,
        },
      ],
      speakingIds: ["m3"],
      stage: {
        active: true,
        region: "large1",
        speakers: [
          {
            id: "m3",
            name: "Dan",
            hue: "hsl(40,50%,45%)",
            isMe: false,
            micLive: true,
            speaking: true,
          },
        ],
        queue: [],
        maxSpeakers: 4,
        listeningCount: 7,
      },
    });
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const names = [...root.querySelectorAll(".group-name")].map((el) => el.textContent?.trim());
    expect(names.slice(0, 3)).toEqual(["Zoe", "Dan", "Cal"]);
    expect(names.length).toBe(6);
    expect(root.querySelector(".group-overflow")?.textContent?.trim()).toBe("+2");
    expect(root.querySelector(".group-stage-meta")?.textContent?.trim()).toBe(
      "1 on stage, 7 listening"
    );
  });

  it("opens peer popover, drives mute/volume/whisper/poke/profile handlers, and restores focus on Escape", async () => {
    const handlers = {
      stageAction: vi.fn(),
      setPeerMuted: vi.fn(),
      setPeerVolume: vi.fn(),
      whisperPeer: vi.fn(),
      pokePeer: vi.fn(),
      openProfile: vi.fn(),
    };
    voiceBridge.register(handlers);
    await TestBed.configureTestingModule({ imports: [GroupStripComponent] }).compileComponents();
    const fixture = TestBed.createComponent(GroupStripComponent);
    voiceBridge.setOfficeVisible(true);
    voiceBridge.setSnapshot({
      active: true,
      label: "Pod 1",
      space: "pod1",
      otherCount: 1,
      members: [
        {
          id: "me",
          name: "Me",
          hue: "hsl(200,50%,45%)",
          isMe: true,
          micLive: false,
          speaking: false,
        },
        {
          id: "p1",
          name: "Mia",
          hue: "hsl(10,60%,45%)",
          isMe: false,
          micLive: true,
          speaking: false,
        },
      ],
      speakingIds: [],
    });
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const chipBtn = root.querySelector("button.group-chip:not(:disabled)") as HTMLButtonElement;
    chipBtn.focus();
    chipBtn.click();
    await fixture.whenStable();

    const dialog = root.querySelector("#groupPeerPopover") as HTMLElement;
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute("role")).toBe("dialog");

    const buttons = [...dialog.querySelectorAll("button")];
    const muteBtn = buttons.find((b) => b.textContent?.includes("Mute for me"))!;
    muteBtn.click();
    expect(handlers.setPeerMuted).toHaveBeenCalledWith("p1", true);

    const slider = dialog.querySelector('input[type="range"]') as HTMLInputElement;
    slider.value = "40";
    slider.dispatchEvent(new Event("input"));
    expect(handlers.setPeerVolume).toHaveBeenCalledWith("p1", 0.4);

    buttons.find((b) => b.textContent?.includes("Poke"))!.click();
    expect(handlers.pokePeer).toHaveBeenCalledWith("p1");
    await fixture.whenStable();
    expect(root.querySelector("#groupPeerPopover")).toBeNull();
    expect(document.activeElement).toBe(chipBtn);

    chipBtn.click();
    await fixture.whenStable();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await fixture.whenStable();
    expect(root.querySelector("#groupPeerPopover")).toBeNull();
    expect(document.activeElement).toBe(chipBtn);

    chipBtn.click();
    await fixture.whenStable();
    [...root.querySelectorAll("#groupPeerPopover button")]
      .find((b) => b.textContent?.includes("Whisper"))!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(handlers.whisperPeer).toHaveBeenCalledWith("p1");

    chipBtn.click();
    await fixture.whenStable();
    [...root.querySelectorAll("#groupPeerPopover button")]
      .find((b) => b.textContent?.includes("Profile"))!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(handlers.openProfile).toHaveBeenCalledWith("p1");
  });

  it("offers a quick View shared screen action in the presenter popover when minimized", async () => {
    await TestBed.configureTestingModule({ imports: [GroupStripComponent] }).compileComponents();
    const fixture = TestBed.createComponent(GroupStripComponent);
    presenterBridge.setPresenter({ peerId: "p1", name: "Mia" });
    presenterBridge.show();
    presenterBridge.setMinimized(true);
    voiceBridge.setOfficeVisible(true);
    voiceBridge.setSnapshot({
      active: true,
      label: "Pod 1",
      space: "pod1",
      otherCount: 1,
      members: [
        {
          id: "me",
          name: "Me",
          hue: "hsl(200,50%,45%)",
          isMe: true,
          micLive: false,
          speaking: false,
        },
        {
          id: "p1",
          name: "Mia",
          hue: "hsl(10,60%,45%)",
          isMe: false,
          micLive: true,
          speaking: false,
        },
      ],
      speakingIds: [],
    });
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    (root.querySelector("button.group-chip:not(:disabled)") as HTMLButtonElement).click();
    await fixture.whenStable();
    const viewBtn = [...root.querySelectorAll<HTMLButtonElement>("#groupPeerPopover button")].find(
      (b) => b.textContent?.includes("View shared screen")
    );
    expect(viewBtn).toBeTruthy();
    viewBtn!.click();
    await fixture.whenStable();
    expect(presenterBridge.minimized()).toBe(false);
    expect(presenterBridge.focusMode()).toBe(true);
    expect(root.querySelector("#groupPeerPopover")).toBeNull();
  });
});
