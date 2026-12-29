import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHAT_BRIDGE, ChatBridge } from "../chat-bridge";
import { STATUS_BRIDGE, StatusBridge } from "../status-bridge";
import { OfficeStatusComponent } from "./office-status.component";

const ZERO = "".length;
const ONE = "x".length;
const TWO = "xx".length;

describe("OfficeStatusComponent (Angular status chrome)", () => {
  let fixture: ComponentFixture<OfficeStatusComponent>;
  let bridge: StatusBridge;
  let chat: ChatBridge;
  let claims: number;
  let cabinets: number;
  let whispered: string[];
  let whisperTargets: Array<[string, string | undefined]>;
  let poked: string[];
  let presenceSets: Array<[string, string]>;
  let lockActions: Array<[string, boolean]>;
  let knockActions: string[];
  let knockResponses: Array<[string, string, boolean]>;
  let keeperUnlocks: string[];
  let roomTimeouts: Array<[string, string]>;
  let directoryRefreshes: number;

  beforeEach(async () => {
    bridge = new StatusBridge();
    chat = new ChatBridge();
    claims = ZERO;
    cabinets = ZERO;
    whispered = [];
    whisperTargets = [];
    poked = [];
    presenceSets = [];
    lockActions = [];
    knockActions = [];
    knockResponses = [];
    keeperUnlocks = [];
    roomTimeouts = [];
    directoryRefreshes = ZERO;
    bridge.register({
      claim: () => {
        claims++;
      },
      cabinet: () => {
        cabinets++;
      },
      whisper: (id, username) => {
        whispered.push(id);
        whisperTargets.push([id, username]);
      },
      poke: (id) => {
        poked.push(id);
      },
      setPresence: (status, text) => {
        presenceSets.push([status, text]);
      },
      lock: (region, locked) => {
        lockActions.push([region, locked]);
      },
      knock: (region) => {
        knockActions.push(region);
      },
      respondKnock: (region, username, admit) => {
        knockResponses.push([region, username, admit]);
      },
      keeperUnlock: (region) => {
        keeperUnlocks.push(region);
      },
      roomTimeout: (region, username) => {
        roomTimeouts.push([region, username]);
      },
    });
    chat.register({ refreshDirectory: () => directoryRefreshes++ });
    await TestBed.configureTestingModule({
      imports: [OfficeStatusComponent],
      providers: [
        { provide: STATUS_BRIDGE, useValue: bridge },
        { provide: CHAT_BRIDGE, useValue: chat },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(OfficeStatusComponent);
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

  async function show(): Promise<void> {
    bridge.setOfficeVisible(true);
    await settle();
  }

  it("renders the preserved status markup hidden until the office is visible", async () => {
    const sign = root().querySelector(".region-sign") as HTMLElement;
    const pill = root().querySelector(".online-pill") as HTMLElement;
    const zoneCue = root().querySelector("#zoneCue") as HTMLElement;
    const charCue = root().querySelector("#characterCue") as HTMLElement;
    expect(sign.classList.contains("is-hidden")).toBe(true);
    expect(pill.classList.contains("is-hidden")).toBe(true);
    expect(zoneCue.classList.contains("is-hidden")).toBe(true);
    expect(charCue.classList.contains("is-hidden")).toBe(true);
    expect(sign.getAttribute("aria-live")).toBe("polite");
    expect(zoneCue.getAttribute("role")).toBe("status");
    expect(zoneCue.getAttribute("aria-live")).toBe("polite");
    expect(zoneCue.getAttribute("aria-atomic")).toBe("true");
    expect(charCue.classList.contains("character-cue")).toBe(true);
    expect(root().querySelector("#regionName")?.textContent).toBe("Open floor");
    expect(root().querySelector("#regionOcc")?.classList.contains("is-hidden")).toBe(true);
    expect(root().querySelector("#claimBtn")?.classList.contains("is-hidden")).toBe(true);
    expect(root().querySelector("#onlineCount")?.textContent).toBe("0");
    expect(root().querySelector("#onlineDots")?.getAttribute("aria-hidden")).toBe("true");

    await show();
    expect(sign.classList.contains("is-hidden")).toBe(false);
    expect(pill.classList.contains("is-hidden")).toBe(false);
    expect(zoneCue.classList.contains("is-hidden")).toBe(false);
    expect(charCue.classList.contains("is-hidden")).toBe(false);
  });

  it("renders region names, capped/unlimited occupancy and the symbol-font infinity fallback", async () => {
    await show();
    bridge.setRegion("Pod 1 · yours");
    bridge.setOccupancy(TWO, 5);
    await settle();
    const name = root().querySelector("#regionName") as HTMLElement;
    expect(name.textContent).toBe("Pod 1 · yours");
    expect(name.getAttribute("aria-label")).toBe("Pod 1 · yours");
    const occ = root().querySelector("#regionOcc") as HTMLElement;
    expect(occ.classList.contains("is-hidden")).toBe(false);
    expect(occ.textContent?.trim()).toBe("2/5");

    bridge.setRegion("Coffee Shop");
    bridge.setOccupancy(ONE, ZERO);
    await settle();
    expect(root().querySelector("#regionName")?.textContent).toBe("Coffee Shop");
    expect(occ.classList.contains("is-hidden")).toBe(false);
    expect(occ.querySelector(".occ-inf")?.textContent).toBe("∞");
    expect(occ.textContent?.trim()).toBe("1/∞");

    bridge.setRegion("Open floor");
    bridge.setOccupancy(ZERO, null);
    await settle();
    expect(occ.classList.contains("is-hidden")).toBe(true);
  });

  it("drives claim label/locked/hidden state and routes the claim action", async () => {
    await show();
    const claim = root().querySelector("#claimBtn") as HTMLButtonElement;
    expect(claim.classList.contains("is-hidden")).toBe(true);

    bridge.setClaim("Claim pod", false);
    await settle();
    expect(claim.classList.contains("is-hidden")).toBe(false);
    expect(claim.classList.contains("locked")).toBe(false);
    expect(claim.textContent?.trim()).toBe("Claim pod");
    claim.click();
    expect(claims).toBe(ONE);

    bridge.setClaim("Release my pod", false);
    await settle();
    expect(claim.textContent?.trim()).toBe("Release my pod");
    expect(claim.classList.contains("locked")).toBe(false);
    claim.click();
    expect(claims).toBe(TWO);

    bridge.setClaim("Owned by Maya", true);
    await settle();
    expect(claim.textContent?.trim()).toBe("Owned by Maya");
    expect(claim.classList.contains("locked")).toBe(true);

    bridge.setClaimHidden(true);
    await settle();
    expect(claim.classList.contains("is-hidden")).toBe(true);
  });

  it("gates the admin gear by profile flag and routes the cabinet open", async () => {
    await show();
    const gear = root().querySelector("#gearBtn") as HTMLButtonElement;
    expect(gear.classList.contains("is-hidden")).toBe(true);
    expect(gear.getAttribute("aria-label")).toBe("Filing Cabinet");
    expect(gear.dataset.tooltip).toBe("Filing Cabinet");
    expect(gear.querySelector("svg")).toBeTruthy();

    bridge.setGearVisible(true);
    await settle();
    expect(gear.classList.contains("is-hidden")).toBe(false);
    gear.click();
    expect(cabinets).toBe(ONE);

    bridge.setGearVisible(false);
    await settle();
    expect(gear.classList.contains("is-hidden")).toBe(true);
  });

  it("shows and hides zone and character cues while retaining their last copy", async () => {
    await show();
    const zoneCue = root().querySelector("#zoneCue") as HTMLElement;
    const charCue = root().querySelector("#characterCue") as HTMLElement;
    expect(zoneCue.classList.contains("show")).toBe(false);
    expect(charCue.classList.contains("show")).toBe(false);

    bridge.showZoneCue("Entering Pod 1");
    bridge.showCharacterCue("Sat at the desk");
    await settle();
    expect(zoneCue.textContent).toBe("Entering Pod 1");
    expect(zoneCue.classList.contains("show")).toBe(true);
    expect(charCue.textContent).toBe("Sat at the desk");
    expect(charCue.classList.contains("show")).toBe(true);

    bridge.hideZoneCue();
    bridge.hideCharacterCue();
    await settle();
    expect(zoneCue.classList.contains("show")).toBe(false);
    expect(zoneCue.textContent).toBe("Entering Pod 1");
    expect(charCue.classList.contains("show")).toBe(false);
    expect(charCue.textContent).toBe("Sat at the desk");
  });

  it("shows, updates and auto-clears the world loading status live region", async () => {
    await show();
    const status = root().querySelector("#worldStatus") as HTMLElement;
    expect(status.getAttribute("role")).toBe("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.getAttribute("aria-atomic")).toBe("true");
    expect(status.classList.contains("show")).toBe(false);
    expect(status.classList.contains("is-hidden")).toBe(false);

    bridge.setWorldStatus("Preparing nearby room details…", true);
    await settle();
    expect(status.textContent).toContain("Preparing nearby room details…");
    expect(status.classList.contains("show")).toBe(true);

    bridge.setWorldStatus("Room details ready", true);
    await settle();
    expect(status.textContent).toContain("Room details ready");

    bridge.setWorldStatusVisible(false);
    bridge.setOfficeVisible(false);
    await settle();
    expect(status.classList.contains("show")).toBe(false);
    expect(status.classList.contains("is-hidden")).toBe(true);
  });

  it("renders the online count and coloured roster dots from presence", async () => {
    await show();
    const hueA = "hsl(30,55%,45%)";
    const hueB = "hsl(210,55%,45%)";
    bridge.setOnline(TWO, [hueA, hueB]);
    await settle();
    expect(root().querySelector("#onlineCount")?.textContent).toBe("2");
    const dots = [...root().querySelectorAll<HTMLElement>("#onlineDots i")];
    expect(dots.length).toBe(TWO);
    const probe = document.createElement("i");
    probe.style.background = hueA;
    expect(dots[ZERO]?.style.background).toBe(probe.style.background);
    const probeB = document.createElement("i");
    probeB.style.background = hueB;
    expect(dots[ONE]?.style.background).toBe(probeB.style.background);

    bridge.setOnline(ONE, [hueA]);
    await settle();
    expect(root().querySelector("#onlineCount")?.textContent).toBe("1");
    expect(root().querySelectorAll("#onlineDots i").length).toBe(ONE);
  });

  it("opens the online roster, shows each member's region and starts a whisper", async () => {
    await show();
    const hueA = "hsl(30,55%,45%)";
    const hueB = "hsl(210,55%,45%)";
    const users = [
      { id: "me", name: "alex", hue: hueA, isMe: true, where: "West Lounge" },
      { id: "p1", name: "Maya", hue: hueB, isMe: false, where: "Pod 1" },
    ];
    bridge.setOnline(TWO, [hueA, hueB], users);
    await settle();

    const toggle = root().querySelector("#onlineToggle") as HTMLButtonElement;
    const roster = root().querySelector("#onlineRoster") as HTMLElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(roster.classList.contains("is-hidden")).toBe(true);
    expect(root().querySelectorAll("#onlineDots i").length).toBe(TWO);

    toggle.click();
    await settle();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(roster.classList.contains("is-hidden")).toBe(false);
    const members = [...root().querySelectorAll<HTMLElement>(".online-member")];
    expect(members.length).toBe(TWO);
    expect(members[ZERO]?.textContent).toContain("alex");
    expect(members[ZERO]?.textContent).toContain("West Lounge");
    expect(members[ZERO]?.textContent).toContain("You");
    expect(members[ONE]?.tagName).toBe("BUTTON");
    expect(members[ONE]?.getAttribute("aria-label")).toBe("Whisper to Maya");
    expect(members[ONE]?.textContent).toContain("Pod 1");
    expect(members[ONE]?.textContent).toContain("Whisper");

    (members[ONE] as HTMLButtonElement).click();
    await settle();
    expect(whispered).toEqual(["p1"]);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(roster.classList.contains("is-hidden")).toBe(true);

    // Keyboard Escape closes the popover and returns focus to its trigger.
    toggle.click();
    await settle();
    const peerAgain = root().querySelector<HTMLButtonElement>(".online-member.is-peer");
    peerAgain?.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
    toggle.click();
    await settle();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await settle();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    bridge.setOnline(ONE, [hueA], [users[ZERO]!]);
    await settle();
    expect(root().querySelector(".online-member")?.textContent).not.toContain("Whisper");
  });

  it("mixes live presence with the colleague directory, filters it, and opens profile cards", async () => {
    await show();
    const hueA = "hsl(30,55%,45%)";
    const hueB = "hsl(210,55%,45%)";
    const hueC = "hsl(40,55%,45%)";
    const users = [
      {
        id: "me",
        username: "alex",
        name: "Alex",
        hue: hueA,
        isMe: true,
        where: "West Lounge",
      },
      {
        id: "p1",
        username: "maya",
        name: "Maya",
        hue: hueB,
        isMe: false,
        where: "Pod 1",
      },
    ];
    bridge.setOnline(TWO, [hueA, hueB], users);
    chat.setDirectory([
      { username: "maya", name: "Maya", hue: hueB, online: true },
      { username: "zoe", name: "Zoe", hue: hueC, online: false },
    ]);
    await settle();

    const toggle = root().querySelector("#onlineToggle") as HTMLButtonElement;
    toggle.click();
    await settle();
    const search = root().querySelector("#rosterSearch") as HTMLInputElement;
    expect(search.getAttribute("placeholder")).toContain("Search people");
    const people = () =>
      [...root().querySelectorAll<HTMLElement>(".online-person")].map(
        (row) => row.querySelector(".member-name")?.textContent ?? ""
      );
    expect(people()).toEqual(["Alex", "Maya", "Zoe"]);
    const zoeRow = root().querySelector<HTMLElement>(".online-person.is-offline");
    expect(zoeRow?.textContent).toContain("@zoe");
    expect(zoeRow?.textContent).toContain("Out of office");
    expect(zoeRow?.querySelector(".online-member")?.getAttribute("aria-label")).toBe(
      "Whisper to Zoe (@zoe), out of office"
    );

    search.value = "zo";
    search.dispatchEvent(new Event("input"));
    await settle();
    expect(people()).toEqual(["Zoe"]);
    expect(root().querySelectorAll(".online-person")).toHaveLength(ONE);

    // Offline directory colleagues are whisperable by durable @handle and
    // their profile card omits live-only actions.
    (root().querySelector(".member-profile-btn") as HTMLButtonElement).click();
    await settle();
    const card = root().querySelector("#profileCard") as HTMLElement;
    expect(card.getAttribute("aria-label")).toBe("Profile for Zoe");
    expect(root().querySelector("#profileName")?.textContent).toBe("Zoe");
    expect(root().querySelector("#profileHandle")?.textContent).toBe("@zoe");
    expect(root().querySelector("#profileWhere")?.textContent).toBe("Out of office");
    expect(root().querySelector("#profilePoke")).toBeNull();
    (root().querySelector("#profileWhisper") as HTMLButtonElement).click();
    await settle();
    expect(whisperTargets).toEqual([["member:zoe", "zoe"]]);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(root().querySelector("#profileCard")).toBeNull();
    expect(root().querySelector<HTMLInputElement>("#rosterSearch")?.value).toBe("");

    // Live presence profiles can be poked; closing returns focus to the tile
    // and Escape dismisses the card before the roster.
    toggle.click();
    await settle();
    const profileButtons = () => [
      ...root().querySelectorAll<HTMLButtonElement>(".member-profile-btn"),
    ];
    const mayaBtn = profileButtons().find(
      (btn) => btn.getAttribute("aria-label") === "View profile for Maya"
    )!;
    expect(mayaBtn).toBeTruthy();
    mayaBtn.click();
    await settle();
    expect(root().querySelector("#profileName")?.textContent).toBe("Maya");
    expect(root().querySelector("#profileWhere")?.textContent).toBe("Pod 1");
    const poke = root().querySelector("#profilePoke") as HTMLButtonElement;
    poke.click();
    await settle();
    expect(poked).toEqual(["p1"]);
    expect(root().querySelector("#profileName")?.textContent).toBe("Maya");
    (root().querySelector("#profileClose") as HTMLButtonElement).click();
    await settle();
    expect(root().querySelector("#profileCard")).toBeNull();
    expect(document.activeElement).toBe(mayaBtn);

    mayaBtn.click();
    await settle();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    expect(root().querySelector("#profileCard")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(mayaBtn);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("shows presence statuses and edits own availability from the self profile", async () => {
    await show();
    const hueA = "hsl(30,55%,45%)";
    const hueB = "hsl(210,55%,45%)";
    const meUser = {
      id: "me",
      username: "alex",
      name: "Alex",
      hue: hueA,
      isMe: true,
      where: "West Lounge",
      status: "online" as const,
      statusText: "",
    };
    const mayaUser = {
      id: "p1",
      username: "maya",
      name: "Maya",
      hue: hueB,
      isMe: false,
      where: "Pod 1",
      status: "dnd" as const,
      statusText: "Deep focus",
    };
    bridge.setSelfPresence("online", "");
    bridge.setOnline(TWO, [hueA, hueB], [meUser, mayaUser]);
    await settle();

    const toggle = root().querySelector("#onlineToggle") as HTMLButtonElement;
    toggle.click();
    await settle();
    const search = root().querySelector("#rosterSearch") as HTMLInputElement;
    search.value = "deep";
    search.dispatchEvent(new Event("input"));
    await settle();
    const rows = () => [...root().querySelectorAll<HTMLElement>(".online-person")];
    expect(rows()).toHaveLength(ONE);
    expect(rows()[ZERO]?.textContent).toContain("Do not disturb · Deep focus");
    expect(rows()[ZERO]?.querySelector(".member-status")?.getAttribute("data-status")).toBe("dnd");
    (root().querySelector(".roster-search-clear") as HTMLButtonElement).click();
    await settle();
    expect(rows()).toHaveLength(TWO);
    expect(document.activeElement).toBe(search);

    // Open the self profile from the You row: status + text form.
    (root().querySelector(".online-member.is-me") as HTMLButtonElement).click();
    await settle();
    expect(root().querySelector("#profileCard")).toBeTruthy();
    expect(root().querySelector("#profileStatus")?.textContent).toContain("Online");
    expect(root().querySelector("#presenceHint")?.textContent).toContain("Do not disturb silences");
    const choices = [...root().querySelectorAll<HTMLButtonElement>(".status-choice")];
    expect(choices.map((c) => c.dataset["status"])).toEqual(["online", "away", "busy", "dnd"]);
    expect(choices[ZERO]?.getAttribute("aria-pressed")).toBe("true");
    const dndChoice = choices[3]!;
    dndChoice.click();
    await settle();
    expect(dndChoice.getAttribute("aria-pressed")).toBe("true");
    expect(dndChoice.classList.contains("selected")).toBe(true);

    const input = root().querySelector("#presenceText") as HTMLInputElement;
    expect(input.getAttribute("maxlength")).toBe("64");
    input.value = "  Heads   down\t ";
    input.dispatchEvent(new Event("input"));
    await settle();
    const form = root().querySelector("#presenceForm") as HTMLFormElement;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(presenceSets).toEqual([["dnd", "Heads down"]]);
    expect(input.value).toBe("Heads down");

    // Once the HUD confirms the state, the card's live summary updates.
    bridge.setSelfPresence("dnd", "Heads down");
    bridge.setOnline(
      TWO,
      [hueA, hueB],
      [{ ...meUser, status: "dnd", statusText: "Heads down" }, mayaUser]
    );
    await settle();
    expect(root().querySelector("#profileStatus")?.textContent).toContain(
      "Do not disturb · Heads down"
    );
    expect(root().querySelector(".status-choice.selected")?.getAttribute("data-status")).toBe(
      "dnd"
    );
  });

  it("shows owner lock, near-pod knock, keeper unlock and knock prompts", async () => {
    await show();
    const lock = root().querySelector("#lockBtn") as HTMLButtonElement;
    const knock = root().querySelector("#knockBtn") as HTMLButtonElement;
    const keeper = root().querySelector("#keeperUnlockBtn") as HTMLButtonElement;
    const prompts = root().querySelector("#knockPrompts") as HTMLElement;
    expect(lock.classList.contains("is-hidden")).toBe(true);
    expect(knock.classList.contains("is-hidden")).toBe(true);
    expect(keeper.classList.contains("is-hidden")).toBe(true);
    expect(prompts.classList.contains("is-hidden")).toBe(true);

    // Owner inside their own claimed pod gets the lock toggle.
    bridge.setAuthoredLock(true, false, "Lock pod", "pod1");
    await settle();
    expect(lock.classList.contains("is-hidden")).toBe(false);
    expect(lock.textContent?.trim()).toBe("Lock pod");
    expect(lock.getAttribute("aria-pressed")).toBe("false");
    lock.click();
    expect(lockActions).toEqual([["pod1", true]]);
    bridge.setAuthoredLock(true, true, "Unlock pod", "pod1");
    await settle();
    expect(lock.classList.contains("is-pod-locked")).toBe(true);
    expect(lock.getAttribute("aria-pressed")).toBe("true");
    expect(lock.textContent?.trim()).toBe("Unlock pod");
    lock.click();
    expect(lockActions).toEqual([
      ["pod1", true],
      ["pod1", false],
    ]);

    // Outsider near a locked pod: knock button + pending state.
    bridge.setKnockTarget({ region: "pod1", podName: "Pod 1", ownerName: "Maya" });
    await settle();
    expect(knock.classList.contains("is-hidden")).toBe(false);
    expect(knock.textContent?.trim()).toBe("Knock on Pod 1");
    expect(knock.getAttribute("aria-label")).toBe("Knock on Pod 1 — owned by Maya");
    expect(knock.disabled).toBe(false);
    knock.click();
    expect(knockActions).toEqual(["pod1"]);
    bridge.setKnockPending("pod1");
    await settle();
    expect(knock.textContent?.trim()).toBe("Waiting for Maya…");
    expect(knock.disabled).toBe(true);
    knock.click();
    expect(knockActions).toEqual(["pod1"]);

    // Keeper (admin) near the same pod can force-unlock.
    bridge.setKeeperTarget({ region: "pod1", podName: "Pod 1", ownerName: "Maya" });
    await settle();
    expect(keeper.classList.contains("is-hidden")).toBe(false);
    expect(keeper.getAttribute("aria-label")).toContain("Unlock Pod 1 as keeper");
    keeper.click();
    expect(keeperUnlocks).toEqual(["pod1"]);

    // Owner knock requests queue with Admit/Decline actions.
    bridge.addKnockRequest({
      region: "pod1",
      podName: "Pod 1",
      username: "bob",
      name: "Bob",
      hue: "hsl(200,55%,45%)",
    });
    bridge.addKnockRequest({
      region: "pod1",
      podName: "Pod 1",
      username: "zed",
      name: "Zed",
      hue: "hsl(90,55%,45%)",
    });
    await settle();
    expect(prompts.classList.contains("is-hidden")).toBe(false);
    expect(prompts.querySelector(".knock-prompts-count")?.textContent).toBe("2 waiting");
    const rows = [...prompts.querySelectorAll<HTMLElement>(".knock-prompt")];
    expect(rows.map((row) => row.dataset["username"])).toEqual(["bob", "zed"]);
    expect(rows[ZERO]?.textContent).toContain("Bob");
    expect(rows[ZERO]?.textContent).toContain("wants into Pod 1");
    (rows[ZERO]?.querySelector(".knock-action.admit") as HTMLButtonElement).click();
    expect(knockResponses).toEqual([["pod1", "bob", true]]);
    (rows[ONE]?.querySelector(".knock-action.deny") as HTMLButtonElement).click();
    expect(knockResponses).toEqual([
      ["pod1", "bob", true],
      ["pod1", "zed", false],
    ]);

    bridge.removeKnockRequest("pod1", "bob");
    bridge.removeKnockRequest("pod1", "zed");
    await settle();
    expect(prompts.classList.contains("is-hidden")).toBe(true);

    // Admitted guests disappear from #knockPrompts and live
    // behind the compact Pod · N drawer chip (only open when clicked).
    bridge.setPodGuests([
      {
        region: "pod1",
        podName: "Pod 1",
        username: "bob",
        name: "Bob",
        hue: "hsl(200,55%,45%)",
      },
    ]);
    await settle();
    expect(prompts.classList.contains("is-hidden")).toBe(true);
    const drawerBtn = root().querySelector("#podDrawerBtn") as HTMLButtonElement;
    expect(drawerBtn.classList.contains("is-hidden")).toBe(false);
    expect(drawerBtn.textContent?.trim()).toBe("Pod · 1");
    expect(drawerBtn.getAttribute("aria-expanded")).toBe("false");
    const drawer = root().querySelector("#podDrawer") as HTMLElement;
    expect(drawer.classList.contains("is-hidden")).toBe(true);
    drawerBtn.click();
    await settle();
    expect(drawer.classList.contains("is-hidden")).toBe(false);
    expect(drawerBtn.getAttribute("aria-expanded")).toBe("true");
    expect(drawer.querySelector(".pod-guests-title")?.textContent).toBe("Allowed inside Pod 1");
    const guestRow = drawer.querySelector<HTMLElement>(".pod-guest-row");
    expect(guestRow?.dataset["username"]).toBe("bob");
    expect(guestRow?.textContent).toContain("@bob");
    const beforeRemove = knockResponses.length;
    (guestRow?.querySelector(".remove-guest") as HTMLButtonElement).click();
    expect(knockResponses.slice(beforeRemove)).toEqual([["pod1", "bob", false]]);
    bridge.setPodGuests([]);
    await settle();
    expect(drawerBtn.classList.contains("is-hidden")).toBe(true);
    expect(drawer.classList.contains("is-hidden")).toBe(true);

    // Reset clears every pod affordance.
    bridge.resetSession();
    await settle();
    expect(lock.classList.contains("is-hidden")).toBe(true);
    expect(knock.classList.contains("is-hidden")).toBe(true);
    expect(keeper.classList.contains("is-hidden")).toBe(true);
    expect(prompts.classList.contains("is-hidden")).toBe(true);
    expect(bridge.lockVisible()).toBe(false);
    expect(bridge.knockTarget()).toBe(null);
    expect(bridge.keeperTarget()).toBe(null);
    expect(bridge.podGuests()).toEqual([]);
  });

  it("fetches the directory on first open and surfaces an error with retry", async () => {
    await show();
    const toggle = root().querySelector("#onlineToggle") as HTMLButtonElement;
    toggle.click();
    await settle();
    expect(directoryRefreshes).toBe(ONE);
    chat.setDirectoryError();
    await settle();
    const error = root().querySelector(".roster-error") as HTMLElement;
    expect(error.textContent).toContain("Directory unavailable");
    (root().querySelector("#retryRosterDirectory") as HTMLButtonElement).click();
    await settle();
    expect(directoryRefreshes).toBe(TWO);
  });

  it("surfaces connection phase attempts in the status chip only while not live", async () => {
    await show();
    const chip = root().querySelector("#connectionStatus") as HTMLElement;
    expect(chip.getAttribute("role")).toBe("status");
    expect(chip.getAttribute("aria-live")).toBe("polite");
    expect(chip.getAttribute("aria-atomic")).toBe("true");
    await settle();
    // StatusBridge defaults to connecting until Connection.onStatus emits live.
    expect(chip.classList.contains("is-hidden")).toBe(false);
    expect(chip.getAttribute("data-phase")).toBe("connecting");
    expect(chip.textContent?.trim()).toBe("Connecting…");

    bridge.setConnection({ phase: "live", attempt: 0 });
    await settle();
    expect(chip.classList.contains("is-hidden")).toBe(true);
    expect(chip.getAttribute("data-phase")).toBe("live");

    bridge.setConnection({ phase: "reconnecting", attempt: 2 });
    await settle();
    expect(chip.classList.contains("is-hidden")).toBe(false);
    expect(chip.getAttribute("data-phase")).toBe("reconnecting");
    expect(chip.textContent).toContain("Reconnecting (2)");

    bridge.setConnection({ phase: "offline", attempt: 2 });
    await settle();
    expect(chip.getAttribute("data-phase")).toBe("offline");
    expect(chip.textContent?.trim()).toBe("Offline");
    expect(root().querySelector("#reconnectBtn")).toBeNull();

    let reconnected = 0;
    bridge.register({ reconnect: () => reconnected++ });
    bridge.setConnection({ phase: "replaced", attempt: 0 });
    await settle();
    expect(chip.classList.contains("is-hidden")).toBe(false);
    expect(chip.getAttribute("data-phase")).toBe("replaced");
    expect(chip.textContent?.trim()).toBe("Open elsewhere");
    const takeOver = root().querySelector("#reconnectBtn") as HTMLButtonElement | null;
    expect(takeOver).not.toBeNull();
    expect(takeOver?.textContent?.trim()).toBe("Use here");
    takeOver?.click();
    expect(reconnected).toBe(1);

    bridge.resetSession();
    await settle();
    expect(chip.classList.contains("is-hidden")).toBe(true);
    expect(bridge.connectionPhase()).toBe("connecting");
    expect(bridge.connectionAttempt()).toBe(0);
  });

  it("resetSession hides the chrome and clears status copy and roster state", async () => {
    await show();
    bridge.setRegion("Pod 1");
    bridge.setOccupancy(TWO, 5);
    bridge.setClaim("Claim pod", false);
    bridge.showZoneCue("Entering Pod 1");
    bridge.showCharacterCue("Sat down");
    bridge.setOnline(TWO, ["hsl(30,55%,45%)", "hsl(210,55%,45%)"]);
    await settle();

    bridge.resetSession();
    await settle();
    expect(root().querySelector(".region-sign")?.classList.contains("is-hidden")).toBe(true);
    expect(root().querySelector(".online-pill")?.classList.contains("is-hidden")).toBe(true);
    expect(root().querySelector("#zoneCue")?.classList.contains("is-hidden")).toBe(true);
    expect(root().querySelector("#characterCue")?.classList.contains("is-hidden")).toBe(true);
    expect(root().querySelector("#zoneCue")?.classList.contains("show")).toBe(false);
    expect(root().querySelector("#regionName")?.textContent).toBe("Open floor");
    expect(root().querySelector("#regionOcc")?.classList.contains("is-hidden")).toBe(true);
    expect(root().querySelector("#claimBtn")?.classList.contains("is-hidden")).toBe(true);
    expect(root().querySelector("#onlineCount")?.textContent).toBe("0");
    expect(root().querySelectorAll("#onlineDots i").length).toBe(ZERO);
    expect(root().querySelector("#worldStatus")?.textContent).toBe("");
    expect(root().querySelector("#worldStatus")?.classList.contains("show")).toBe(false);
  });
  it("shows pod occupants with a Remove 5m action and moderation badges", async () => {
    await show();
    const prompts = root().querySelector("#knockPrompts") as HTMLElement;
    expect(prompts.classList.contains("is-hidden")).toBe(true);
    bridge.setPodOccupants([
      {
        region: "pod1",
        podName: "Pod 1",
        username: "bob",
        name: "Bob",
        hue: "hsl(140,55%,45%)",
      },
    ]);
    await settle();
    expect(prompts.classList.contains("is-hidden")).toBe(true);
    const drawerBtn = root().querySelector("#podDrawerBtn") as HTMLButtonElement;
    expect(drawerBtn.textContent?.trim()).toBe("Pod · 1");
    drawerBtn.click();
    await settle();
    const drawer = root().querySelector("#podDrawer") as HTMLElement;
    expect(drawer.classList.contains("is-hidden")).toBe(false);
    expect(drawer.querySelector("#podOccupants")?.textContent).toContain(
      "In Pod 1 · remove for 5 minutes"
    );
    const row = drawer.querySelector<HTMLElement>(".pod-occupant-row");
    expect(row?.dataset["username"]).toBe("bob");
    expect(row?.textContent).toContain("Bob");
    expect(row?.textContent).toContain("@bob");
    const remove = row?.querySelector<HTMLButtonElement>(".remove-occupant");
    expect(remove?.textContent?.trim()).toBe("Remove 5m");
    expect(remove?.getAttribute("aria-label")).toBe("Remove Bob from Pod 1 for 5 minutes");
    remove?.click();
    expect(roomTimeouts).toEqual([["pod1", "bob"]]);
    bridge.setPodOccupants([]);
    await settle();
    expect(drawerBtn.classList.contains("is-hidden")).toBe(true);
    expect(drawer.classList.contains("is-hidden")).toBe(true);

    // Presence moderation badges surface in roster rows and profile card.
    bridge.setOnline(
      ONE,
      ["hsl(30,55%,45%)"],
      [
        {
          id: "p2",
          username: "bob",
          name: "Bob",
          hue: "hsl(30,55%,45%)",
          isMe: false,
          where: "Pod 1",
          online: true,
          present: true,
          status: "online",
          statusText: "",
          muted: true,
          timedOut: true,
        },
      ]
    );
    await settle();
    const member = root().querySelector(".online-person") as HTMLElement;
    expect(member.textContent).toContain("Muted · Timed out");
    (member.querySelector(".member-profile-btn") as HTMLButtonElement).click();
    await settle();
    const profile = root().querySelector("#profileModeration") as HTMLElement;
    expect(profile.textContent).toBe("Muted · Timed out");
  });
});
