import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accountBridge } from "./account-bridge";
import { audioBridge } from "./audio-bridge";
import { avatarMenuBridge } from "./avatar-menu-bridge";
import { bookingBridge } from "./booking-bridge";
import { cabinetBridge } from "./cabinet-bridge";
import { chatBridge } from "./chat-bridge";
import { customizerBridge } from "./customizer-bridge";
import { editorLauncherBridge } from "./editor-launcher-bridge";
import { miniModeBridge } from "./mini-mode/mini-mode-bridge";
import { overlayBridge } from "./overlay-bridge";
import { podDecorBridge } from "./pod-decor/pod-decor-bridge";
import { presenterBridge } from "./presenter-bridge";
import { selfCardBridge } from "./self-card-bridge";
import { resetAppSession, setAppOfficeVisible } from "./session-bridges";
import { statusBridge } from "./status-bridge";
import { toastBridge } from "./toast-bridge";
import { voiceBridge } from "./voice-bridge";

describe("session bridge fan-out", () => {
  beforeEach(() => resetAppSession());
  afterEach(() => resetAppSession());

  it("flips office visibility for every gated bridge together", () => {
    setAppOfficeVisible(true);
    expect(chatBridge.officeVisible()).toBe(true);
    expect(selfCardBridge.officeVisible()).toBe(true);
    expect(voiceBridge.officeVisible()).toBe(true);
    expect(statusBridge.officeVisible()).toBe(true);
    expect(overlayBridge.officeVisible()).toBe(true);
    expect(toastBridge.officeVisible()).toBe(true);

    setAppOfficeVisible(false);
    expect(chatBridge.officeVisible()).toBe(false);
    expect(selfCardBridge.officeVisible()).toBe(false);
    expect(voiceBridge.officeVisible()).toBe(false);
    expect(statusBridge.officeVisible()).toBe(false);
    expect(overlayBridge.officeVisible()).toBe(false);
    expect(toastBridge.officeVisible()).toBe(false);
  });

  it("resets all session bridges once, including Mini mode, presenter and account", () => {
    setAppOfficeVisible(true);
    chatBridge.openLedger();
    chatBridge.setGuest(true);
    chatBridge.bumpUnread("region");
    chatBridge.selectTab("whisper");
    chatBridge.setActiveThreadKey("dm:alex:maya");
    chatBridge.setWhisper("Maya", { status: "online", username: "maya" });
    chatBridge.setReplyingTo({ id: "n-1", who: "Maya", text: "hi" });
    chatBridge.openQuickChat();
    chatBridge.setDmThreads([
      {
        threadKey: "dm:alex:maya",
        isGroup: false,
        members: ["alex", "maya"],
        title: "Maya",
        hue: "hsl(50,50%,50%)",
        online: true,
        lastText: "hi",
        lastWho: "Maya",
        lastTs: 1,
        lastHasAttachment: false,
        unread: 1,
      },
    ]);
    chatBridge.openSearch();
    chatBridge.setSearchQuery("needle");
    cabinetBridge.show();
    cabinetBridge.selectTab("invites");
    cabinetBridge.setRole(false, true);
    bookingBridge.requestOpen("pod1_desk");
    avatarMenuBridge.show({ id: "p1", name: "Maya", hue: "h", anchor: { x: 1, y: 2 } });
    selfCardBridge.setProfile("Maya", "h", false, true, true);
    selfCardBridge.setMediaState(true, true, true);
    selfCardBridge.setModeration(true, true);
    selfCardBridge.setShareRequests([{ id: "p2", name: "Maya", hue: "hsl(50,50%,50%)" }]);
    selfCardBridge.setShareStartPopoverOpen(true);
    selfCardBridge.setSharePreviewLive(false);
    selfCardBridge.setShareRequestPending(true);
    selfCardBridge.setShareRequestApproved(true);
    selfCardBridge.setShareAudiencePreview(2, "Pod 1");
    customizerBridge.show("c1look");
    audioBridge.open.set(true);
    audioBridge.setPreferences({
      inputDeviceId: "mic-1",
      outputVolume: 0.4,
      pttEnabled: true,
      chimeEnabled: false,
      noiseSuppression: false,
      echoCancellation: false,
    });
    audioBridge.setDevices([{ deviceId: "mic-1", label: "Desk Mic" }]);
    audioBridge.setMicState("active");
    audioBridge.setMicLevel(0.8);
    voiceBridge.setSnapshot({
      active: true,
      label: "In voice",
      space: "Pod 1",
      otherCount: 1,
      members: [],
      speakingIds: ["p1"],
      ownRole: "listener",
      listenOnly: true,
      stage: {
        active: true,
        region: "Pod 1",
        speakers: [],
        queue: [],
        maxSpeakers: 2,
        listeningCount: 1,
      },
    });
    voiceBridge.setPeerPlayback("p1", 0.3, true);
    presenterBridge.show();
    presenterBridge.setPresenter({ peerId: "p1", name: "Maya" });
    presenterBridge.setZoomLevel(150);
    presenterBridge.setPipActive(true);
    presenterBridge.setMinimized(true);
    statusBridge.setRegion("Pod 1");
    statusBridge.setOccupancy(2, 5);
    statusBridge.setClaim("Claim Pod 1", true, false);
    statusBridge.setAuthoredLock(true, true, "Unlock pod", "Pod 1");
    statusBridge.setDecorate(true, "pod1");
    statusBridge.setKnockTarget({ region: "pod1", podName: "Pod 1", ownerName: "Maya" });
    statusBridge.setKnockPending("pod1");
    statusBridge.setKeeperTarget({ region: "pod1", podName: "Pod 1", ownerName: "Maya" });
    statusBridge.setGearVisible(true);
    statusBridge.setEditorVisible(true);
    statusBridge.setSelfPresence("dnd", "heads-down");
    statusBridge.setWorldStatus("Room details ready", true);
    statusBridge.setConnection({ phase: "reconnecting", attempt: 3 });
    overlayBridge.plaques.set([{ id: "pod1", base: "POD 1", label: "Pod 1", small: false }]);
    overlayBridge.setHoverRegion("pod1");
    overlayBridge.setZoomDisabled("in", true);
    overlayBridge.setZoomDisabled("out", true);
    overlayBridge.setVoiceRing(true, "#abcdef");
    overlayBridge.setTooltip({ name: "Desk", id: "pod1_desk", left: 1, top: 2 });
    podDecorBridge.open.set(true);
    podDecorBridge.region.set("pod1");
    podDecorBridge.selection.set({ kind: "rug", id: "rug" });
    podDecorBridge.saving.set(true);
    toastBridge.show("Saved");
    accountBridge.show({ name: "Maya", hue: "h", isAdmin: false });
    miniModeBridge.setOpen(true);
    miniModeBridge.setError("failed");
    const closeTokenBefore = editorLauncherBridge.closeToken();

    resetAppSession();

    expect(chatBridge.ledgerOpen()).toBe(false);
    expect(chatBridge.guest()).toBe(false);
    expect(chatBridge.tabUnread()).toEqual({ everyone: 0, nearby: 0, region: 0, whisper: 0 });
    expect(chatBridge.officeVisible()).toBe(false);
    expect(chatBridge.activeTab()).toBe("nearby");
    expect(chatBridge.activeThreadKey()).toBeNull();
    expect(chatBridge.whisperName()).toBeNull();
    expect(chatBridge.replyingTo()).toBeNull();
    expect(chatBridge.quickChatOpen()).toBe(false);
    expect(chatBridge.dmThreads()).toEqual([]);
    expect(chatBridge.searchOpen()).toBe(false);
    expect(chatBridge.searchQuery()).toBe("");
    expect(chatBridge.searchResults()).toEqual([]);
    expect(cabinetBridge.open()).toBe(false);
    expect(cabinetBridge.activeTab()).toBe("people");
    expect(cabinetBridge.keeper()).toBe(true);
    expect(cabinetBridge.moderator()).toBe(false);
    expect(bookingBridge.open()).toBe(false);
    expect(bookingBridge.prefillDesk()).toBeNull();
    expect(avatarMenuBridge.open()).toBe(false);
    expect(avatarMenuBridge.target()).toBeNull();
    expect(selfCardBridge.name()).toBe("you");
    expect(selfCardBridge.isModerator()).toBe(false);
    expect(selfCardBridge.isGuest()).toBe(false);
    expect(selfCardBridge.moderationMuted()).toBe(false);
    expect(selfCardBridge.moderationTimedOut()).toBe(false);
    expect(selfCardBridge.canTalk()).toBe(false);
    expect(selfCardBridge.micLive()).toBe(false);
    expect(selfCardBridge.shareLive()).toBe(false);
    expect(selfCardBridge.sharePreviewLive()).toBe(true);
    expect(selfCardBridge.shareRequests()).toEqual([]);
    expect(selfCardBridge.shareRequestPending()).toBe(false);
    expect(selfCardBridge.shareRequestApproved()).toBe(false);
    expect(selfCardBridge.shareStartPopoverOpen()).toBe(false);
    expect(selfCardBridge.shareAudiencePreviewCount()).toBeNull();
    expect(selfCardBridge.shareAudiencePreviewScope()).toBe("");
    expect(customizerBridge.visible()).toBe(false);
    expect(customizerBridge.activeTab()).toBe("preset");
    expect(audioBridge.open()).toBe(false);
    expect(audioBridge.micLevel()).toBe(0);
    expect(audioBridge.devices()).toEqual([]);
    expect(audioBridge.inputDeviceId()).toBeUndefined();
    expect(audioBridge.outputVolume()).toBe(1);
    expect(audioBridge.pttEnabled()).toBe(false);
    expect(audioBridge.chimeEnabled()).toBe(true);
    expect(audioBridge.noiseSuppression()).toBe(true);
    expect(audioBridge.echoCancellation()).toBe(true);
    expect(audioBridge.micState()).toBe("idle");
    expect(voiceBridge.active()).toBe(false);
    expect(voiceBridge.members()).toEqual([]);
    expect(voiceBridge.speakingIds()).toEqual([]);
    expect(voiceBridge.ownRole()).toBe("active");
    expect(voiceBridge.listenOnly()).toBe(false);
    expect(voiceBridge.stage()).toBeNull();
    expect(voiceBridge.peerVolumes().size).toBe(0);
    expect(voiceBridge.peerMutedIds().size).toBe(0);
    expect(presenterBridge.visible()).toBe(false);
    expect(presenterBridge.presenterId()).toBeNull();
    expect(presenterBridge.zoomLevel()).toBe("fit");
    expect(presenterBridge.pipActive()).toBe(false);
    expect(presenterBridge.minimized()).toBe(false);
    expect(statusBridge.regionName()).toBe("Open floor");
    expect(statusBridge.occupancyCount()).toBe(0);
    expect(statusBridge.claimHidden()).toBe(true);
    expect(statusBridge.claimLocked()).toBe(false);
    expect(statusBridge.claimLabel()).toBe("Claim pod");
    expect(statusBridge.lockVisible()).toBe(false);
    expect(statusBridge.lockLocked()).toBe(false);
    expect(statusBridge.lockRegion()).toBeNull();
    expect(statusBridge.lockLabel()).toBe("Lock pod");
    expect(statusBridge.decorateVisible()).toBe(false);
    expect(statusBridge.decorateRegion()).toBeNull();
    expect(statusBridge.knockTarget()).toBeNull();
    expect(statusBridge.knockPending()).toBeNull();
    expect(statusBridge.keeperTarget()).toBeNull();
    expect(statusBridge.gearVisible()).toBe(false);
    expect(statusBridge.editorVisible()).toBe(false);
    expect(statusBridge.selfStatus()).toBe("online");
    expect(statusBridge.selfStatusText()).toBe("");
    expect(statusBridge.worldStatusVisible()).toBe(false);
    expect(statusBridge.connectionPhase()).toBe("connecting");
    expect(statusBridge.connectionAttempt()).toBe(0);
    expect(overlayBridge.plaques()).toEqual([]);
    expect(overlayBridge.hoverRegion()).toBeNull();
    expect(overlayBridge.zoomInDisabled()).toBe(false);
    expect(overlayBridge.zoomOutDisabled()).toBe(false);
    expect(overlayBridge.voiceRingOn()).toBe(false);
    expect(overlayBridge.voiceRingColor()).toBeNull();
    expect(overlayBridge.tooltip()).toBeNull();
    expect(podDecorBridge.open()).toBe(false);
    expect(podDecorBridge.region()).toBeNull();
    expect(podDecorBridge.selection()).toBeNull();
    expect(podDecorBridge.saving()).toBe(false);
    expect(podDecorBridge.thumbs()).toBeNull();
    expect(toastBridge.toasts()).toEqual([]);
    expect(accountBridge.open()).toBe(false);
    expect(accountBridge.profile()).toBeNull();
    expect(miniModeBridge.open()).toBe(false);
    expect(miniModeBridge.error()).toBeNull();
    expect(editorLauncherBridge.closeToken()).toBeGreaterThan(closeTokenBefore);
  });
});
