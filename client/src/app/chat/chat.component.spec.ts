import { TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_BRIDGE, ChatBridge, type ChatHandlers, type ChatNoteView } from "../chat-bridge";
import type { AttachmentWire } from "../../wire";
import { ChatComponent } from "./chat.component";

function makeNote(overrides: Partial<ChatNoteView> = {}): ChatNoteView {
  return {
    key: overrides.key ?? 1,
    id: overrides.id ?? "n-1",
    ts: overrides.ts ?? 1_700_000_000_000,
    status: overrides.status ?? "sent",
    kind: overrides.kind ?? "nearby",
    me: overrides.me ?? false,
    who: overrides.who ?? "Maya",
    hue: overrides.hue ?? "hsl(30,55%,45%)",
    text: overrides.text ?? "hello",
    ...overrides,
  };
}

describe("ChatComponent (Here | Messages rail)", () => {
  let bridge: ChatBridge;
  let handlers: Partial<ChatHandlers>;

  beforeEach(async () => {
    bridge = new ChatBridge();
    handlers = {
      open: vi.fn(),
      selectTab: vi.fn(),
      send: vi.fn(),
      editMessage: vi.fn(),
      deleteMessage: vi.fn(),
      reaction: vi.fn(),
      search: vi.fn(),
      uploadAttachment: vi.fn(async () => ({
        id: "e_123",
        mime: "image/png" as const,
        width: 320,
        height: 240,
      })),
      clearWhisper: vi.fn(),
      refreshDirectory: vi.fn(),
      whisperMember: vi.fn(),
      whisperGroup: vi.fn(),
      replyWhisper: vi.fn(),
      selectThread: vi.fn(),
      backToInbox: vi.fn(),
      refreshDmThreads: vi.fn(),
      typing: vi.fn(),
      sendQuickChat: vi.fn(),
      loadOlderHistory: vi.fn(),
    };
    bridge.register(handlers);
    bridge.setOfficeVisible(true);
    bridge.setReachCounts({ nearby: 2, region: 3, everyone: 5 });

    await TestBed.configureTestingModule({
      imports: [ChatComponent],
      providers: [{ provide: CHAT_BRIDGE, useValue: bridge }],
    }).compileComponents();
  });

  it("renders the 2-tab Here | Messages rail (no Everyone tab) and swaps Nearby ⇄ Region on doorway cross", async () => {
    const fixture = TestBed.createComponent(ChatComponent);
    bridge.openLedger();
    await fixture.whenStable();

    const tabs = [...fixture.nativeElement.querySelectorAll(".ltab")] as HTMLButtonElement[];
    expect(tabs.map((t) => t.dataset.tab)).toEqual(["nearby", "whisper"]);
    expect(tabs.map((t) => t.textContent?.trim())).toEqual(["Nearby", "Messages"]);
    expect(fixture.nativeElement.querySelector('[data-tab="everyone"]')).toBeNull();

    // Stepping into a Region swaps Slot 1 to `Region · Pod 3` without hijacking Messages.
    bridge.setRoomName("Pod 3", "pod3");
    await fixture.whenStable();
    expect(bridge.activeTab()).toBe("region");
    expect(fixture.nativeElement.querySelector("#ltab-region")?.textContent).toContain(
      "Region · Pod 3"
    );

    // Switching to Messages and stepping back to open floor keeps Messages open.
    bridge.selectTab("whisper");
    bridge.setRoomName(null, null);
    await fixture.whenStable();
    expect(bridge.activeTab()).toBe("whisper");
    expect(fixture.nativeElement.querySelector("#ltab-nearby")).not.toBeNull();
  });

  it("opens Messages onto the DM Inbox, filters rows, opens + New DM picker, and isolates thread views", async () => {
    bridge.setDmThreads([
      {
        threadKey: "dm:alex:maya",
        isGroup: false,
        members: ["alex", "maya"],
        title: "Maya",
        hue: "hsl(30,55%,45%)",
        online: true,
        lastText: "Review the spec?",
        lastWho: "Maya",
        lastTs: 1_700_000_000_000,
        lastHasAttachment: false,
        unread: 2,
      },
      {
        threadKey: "group:g1",
        isGroup: true,
        members: ["alex", "bob", "lee"],
        title: "Bob, Lee",
        hue: "hsl(140,55%,45%)",
        online: false,
        lastText: "Sync at noon",
        lastWho: "Bob",
        lastTs: 1_700_000_000_500,
        lastHasAttachment: false,
        unread: 0,
      },
    ]);
    bridge.openLedger();
    bridge.selectTab("whisper");
    const fixture = TestBed.createComponent(ChatComponent);
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector("#dmInbox")).not.toBeNull();
    expect(fixture.nativeElement.querySelectorAll(".dm-thread-row")).toHaveLength(2);

    // Filter inbox conversations.
    const search = fixture.nativeElement.querySelector("#dmInboxSearch") as HTMLInputElement;
    search.value = "spec";
    search.dispatchEvent(new Event("input"));
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelectorAll(".dm-thread-row")).toHaveLength(1);

    // Select a thread → isolated thread view with Back button.
    (fixture.nativeElement.querySelector(".dm-thread-row") as HTMLButtonElement).click();
    expect(handlers.selectThread).toHaveBeenCalledWith("dm:alex:maya");

    bridge.setWhisper("Maya", { status: "online", username: "maya" });
    bridge.setActiveThreadKey("dm:alex:maya");
    bridge.setHistoryState(true, false);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector("#dmInbox")).toBeNull();
    expect(fixture.nativeElement.querySelector("#dmBackBtn")).not.toBeNull();
    expect(fixture.nativeElement.querySelector("#loadOlderHistory")).not.toBeNull();
    (fixture.nativeElement.querySelector("#loadOlderHistory") as HTMLButtonElement).click();
    expect(handlers.loadOlderHistory).toHaveBeenCalledTimes(1);

    // Back button returns to Inbox.
    (fixture.nativeElement.querySelector("#dmBackBtn") as HTMLButtonElement).click();
    expect(handlers.backToInbox).toHaveBeenCalledTimes(1);

    // `+ New DM` opens the colleague/group picker.
    bridge.setWhisper(null);
    bridge.setActiveThreadKey(null);
    await fixture.whenStable();
    (fixture.nativeElement.querySelector("#newDmBtn") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector("#whisperPicker")).not.toBeNull();
    expect(handlers.refreshDirectory).toHaveBeenCalled();
  });

  it("supports replyTo quote-replies, unread divider, typing indicator, and hover action pill", async () => {
    bridge.openLedger();
    bridge.setFirstUnreadId("n-2");
    bridge.setTypingUsers(["Maya"]);
    bridge.notes.set([
      makeNote({ key: 1, id: "n-1", who: "Alex", me: true, text: "First note" }),
      makeNote({ key: 2, id: "n-2", who: "Maya", me: false, text: "Reply me", replyTo: "n-1" }),
    ]);
    const fixture = TestBed.createComponent(ChatComponent);
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector(".unread-divider")?.textContent).toContain(
      "New messages"
    );
    expect(fixture.nativeElement.querySelector("#typingStrip")?.textContent).toContain(
      "Maya is typing…"
    );
    expect(fixture.nativeElement.querySelector(".note-quote")?.textContent).toContain(
      "Alex: First note"
    );

    // Clicking quote-reply opens the reply bar and sends `replyTo` on submit.
    const replyBtn = fixture.nativeElement.querySelector(
      '[data-message-id="n-2"] .note-reply-btn'
    ) as HTMLButtonElement;
    replyBtn.click();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector("#composerReplyBar")?.textContent).toContain(
      "Maya: Reply me"
    );

    const input = fixture.nativeElement.querySelector("#chatInput") as HTMLInputElement;
    input.value = "Got it!";
    input.dispatchEvent(new Event("input"));
    expect(handlers.typing).toHaveBeenCalledWith(true);
    (fixture.nativeElement.querySelector("#sendBtn") as HTMLButtonElement).click();
    expect(handlers.send).toHaveBeenCalledWith("Got it!", undefined, "n-2");
    expect(bridge.replyingTo()).toBeNull();
  });

  it("opens `/` quick-chat bar on the map, sends to Here on Enter, and closes on Escape", async () => {
    bridge.closeLedger();
    bridge.setRoomName("Pod 3", "pod3");
    const fixture = TestBed.createComponent(ChatComponent);
    await fixture.whenStable();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "/" }));
    await fixture.whenStable();
    const bar = fixture.nativeElement.querySelector("#quickChatBar") as HTMLElement;
    expect(bar).not.toBeNull();
    expect(bar.textContent).toContain("To Pod 3");

    const input = fixture.nativeElement.querySelector("#quickChatInput") as HTMLInputElement;
    input.value = "Be right there";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await fixture.whenStable();
    expect(handlers.sendQuickChat).toHaveBeenCalledWith("Be right there");
    expect(bridge.quickChatOpen()).toBe(false);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "/" }));
    await fixture.whenStable();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await fixture.whenStable();
    expect(bridge.quickChatOpen()).toBe(false);
  });

  it("locks zero-nearby Send, preserves unread total without Everyone, and passes ephemeral/dm upload scopes", async () => {
    bridge.setReachCounts({ nearby: 0, region: 0, everyone: 5 });
    bridge.bumpUnread("everyone");
    bridge.bumpUnread("nearby");
    bridge.bumpUnread("whisper");
    expect(bridge.unread()).toBe(2);

    bridge.openLedger();
    const fixture = TestBed.createComponent(ChatComponent);
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector("#chatReachStrip")?.textContent).toContain(
      "Walk near someone or enter a room to chat"
    );
    expect((fixture.nativeElement.querySelector("#sendBtn") as HTMLButtonElement).disabled).toBe(
      true
    );

    // Ephemeral upload on `Here` (`nearby`).
    const file = new File([new Uint8Array([1, 2, 3])], "pic.png", { type: "image/png" });
    const fileInput = fixture.nativeElement.querySelector("#chatImageInput") as HTMLInputElement;
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    fileInput.dispatchEvent(new Event("change"));
    await fixture.whenStable();
    expect(handlers.uploadAttachment).toHaveBeenCalledWith(
      file,
      "ephemeral",
      expect.any(AbortSignal)
    );
  });

  it("allows own edit/delete in both Here and Messages, and hides them on others' notes", async () => {
    bridge.openLedger();
    bridge.notes.set([
      makeNote({ key: 1, id: "w-me", kind: "whisper", me: true, who: "Alex", text: "my dm" }),
      makeNote({ key: 2, id: "w-other", kind: "whisper", me: false, who: "Maya", text: "her dm" }),
    ]);
    bridge.selectTab("whisper");
    bridge.setWhisper("Maya", { status: "online", username: "maya" });
    bridge.setActiveThreadKey("dm:alex:maya");
    const fixture = TestBed.createComponent(ChatComponent);
    await fixture.whenStable();

    expect(
      fixture.nativeElement.querySelector('[data-message-id="w-me"] .note-edit-btn')
    ).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('[data-message-id="w-me"] .note-delete-btn')
    ).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('[data-message-id="w-other"] .note-edit-btn')
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector('[data-message-id="w-other"] .note-delete-btn')
    ).toBeNull();
  });
  it("preserves unread counts across doorway swaps while the ledger is closed", async () => {
    bridge.bumpUnread("nearby");
    bridge.bumpUnread("nearby");
    const fixture = TestBed.createComponent(ChatComponent);
    await fixture.whenStable();
    expect(bridge.activeTab()).toBe("nearby");
    expect(bridge.tabUnread().nearby).toBe(2);

    bridge.setRoomName("Pod 3", "pod3");
    await fixture.whenStable();
    expect(bridge.activeTab()).toBe("region");
    expect(bridge.tabUnread().nearby).toBe(2);
    expect(handlers.selectTab).not.toHaveBeenCalled();

    bridge.setRoomName(null, null);
    await fixture.whenStable();
    expect(bridge.activeTab()).toBe("nearby");
    expect(bridge.tabUnread().nearby).toBe(2);
    expect(handlers.selectTab).not.toHaveBeenCalled();
  });

  it("does not consume Escape when a higher-priority presenter surface is open", async () => {
    bridge.openLedger();
    const fixture = TestBed.createComponent(ChatComponent);
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector("#chatInput") as HTMLInputElement;
    expect(input).toBeTruthy();
    const stage = document.createElement("section");
    stage.id = "presenterStage";
    document.body.appendChild(stage);
    try {
      input.focus();
      const blocked = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(blocked);
      await fixture.whenStable();
      expect(blocked.defaultPrevented).toBe(false);
      expect(bridge.ledgerOpen()).toBe(true);
    } finally {
      stage.remove();
    }

    input.focus();
    const handled = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(handled);
    await fixture.whenStable();
    expect(handled.defaultPrevented).toBe(true);
    expect(bridge.ledgerOpen()).toBe(false);
  });

  it("clears pending reply feeds/attachments on both mouse and keyboard tab switches", async () => {
    bridge.openLedger();
    bridge.notes.set([makeNote({ key: 1, id: "n1" })]);
    const fixture = TestBed.createComponent(ChatComponent);
    await fixture.whenStable();
    const flush = async () => {
      await fixture.whenStable();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await fixture.whenStable();
    };

    bridge.setReplyingTo({ id: "n1", who: "Maya", text: "hello" });
    const file = new File([new Uint8Array([1])], "a.png", { type: "image/png" });
    const fileInput = fixture.nativeElement.querySelector("#chatImageInput") as HTMLInputElement;
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    fileInput.dispatchEvent(new Event("change"));
    await flush();
    expect(fixture.componentInstance.pendingAttachment()).not.toBeNull();

    // Clicking the already-active tab preserves the attachment; switching does not.
    bridge.setReplyingTo({ id: "n1", who: "Maya", text: "hello" });
    (fixture.nativeElement.querySelector("#ltab-nearby") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(fixture.componentInstance.pendingAttachment()).not.toBeNull();
    expect(bridge.replyingTo()).not.toBeNull();

    (fixture.nativeElement.querySelector("#ltab-whisper") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(fixture.componentInstance.pendingAttachment()).toBeNull();
    expect(bridge.replyingTo()).toBeNull();
    expect(bridge.activeTab()).toBe("whisper");
  });

  it("clears pending reply feeds/attachments on keyboard tab switches", async () => {
    bridge.openLedger();
    bridge.notes.set([makeNote({ key: 1, id: "n1" })]);
    const fixture = TestBed.createComponent(ChatComponent);
    await fixture.whenStable();
    const flush = async () => {
      await fixture.whenStable();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await fixture.whenStable();
    };
    bridge.setReplyingTo({ id: "n1", who: "Maya", text: "hello" });
    const file = new File([new Uint8Array([1])], "a.png", { type: "image/png" });
    const input = fixture.nativeElement.querySelector("#chatImageInput") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change"));
    await flush();
    expect(fixture.componentInstance.pendingAttachment()).not.toBeNull();

    const tab = fixture.nativeElement.querySelector("#ltab-nearby") as HTMLButtonElement;
    tab.focus();
    tab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await fixture.whenStable();
    expect(bridge.activeTab()).toBe("whisper");
    expect(fixture.componentInstance.pendingAttachment()).toBeNull();
    expect(bridge.replyingTo()).toBeNull();
  });

  it("discards a late attachment upload when the active channel changes", async () => {
    let resolveUpload: (wire: AttachmentWire) => void = () => {};
    const deferred = new Promise<AttachmentWire>((resolve) => {
      resolveUpload = resolve;
    });
    handlers.uploadAttachment = vi.fn(() => deferred);
    bridge.openLedger();
    const fixture = TestBed.createComponent(ChatComponent);
    await fixture.whenStable();
    const file = new File([new Uint8Array([1])], "late.png", { type: "image/png" });
    const fileInput = fixture.nativeElement.querySelector("#chatImageInput") as HTMLInputElement;
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    fileInput.dispatchEvent(new Event("change"));
    await Promise.resolve();
    expect(handlers.uploadAttachment).toHaveBeenCalledWith(
      file,
      "ephemeral",
      expect.any(AbortSignal)
    );

    bridge.selectTab("whisper");
    await fixture.whenStable();
    resolveUpload({ id: "e_late", mime: "image/png", width: 10, height: 10 });
    await fixture.whenStable();
    await Promise.resolve();
    expect(fixture.componentInstance.pendingAttachment()).toBeNull();
    expect(fixture.componentInstance.attachmentUploading()).toBe(false);
    expect(fixture.nativeElement.querySelector("#chatAttachment")).toBeNull();
  });

  it("shows DM uploads as pending thumbnails, sends them, removes them and surfaces errors", async () => {
    const sent = vi.fn();
    handlers.send = sent;
    bridge.selectTab("whisper");
    bridge.setWhisper("Maya", { status: "online", username: "maya" });
    bridge.setActiveThreadKey("dm:alex:maya");
    bridge.openLedger();
    const fixture = TestBed.createComponent(ChatComponent);
    await fixture.whenStable();
    const flush = async () => {
      await fixture.whenStable();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await fixture.whenStable();
    };
    const file = new File([new Uint8Array([1, 2])], "pic.png", { type: "image/png" });
    const fileInput = fixture.nativeElement.querySelector("#chatImageInput") as HTMLInputElement;
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    fileInput.dispatchEvent(new Event("change"));
    await flush();
    expect(handlers.uploadAttachment).toHaveBeenLastCalledWith(file, "dm", expect.any(AbortSignal));
    expect(fixture.nativeElement.querySelector("#chatAttachment")?.textContent).toContain(
      "pic.png"
    );
    const img = fixture.nativeElement.querySelector("#chatAttachment img") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("/attachments/e_123");

    const input = fixture.nativeElement.querySelector("#chatInput") as HTMLInputElement;
    input.value = "caption";
    input.dispatchEvent(new Event("input"));
    (fixture.nativeElement.querySelector("#sendBtn") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(sent).toHaveBeenCalledWith(
      "caption",
      { id: "e_123", mime: "image/png", width: 320, height: 240 },
      undefined
    );

    // Upload failure surfaces an alert and never renders a pending thumbnail.
    handlers.uploadAttachment = vi.fn(async () => {
      throw new Error("Image upload failed — too large");
    });
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    fileInput.dispatchEvent(new Event("change"));
    await flush();
    expect(fixture.nativeElement.querySelector("#chatAttachmentError")?.textContent).toContain(
      "too large"
    );
    expect(fixture.componentInstance.pendingAttachment()).toBeNull();

    // Success + remove restores composer focus.
    handlers.uploadAttachment = vi.fn(async () => ({
      id: "e_999",
      mime: "image/png" as const,
      width: 4,
      height: 4,
    }));
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    fileInput.dispatchEvent(new Event("change"));
    await flush();
    const remove = fixture.nativeElement.querySelector("#removeAttachment") as HTMLButtonElement;
    remove.click();
    await fixture.whenStable();
    expect(fixture.componentInstance.pendingAttachment()).toBeNull();
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector("#chatInput"));
  });

  it("returns focus to the opener after sending or cancelling quick chat", async () => {
    const opener = document.createElement("button");
    opener.id = "quickOpener";
    document.body.appendChild(opener);
    try {
      bridge.closeLedger();
      bridge.setRoomName("Pod 3", "pod3");
      const fixture = TestBed.createComponent(ChatComponent);
      await fixture.whenStable();
      opener.focus();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "/" }));
      await fixture.whenStable();
      expect(document.activeElement).toBe(fixture.nativeElement.querySelector("#quickChatInput"));
      const input = fixture.nativeElement.querySelector("#quickChatInput") as HTMLInputElement;
      input.value = "Be right there";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      await fixture.whenStable();
      await Promise.resolve();
      await fixture.whenStable();
      expect(handlers.sendQuickChat).toHaveBeenCalledWith("Be right there");
      expect(bridge.quickChatOpen()).toBe(false);
      expect(document.activeElement).toBe(opener);
    } finally {
      opener.remove();
    }
  });

  it("moves focus to the composer after confirming a message delete", async () => {
    bridge.openLedger();
    bridge.notes.set([makeNote({ id: "n-own", me: true, status: "sent", text: "mine" })]);
    const fixture = TestBed.createComponent(ChatComponent);
    await fixture.whenStable();
    const deleteBtn = fixture.nativeElement.querySelector(
      '[data-message-id="n-own"] .note-delete-btn'
    ) as HTMLButtonElement;
    deleteBtn.click();
    await fixture.whenStable();
    expect(document.activeElement).toBe(
      fixture.nativeElement.querySelector("#noteDeleteConfirm .note-delete-cancel-btn")
    );
    (
      fixture.nativeElement.querySelector(
        "#noteDeleteConfirm .note-delete-confirm-btn"
      ) as HTMLButtonElement
    ).click();
    await fixture.whenStable();
    await Promise.resolve();
    await fixture.whenStable();
    expect(handlers.deleteMessage).toHaveBeenCalledWith("n-own");
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector("#chatInput"));
  });

  it("focuses inbox controls when leaving the new-DM picker or a DM thread", async () => {
    bridge.openLedger();
    bridge.selectTab("whisper");
    handlers.backToInbox = vi.fn(() => {
      bridge.setWhisper(null);
      bridge.setActiveThreadKey(null);
    });
    const fixture = TestBed.createComponent(ChatComponent);
    await fixture.whenStable();
    const newDmBtn = fixture.nativeElement.querySelector("#newDmBtn") as HTMLButtonElement;
    newDmBtn.click();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector("#whisperPicker")).not.toBeNull();
    (
      fixture.nativeElement.querySelector("#whisperPicker .dm-thread-back") as HTMLButtonElement
    ).click();
    await fixture.whenStable();
    await Promise.resolve();
    await fixture.whenStable();
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector("#newDmBtn"));

    bridge.setWhisper("Maya", { status: "online", username: "maya" });
    bridge.setActiveThreadKey("dm:alex:maya");
    await fixture.whenStable();
    (fixture.nativeElement.querySelector("#dmBackBtn") as HTMLButtonElement).click();
    await fixture.whenStable();
    await Promise.resolve();
    await fixture.whenStable();
    expect(handlers.backToInbox).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector("#dmInboxSearch"));

    bridge.setWhisper("Maya", { status: "online", username: "maya" });
    bridge.setActiveThreadKey("dm:alex:maya");
    await fixture.whenStable();
    (fixture.nativeElement.querySelector("#whisperClear") as HTMLButtonElement).click();
    await fixture.whenStable();
    await Promise.resolve();
    await fixture.whenStable();
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector("#dmInboxSearch"));
  });

  it("clears DM drafts, pending attachments and aborts in-flight uploads on thread switch", async () => {
    let resolveUpload: (wire: AttachmentWire) => void = () => {};
    const deferred = new Promise<AttachmentWire>((resolve) => {
      resolveUpload = resolve;
    });
    handlers.uploadAttachment = vi.fn(() => deferred);
    handlers.selectThread = vi.fn(() => {
      bridge.setWhisper("Riley", { status: "online", username: "riley" });
      bridge.setActiveThreadKey("dm:alex:riley");
    });
    bridge.openLedger();
    bridge.selectTab("whisper");
    bridge.setWhisper("Maya", { status: "online", username: "maya" });
    bridge.setActiveThreadKey("dm:alex:maya");
    const fixture = TestBed.createComponent(ChatComponent);
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector("#chatInput") as HTMLInputElement;
    input.value = "draft for Maya";
    input.dispatchEvent(new Event("input"));
    const file = new File([new Uint8Array([7])], "maya.png", { type: "image/png" });
    const fileInput = fixture.nativeElement.querySelector("#chatImageInput") as HTMLInputElement;
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    fileInput.dispatchEvent(new Event("change"));
    await Promise.resolve();
    const uploadCall = (handlers.uploadAttachment as ReturnType<typeof vi.fn>).mock.calls[0]!;
    const signal = uploadCall[2] as AbortSignal;
    expect(signal.aborted).toBe(false);
    expect(fixture.componentInstance.attachmentUploading()).toBe(true);

    fixture.componentInstance.onSelectThread("dm:alex:riley");
    await fixture.whenStable();
    expect(signal.aborted).toBe(true);
    expect(fixture.componentInstance.attachmentUploading()).toBe(false);
    expect(fixture.componentInstance.pendingAttachment()).toBeNull();
    await Promise.resolve();
    await fixture.whenStable();
    expect(input.value).toBe("");
    resolveUpload({ id: "e_late", mime: "image/png", width: 2, height: 2 });
    await fixture.whenStable();
    expect(fixture.componentInstance.pendingAttachment()).toBeNull();
  });

  it("clears conversation-scoped state when the runtime switches whisper targets directly", async () => {
    let resolveUpload: (wire: AttachmentWire) => void = () => {};
    const deferred = new Promise<AttachmentWire>((resolve) => {
      resolveUpload = resolve;
    });
    handlers.uploadAttachment = vi.fn(() => deferred);
    bridge.openLedger();
    const fixture = TestBed.createComponent(ChatComponent);
    await fixture.whenStable();
    bridge.setReplyingTo({ id: "n1", who: "Maya", text: "hello" });
    const file = new File([new Uint8Array([3])], "avatar.png", { type: "image/png" });
    const fileInput = fixture.nativeElement.querySelector("#chatImageInput") as HTMLInputElement;
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    fileInput.dispatchEvent(new Event("change"));
    await Promise.resolve();
    const signal = (handlers.uploadAttachment as ReturnType<typeof vi.fn>).mock
      .calls[0]![2] as AbortSignal;
    expect(fixture.componentInstance.attachmentUploading()).toBe(true);

    // Mimic the runtime avatar-menu "Whisper" transition without component handlers.
    bridge.selectTab("whisper");
    bridge.setActiveThreadKey("dm:alex:maya");
    bridge.setWhisper("Maya", { status: "online", username: "maya" });
    await fixture.whenStable();
    expect(signal.aborted).toBe(true);
    expect(fixture.componentInstance.attachmentUploading()).toBe(false);
    expect(fixture.componentInstance.pendingAttachment()).toBeNull();
    expect(bridge.replyingTo()).toBeNull();
    resolveUpload({ id: "e_late", mime: "image/png", width: 2, height: 2 });
    await fixture.whenStable();
    expect(fixture.componentInstance.pendingAttachment()).toBeNull();
  });
});
