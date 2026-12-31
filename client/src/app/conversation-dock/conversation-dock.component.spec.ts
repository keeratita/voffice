import { TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BOOKING_BRIDGE, BookingBridge } from "../booking-bridge";
import { CHAT_BRIDGE, ChatBridge } from "../chat-bridge";
import { MINI_MODE_BRIDGE, MiniModeBridge } from "../mini-mode/mini-mode-bridge";
import { SELF_CARD_BRIDGE, SelfCardBridge } from "../self-card-bridge";
import { STATUS_BRIDGE, StatusBridge } from "../status-bridge";
import { VOICE_BRIDGE, VoiceBridge } from "../voice-bridge";
import { ConversationDockComponent } from "./conversation-dock.component";

describe("ConversationDockComponent", () => {
  let selfBridge: SelfCardBridge;
  let voiceBridge: VoiceBridge;
  let statusBridge: StatusBridge;
  let chatBridge: ChatBridge;
  let bookingBridge: BookingBridge;
  let miniBridge: MiniModeBridge;
  let miniOpens: number;

  beforeEach(async () => {
    selfBridge = new SelfCardBridge();
    voiceBridge = new VoiceBridge();
    statusBridge = new StatusBridge();
    chatBridge = new ChatBridge();
    bookingBridge = new BookingBridge();
    miniBridge = new MiniModeBridge();
    miniOpens = 0;
    miniBridge.setSupported(true);
    miniBridge.register({
      requestOpen: () => {
        miniOpens++;
      },
      requestClose: () => {},
    });
    selfBridge.setOfficeVisible(true);
    selfBridge.setMediaState(true, false, false);
    chatBridge.setOfficeVisible(true);

    await TestBed.configureTestingModule({
      imports: [ConversationDockComponent],
      providers: [
        { provide: SELF_CARD_BRIDGE, useValue: selfBridge },
        { provide: VOICE_BRIDGE, useValue: voiceBridge },
        { provide: STATUS_BRIDGE, useValue: statusBridge },
        { provide: CHAT_BRIDGE, useValue: chatBridge },
        { provide: BOOKING_BRIDGE, useValue: bookingBridge },
        { provide: MINI_MODE_BRIDGE, useValue: miniBridge },
      ],
    }).compileComponents();
  });

  it("toggles mic on button click and M shortcut outside inputs", async () => {
    const onMic = vi.fn();
    selfBridge.register({ mic: onMic });
    const fixture = TestBed.createComponent(ConversationDockComponent);
    await fixture.whenStable();

    const micBtn = fixture.nativeElement.querySelector("#dockMicBtn") as HTMLButtonElement;
    micBtn.click();
    expect(onMic).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "m" }));
    expect(onMic).toHaveBeenCalledTimes(2);
  });

  it("starts share directly on 1 click when idle, or prompts takeover if occupied", async () => {
    const onShare = vi.fn();
    selfBridge.register({ share: onShare });
    const fixture = TestBed.createComponent(ConversationDockComponent);
    await fixture.whenStable();

    const shareBtn = fixture.nativeElement.querySelector("#dockShareBtn") as HTMLButtonElement;
    shareBtn.click();
    expect(onShare).toHaveBeenCalledTimes(1);
    expect(selfBridge.shareStartPopoverOpen()).toBe(false);

    selfBridge.setActivePresenterName("Mia");
    await fixture.whenStable();
    shareBtn.click();
    expect(selfBridge.shareStartPopoverOpen()).toBe(true);
    expect(onShare).toHaveBeenCalledTimes(1);
  });

  it("renders slim Presenter Pill and non-hidden hand-over banner when sharing", async () => {
    const respond = vi.fn();
    selfBridge.register({ respondShareRequest: respond });
    selfBridge.setMediaState(true, false, true);
    selfBridge.setShareRequests([{ id: "p_2", name: "Bob", hue: "hsl(20,55%,45%)" }]);
    const fixture = TestBed.createComponent(ConversationDockComponent);
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector("#presenterPill")).not.toBeNull();
    const banner = fixture.nativeElement.querySelector("#dockShareRequests") as HTMLElement;
    expect(banner.textContent).toContain("Bob wants to present");
    (banner.querySelector(".primary") as HTMLButtonElement).click();
    expect(respond).toHaveBeenCalledWith("p_2", true);
  });
  it("guards the M shortcut against repeats, typing/select focus and open modals", async () => {
    const onMic = vi.fn();
    selfBridge.register({ mic: onMic });
    const fixture = TestBed.createComponent(ConversationDockComponent);
    await fixture.whenStable();
    const pressM = (init: KeyboardEventInit = {}) =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "m", ...init }));

    pressM();
    expect(onMic).toHaveBeenCalledTimes(1);
    pressM({ repeat: true });
    expect(onMic).toHaveBeenCalledTimes(1);

    const input = document.createElement("input");
    const select = document.createElement("select");
    document.body.appendChild(input);
    document.body.appendChild(select);
    try {
      input.focus();
      pressM();
      expect(onMic).toHaveBeenCalledTimes(1);
      select.focus();
      pressM();
      expect(onMic).toHaveBeenCalledTimes(1);
    } finally {
      input.remove();
      select.remove();
    }

    const modal = document.createElement("div");
    modal.className = "modal";
    const modalButton = document.createElement("button");
    modal.appendChild(modalButton);
    document.body.appendChild(modal);
    try {
      modalButton.focus();
      pressM();
      expect(onMic).toHaveBeenCalledTimes(1);
    } finally {
      modal.remove();
    }

    pressM();
    expect(onMic).toHaveBeenCalledTimes(2);
    expect(fixture.componentInstance.visible()).toBe(true);
  });

  it("returns focus to the trigger when a popover closes with Escape or a selection", async () => {
    const onPresence = vi.fn();
    statusBridge.register({ setPresence: onPresence });
    const fixture = TestBed.createComponent(ConversationDockComponent);
    await fixture.whenStable();
    const statusBtn = fixture.nativeElement.querySelector("#dockStatusBtn") as HTMLButtonElement;
    expect(statusBtn.getAttribute("aria-controls")).toBe("dockStatusPopover");
    statusBtn.click();
    await fixture.whenStable();
    const popover = fixture.nativeElement.querySelector("#dockStatusPopover") as HTMLElement;
    expect(popover).toBeTruthy();
    const firstChoice = popover.querySelector<HTMLButtonElement>(".dock-pop-action")!;
    firstChoice.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector("#dockStatusPopover")).toBeNull();
    expect(document.activeElement).toBe(statusBtn);

    statusBtn.click();
    await fixture.whenStable();
    const again = fixture.nativeElement.querySelector("#dockStatusPopover") as HTMLElement;
    const choices = [...again.querySelectorAll<HTMLButtonElement>(".dock-pop-action")];
    const dnd = choices.find((button) => button.textContent?.includes("Do not disturb"))!;
    dnd.focus();
    dnd.click();
    await fixture.whenStable();
    expect(onPresence).toHaveBeenCalledWith("dnd", "");
    expect(document.activeElement).toBe(statusBtn);
    expect(fixture.nativeElement.querySelector("#dockStatusPopover")).toBeNull();
  });

  it("exposes locked share state, one-click quality, booking/mini entry and presence aria state", async () => {
    const qualities = vi.fn();
    selfBridge.register({ setShareQuality: qualities });
    const fixture = TestBed.createComponent(ConversationDockComponent);
    await fixture.whenStable();
    const shareBtn = fixture.nativeElement.querySelector("#dockShareBtn") as HTMLButtonElement;
    expect(shareBtn.getAttribute("aria-disabled")).toBe("false");

    selfBridge.setMediaState(false, false, false);
    await fixture.whenStable();
    expect(shareBtn.getAttribute("aria-disabled")).toBe("true");
    expect(shareBtn.getAttribute("aria-label")).toContain("Screen share locked");

    selfBridge.setMediaState(true, false, false);
    await fixture.whenStable();
    const shareCaret = fixture.nativeElement.querySelector("#dockShareCaret") as HTMLButtonElement;
    expect(shareCaret.getAttribute("aria-controls")).toBe("dockSharePopover");
    shareCaret.click();
    await fixture.whenStable();
    const qualityButton = fixture.nativeElement.querySelector(
      "#dockSharePopover .dock-pop-action"
    ) as HTMLButtonElement;
    qualityButton.click();
    await fixture.whenStable();
    expect(qualities).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.querySelector("#dockSharePopover")).toBeNull();

    (fixture.nativeElement.querySelector("#dockStatusBtn") as HTMLButtonElement).click();
    await fixture.whenStable();
    const bookingBtn = fixture.nativeElement.querySelector("#dockBookingBtn") as HTMLButtonElement;
    bookingBtn.click();
    await fixture.whenStable();
    expect(bookingBridge.open()).toBe(true);

    (fixture.nativeElement.querySelector("#dockStatusBtn") as HTMLButtonElement).click();
    await fixture.whenStable();
    const miniBtn = fixture.nativeElement.querySelector("#dockMiniModeBtn") as HTMLButtonElement;
    miniBtn.click();
    await fixture.whenStable();
    expect(miniOpens).toBe(1);
    expect(fixture.nativeElement.querySelector("#dockStatusPopover")).toBeNull();
  });

  it("drives Gather-style presenter bar controls (audience, audio, switch, live quality, pin, preview, stop) and banners", async () => {
    const handlers = {
      share: vi.fn(),
      replaceShare: vi.fn(),
      toggleShareAudio: vi.fn(),
      setShareQuality: vi.fn((q) => selfBridge.setShareQuality(q)),
      setSharePinMovement: vi.fn((p) => selfBridge.setSharePinMovement(p)),
      cancelShareRequest: vi.fn(() => selfBridge.setShareRequestPending(false)),
    };
    selfBridge.register(handlers);
    const fixture = TestBed.createComponent(ConversationDockComponent);
    const root = fixture.nativeElement as HTMLElement;

    // Pending & approved takeover banners above the dock.
    selfBridge.setActivePresenterName("Maya");
    selfBridge.setShareRequestPending(true);
    await fixture.whenStable();
    expect(root.querySelector("#dockSharePending")?.textContent).toContain(
      "Waiting for Maya to hand over"
    );
    (root.querySelector("#dockCancelShareRequest") as HTMLButtonElement).click();
    expect(handlers.cancelShareRequest).toHaveBeenCalledTimes(1);

    selfBridge.setShareRequestApproved(true);
    selfBridge.setShareGrantSecondsLeft(75);
    await fixture.whenStable();
    const approved = root.querySelector("#dockShareApproved") as HTMLElement;
    expect(approved.textContent).toContain("Your turn to share");
    expect(approved.textContent).toContain("1:15");
    (approved.querySelector(".primary") as HTMLButtonElement).click();
    expect(handlers.share).toHaveBeenCalledTimes(1);

    // Active presenter bar with live audience popover, audio, switch, quality, pin, preview, stop.
    selfBridge.setShareRequestApproved(false);
    selfBridge.setMediaState(true, true, true);
    selfBridge.setShareAudio(true, false);
    selfBridge.setShareAudience(2, "West Lounge", ["Alex", "Lee"]);
    await fixture.whenStable();

    (root.querySelector("#dockShareAudienceBtn") as HTMLButtonElement).click();
    await fixture.whenStable();
    const audPop = root.querySelector("#dockShareAudiencePopover") as HTMLElement;
    expect(audPop).toBeTruthy();
    expect(audPop.textContent).toContain("Visible to 2 in West Lounge");
    expect(audPop.textContent).toContain("Alex");
    expect(audPop.textContent).toContain("Lee");

    (root.querySelector("#dockShareQualityBtn") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(root.querySelector("#dockPresenterQualityPopover")).toBeTruthy();
    (root.querySelector("#dockLiveQuality-sharp") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(handlers.setShareQuality).toHaveBeenCalledWith("sharp");
    expect(root.querySelector("#dockShareQualityBtn")?.textContent).toContain("1080p");

    (root.querySelector("#dockShareAudioBtn") as HTMLButtonElement).click();
    (root.querySelector("#dockShareReplaceBtn") as HTMLButtonElement).click();
    (root.querySelector("#dockSharePinBtn") as HTMLButtonElement).click();
    (root.querySelector("#dockSharePreviewBtn") as HTMLButtonElement).click();
    (root.querySelector("#dockShareStopBtn") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(handlers.toggleShareAudio).toHaveBeenCalledTimes(1);
    expect(handlers.replaceShare).toHaveBeenCalledTimes(1);
    expect(handlers.setSharePinMovement).toHaveBeenCalledWith(true);
    expect(selfBridge.sharePreviewCollapsed()).toBe(true);
    expect(handlers.share).toHaveBeenCalledTimes(2);
  });
});
