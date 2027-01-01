import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CABINET_BRIDGE,
  type CabinetBan,
  CabinetBridge,
  type CabinetPerson,
  type CabinetTab,
} from "../cabinet-bridge";
import { CabinetComponent, type InviteRow } from "./cabinet.component";

const ZERO = "".length;
const ONE = "x".length;
const TWO = "xx".length;
const THREE = "xxx".length;
const FOUR = "xxxx".length;

function invite(overrides: Partial<InviteRow> = {}): InviteRow {
  return {
    id: "inv-active",
    label: "qa team",
    createdAt: ZERO,
    expiresAt: null,
    maxUses: TWO,
    uses: ZERO,
    revokedAt: null,
    createdBy: "root",
    active: true,
    ...overrides,
  };
}

function keydown(el: HTMLElement, key: string, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  return event;
}

function submit(form: HTMLFormElement): void {
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

function fill(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("CabinetComponent (Angular signal cabinet + invites)", () => {
  let fixture: ComponentFixture<CabinetComponent>;
  let bridge: CabinetBridge;
  let ctrl: HttpTestingController;
  let gear: HTMLButtonElement;
  let opened: number;
  let selected: CabinetTab[];
  let kicked: CabinetPerson[];
  let banned: CabinetPerson[];
  let unbanned: string[];
  let mutes: Array<[CabinetPerson, boolean]>;
  let timeouts: Array<[CabinetPerson, number]>;
  let clearedTimeouts: CabinetPerson[];
  let roleChanges: Array<[CabinetPerson, boolean]>;
  let signOuts: number;
  let toasts: Array<[string, string | undefined]>;

  beforeEach(async () => {
    bridge = new CabinetBridge();
    opened = ZERO;
    selected = [];
    kicked = [];
    banned = [];
    unbanned = [];
    mutes = [];
    timeouts = [];
    clearedTimeouts = [];
    roleChanges = [];
    signOuts = ZERO;
    toasts = [];
    bridge.register({
      open: () => {
        opened++;
      },
      selectTab: (tab) => {
        selected.push(tab);
      },
      kick: (person) => {
        kicked.push(person);
      },
      ban: (person) => {
        banned.push(person);
      },
      unban: (username) => {
        unbanned.push(username);
      },
      mute: (person, muted) => {
        mutes.push([person, muted]);
      },
      timeout: (person, durationS) => {
        timeouts.push([person, durationS]);
      },
      clearTimeout: (person) => {
        clearedTimeouts.push(person);
      },
      setRole: (person, grant) => {
        roleChanges.push([person, grant]);
      },
      signOut: () => {
        signOuts++;
      },
      toast: (message, hue) => {
        toasts.push([message, hue]);
      },
    });
    gear = document.createElement("button");
    gear.id = "gearBtn";
    document.body.appendChild(gear);
    await TestBed.configureTestingModule({
      imports: [CabinetComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: CABINET_BRIDGE, useValue: bridge },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(CabinetComponent);
    ctrl = TestBed.inject(HttpTestingController);
    await fixture.whenStable();
  });

  afterEach(() => {
    try {
      ctrl.verify();
    } finally {
      gear.remove();
      TestBed.resetTestingModule();
    }
  });

  function root(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  async function settle(): Promise<void> {
    await fixture.whenStable();
    await Promise.resolve();
    await fixture.whenStable();
  }

  async function flushHttpStart(): Promise<void> {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, ZERO));
    await Promise.resolve();
  }

  async function openCabinet(): Promise<void> {
    bridge.show();
    await settle();
  }

  async function openInvites(): Promise<void> {
    await openCabinet();
    (root().querySelector("#ctabInvites") as HTMLButtonElement).click();
    await flushHttpStart();
  }

  function inviteItems(): HTMLElement[] {
    return [...root().querySelectorAll<HTMLElement>("#inviteList .invite-item")];
  }

  function rowByInvite(id: string): HTMLElement {
    const row = root().querySelector<HTMLElement>(
      `#inviteList .invite-item[data-invite-id="${id}"]`
    );
    if (!row) throw new Error(`missing invite row ${id}`);
    return row;
  }

  it("opens as a focus-trapped dialog, restores focus and routes sign-out", async () => {
    expect(root().querySelector("#adminModal")?.classList.contains("is-hidden")).toBe(true);
    await openCabinet();
    expect(root().querySelector("#adminModal")?.classList.contains("is-hidden")).toBe(false);
    expect(opened).toBe(ONE);
    expect(root().querySelector("#cabinetClose")).toBe(document.activeElement);
    expect(root().querySelector("#cabinetBody")?.textContent).toContain(
      "no one else is here right now"
    );
    expect(root().querySelector("#ctabPeople")?.getAttribute("aria-pressed")).toBe("true");
    expect(root().querySelector("#logoutBtn")).toBeTruthy();
    expect(root().querySelectorAll(".ctab").length).toBe(THREE);

    (root().querySelector("#cabinetClose") as HTMLButtonElement).click();
    await settle();
    expect(root().querySelector("#adminModal")?.classList.contains("is-hidden")).toBe(true);
    expect(document.activeElement).toBe(gear);

    await openCabinet();
    keydown(root().querySelector("#adminModal") as HTMLElement, "Escape");
    await settle();
    expect(root().querySelector("#adminModal")?.classList.contains("is-hidden")).toBe(true);
    expect(document.activeElement).toBe(gear);

    await openCabinet();
    const modal = root().querySelector("#adminModal") as HTMLElement;
    modal.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await settle();
    expect(root().querySelector("#adminModal")?.classList.contains("is-hidden")).toBe(true);

    await openCabinet();
    const closeBtn = root().querySelector("#cabinetClose") as HTMLButtonElement;
    const logout = root().querySelector("#logoutBtn") as HTMLButtonElement;
    closeBtn.focus();
    const backTab = keydown(closeBtn, "Tab", true);
    expect(backTab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(logout);
    const forwardTab = keydown(logout, "Tab");
    expect(forwardTab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closeBtn);

    logout.click();
    await settle();
    expect(signOuts).toBe(ONE);
    expect(bridge.open()).toBe(false);
    expect(root().querySelector("#adminModal")?.classList.contains("is-hidden")).toBe(true);
  });

  it("renders live People snapshots and routes Kick/Ban; Banned isolates unban by username", async () => {
    await openCabinet();
    const maya: CabinetPerson = { id: "p1", name: "Maya", hue: "hsl(30,55%,45%)" };
    const sam: CabinetPerson = { id: "p2", name: "Sam", hue: "hsl(210,55%,45%)" };
    bridge.setPeople([maya, sam]);
    await settle();
    const rows = [...root().querySelectorAll<HTMLElement>("#cabinetBody .crow")];
    expect(rows.length).toBe(TWO);
    expect(rows[ZERO]?.querySelector(".nm")?.textContent).toBe("Maya");
    expect(rows[ONE]?.querySelector(".nm")?.textContent).toBe("Sam");
    const kickButton = rows[ZERO]?.querySelector(".kick");
    const banButton = rows[ONE]?.querySelector(".ban");
    if (!kickButton || !banButton) throw new Error("missing moderation buttons");
    (kickButton as HTMLButtonElement).click();
    (banButton as HTMLButtonElement).click();
    await settle();
    expect(kicked).toEqual([maya]);
    expect(banned).toEqual([sam]);

    // Duplicate display names are unbanned by their durable usernames.
    const dupA: CabinetBan = {
      username: "maya.a",
      name: "Maya",
      hue: "h",
      bannedAt: ZERO,
    };
    const dupB: CabinetBan = {
      username: "maya.b",
      name: "Maya",
      hue: "h",
      bannedAt: ZERO,
    };
    bridge.setBans([dupA, dupB]);
    await settle();
    // People pane is unaffected by an incoming bans snapshot.
    expect(root().querySelector("#cabinetBody")?.textContent).toContain("Maya");
    expect(root().querySelector("#cabinetBody")?.textContent).not.toContain(
      "nobody is in the drawer"
    );

    (root().querySelector("#ctabBanned") as HTMLButtonElement).click();
    await settle();
    expect(bridge.activeTab()).toBe("banned");
    expect(selected).toEqual(["banned"]);
    expect(root().querySelector("#ctabBanned")?.getAttribute("aria-pressed")).toBe("true");
    expect(root().querySelector("#ctabPeople")?.getAttribute("aria-pressed")).toBe("false");
    const bannedRows = [...root().querySelectorAll<HTMLElement>("#cabinetBody .crow")];
    expect(bannedRows.length).toBe(TWO);
    expect(bannedRows[ZERO]?.textContent).toContain("@maya.a");
    expect(bannedRows[ONE]?.textContent).toContain("@maya.b");
    const unbanButton = bannedRows[ONE]?.querySelector("button");
    if (!unbanButton) throw new Error("missing unban button");
    (unbanButton as HTMLButtonElement).click();
    await settle();
    expect(unbanned).toEqual(["maya.b"]);

    bridge.setBans([]);
    await settle();
    expect(root().querySelector("#cabinetBody")?.textContent).toContain(
      "nobody is in the drawer yet"
    );

    // Arrow/Home/End move tab selection and focus within the button group.
    (root().querySelector("#ctabBanned") as HTMLButtonElement).focus();
    keydown(root().querySelector("#ctabBanned") as HTMLElement, "ArrowRight");
    expect(bridge.activeTab()).toBe("invites");
    expect(document.activeElement).toBe(root().querySelector("#ctabInvites"));
    await flushHttpStart();
    ctrl
      .expectOne((req) => req.url === "/admin/invites" && req.method === "GET")
      .flush({ invites: [] });
    await settle();
    (root().querySelector("#cabinetClose") as HTMLButtonElement).click();
    await settle();
    expect(bridge.open()).toBe(false);
  });

  it("loads server-driven invitations via httpResource, shows metadata and usage history", async () => {
    await openCabinet();
    ctrl.expectNone((req) => req.url === "/admin/invites");
    (root().querySelector("#ctabInvites") as HTMLButtonElement).click();
    await flushHttpStart();
    const get = ctrl.expectOne((req) => req.url === "/admin/invites" && req.method === "GET");
    expect(get.request.timeout).toBe(15_000);
    expect(get.request.withCredentials).toBe(true);
    expect(fixture.componentInstance.listLoading()).toBe(true);

    get.flush({
      invites: [
        invite({
          id: "env-bootstrap",
          label: "environment invite",
          createdBy: "env",
          maxUses: null,
          uses: ZERO,
        }),
        invite({ id: "inv-active", label: "qa team", maxUses: TWO, uses: ZERO }),
        invite({
          id: "inv-used",
          label: "finished",
          maxUses: ONE,
          uses: ONE,
          active: false,
        }),
        invite({
          id: "inv-revoked",
          label: "withdrawn",
          revokedAt: ONE,
          active: false,
        }),
      ],
    });
    await settle();
    expect(inviteItems().length).toBe(FOUR);
    expect(rowByInvite("env-bootstrap").textContent).toContain("environment invite");
    expect(rowByInvite("env-bootstrap").textContent).toContain("0/unlimited used");
    expect(rowByInvite("env-bootstrap").querySelector(".revoke")).toBeNull();
    expect(rowByInvite("inv-active").textContent).toContain("2");
    expect(rowByInvite("inv-active").querySelector(".revoke")).toBeTruthy();
    expect(rowByInvite("inv-used").textContent).toContain("used up");
    expect(rowByInvite("inv-revoked").textContent).toContain("revoked");
    expect(rowByInvite("inv-revoked").querySelector(".revoke")).toBeNull();

    // History button expands usage fetched from the server.
    const history = rowByInvite("inv-active").querySelector(".history") as HTMLButtonElement;
    history.click();
    await flushHttpStart();
    const usage = ctrl.expectOne(
      (req) => req.url === "/admin/invites/inv-active/usage" && req.method === "GET"
    );
    expect(usage.request.withCredentials).toBe(true);
    usage.flush({
      usage: [{ username: "maya", usedAt: ZERO, masked: "m***" }],
    });
    await settle();
    const expanded = rowByInvite("inv-active").querySelector(".invite-usage");
    expect(expanded?.textContent).toContain("maya");
    expect(
      (rowByInvite("inv-active").querySelector(".history") as HTMLButtonElement).getAttribute(
        "aria-expanded"
      )
    ).toBe("true");

    // Collapse cancels/clears the history UI and can be reopened.
    history.click();
    await settle();
    expect(rowByInvite("inv-active").querySelector(".invite-usage")).toBeNull();
    expect(history.getAttribute("aria-expanded")).toBe("false");
  });

  it("cancels stale invite reads when leaving the tab or closing the dialog", async () => {
    await openInvites();
    const stale = ctrl.expectOne((req) => req.url === "/admin/invites" && req.method === "GET");
    (root().querySelector("#ctabPeople") as HTMLButtonElement).click();
    await settle();
    expect(stale.cancelled).toBe(true);
    (root().querySelector("#ctabInvites") as HTMLButtonElement).click();
    await flushHttpStart();
    const fresh = ctrl.expectOne((req) => req.url === "/admin/invites" && req.method === "GET");
    fresh.flush({ invites: [invite({ id: "inv-active", label: "qa team" })] });
    await settle();
    rowByInvite("inv-active")
      .querySelector(".history")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushHttpStart();
    const pendingUsage = ctrl.expectOne(
      (req) => req.url === "/admin/invites/inv-active/usage" && req.method === "GET"
    );
    (root().querySelector("#cabinetClose") as HTMLButtonElement).click();
    await settle();
    expect(pendingUsage.cancelled).toBe(true);
    expect(bridge.open()).toBe(false);
  });

  it("maps a failed list to the retry copy and refetches on retry", async () => {
    await openInvites();
    ctrl
      .expectOne((req) => req.url === "/admin/invites" && req.method === "GET")
      .flush(null, { status: ZERO, statusText: "Network Error" });
    await settle();
    expect(root().querySelector("#cabinetBody")?.textContent).toContain(
      "Couldn't reach the office — check your connection and try again."
    );
    expect(root().querySelector(".invite-error [role='alert']")?.textContent).toContain(
      "Couldn't reach the office"
    );
    const retry = root().querySelector("#retryInvites") as HTMLButtonElement;
    expect(retry).toBeTruthy();
    retry.click();
    await flushHttpStart();
    const second = ctrl.expectOne((req) => req.url === "/admin/invites" && req.method === "GET");
    second.flush({ invites: [invite({ label: "retried" })] });
    await settle();
    expect(rowByInvite("inv-active").textContent).toContain("retried");
  });

  it("mints invites through Signal Forms + httpResource, reveals the code once and copies it", async () => {
    await openInvites();
    ctrl
      .expectOne((req) => req.url === "/admin/invites" && req.method === "GET")
      .flush({ invites: [] });
    await settle();
    const form = root().querySelector("#inviteMintForm") as HTMLFormElement;
    const label = root().querySelector("#inviteLabel") as HTMLInputElement;
    const days = root().querySelector("#inviteDays") as HTMLInputElement;
    const uses = root().querySelector("#inviteUses") as HTMLInputElement;
    expect(days.value).toBe("7");
    expect(uses.value).toBe("1");

    fill(days, "31");
    await settle();
    submit(form);
    await settle();
    expect(fixture.componentInstance.inviteForm.expiryDays().invalid()).toBe(true);
    expect(fixture.componentInstance.inviteForm.expiryDays().touched()).toBe(true);
    expect(days.getAttribute("aria-invalid")).toBe("true");
    expect(days.getAttribute("aria-describedby")).toContain("inviteDaysErr");
    expect(root().querySelector("#inviteDaysErr")?.textContent).toContain("1–30 days");
    ctrl.expectNone((req) => req.url === "/admin/invites" && req.method === "POST");

    fill(label, "  qa team  ");
    fill(days, "2");
    fill(uses, "2");
    await settle();
    submit(form);
    await flushHttpStart();
    const mint = ctrl.expectOne((req) => req.url === "/admin/invites" && req.method === "POST");
    expect(mint.request.withCredentials).toBe(true);
    expect(mint.request.body).toEqual({ label: "qa team", expiryDays: TWO, maxUses: TWO });
    expect(root().querySelector("#mintInvite")?.hasAttribute("disabled")).toBe(true);
    mint.flush({
      ok: true,
      id: "mint-1",
      token: "TOKEN-ONE-TIME-SECRET",
      label: "qa team",
      expiresAt: null,
      maxUses: TWO,
    });
    await flushHttpStart();
    expect(toasts).toContainEqual([
      "Invitation minted — copy it now, it won't be shown again",
      undefined,
    ]);
    expect(root().querySelector(".crow.invite .ic")?.textContent).toBe("TOKEN-ONE-TIME-SECRET");
    expect((root().querySelector("#copyInvite") as HTMLButtonElement).disabled).toBe(false);
    expect(label.value).toBe("");
    expect(days.value).toBe("7");
    expect(uses.value).toBe("1");

    ctrl
      .expectOne((req) => req.url === "/admin/invites" && req.method === "GET")
      .flush({
        invites: [invite({ id: "mint-1", label: "qa team", uses: ZERO, maxUses: TWO })],
      });
    await settle();
    expect(rowByInvite("mint-1").textContent).toContain("qa team");

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    (root().querySelector("#copyInvite") as HTMLButtonElement).click();
    await Promise.resolve();
    await settle();
    expect(writeText).toHaveBeenCalledWith("TOKEN-ONE-TIME-SECRET");
    expect(toasts).toContainEqual(["Invitation copied — share it privately", undefined]);

    // Closing forgets the one-time plaintext token.
    (root().querySelector("#cabinetClose") as HTMLButtonElement).click();
    await settle();
    expect(fixture.componentInstance.mintedToken()).toBeNull();
  });

  it("maps server validation errors without losing input and revokes with a list refresh", async () => {
    await openInvites();
    ctrl
      .expectOne((req) => req.url === "/admin/invites" && req.method === "GET")
      .flush({ invites: [invite({ id: "inv-active", label: "qa team" })] });
    await settle();
    const form = root().querySelector("#inviteMintForm") as HTMLFormElement;
    const label = root().querySelector("#inviteLabel") as HTMLInputElement;
    fill(label, "bad\u0007label");
    await settle();
    submit(form);
    await settle();
    // The control-character validator blocks locally before HTTP.
    expect(fixture.componentInstance.inviteForm.label().invalid()).toBe(true);
    expect(root().querySelector("#inviteLabelErr")?.textContent).toContain("control characters");
    ctrl.expectNone((req) => req.url === "/admin/invites" && req.method === "POST");

    fill(label, "valid");
    await settle();
    submit(form);
    await flushHttpStart();
    ctrl
      .expectOne((req) => req.url === "/admin/invites" && req.method === "POST")
      .flush(
        { error: "bad_label", message: "name contains characters that aren't allowed" },
        { status: 422, statusText: "Unprocessable Entity" }
      );
    await settle();
    const err = root().querySelector("#inviteMintErr") as HTMLElement;
    expect(err.classList.contains("is-hidden")).toBe(false);
    expect(err.textContent).toContain(
      "That label isn't valid — use up to 64 printable characters."
    );
    expect(label.value).toBe("valid");
    expect(label.getAttribute("aria-describedby")).toContain("inviteMintErr");

    const revoke = rowByInvite("inv-active").querySelector(".revoke") as HTMLButtonElement;
    revoke.click();
    await flushHttpStart();
    const post = ctrl.expectOne(
      (req) => req.url === "/admin/invites/inv-active/revoke" && req.method === "POST"
    );
    expect(post.request.withCredentials).toBe(true);
    expect(root().querySelector("#inviteList .revoke")?.hasAttribute("disabled")).toBe(true);
    post.flush({ ok: true });
    await flushHttpStart();
    expect(toasts).toContainEqual(["Invitation revoked", undefined]);
    ctrl
      .expectOne((req) => req.url === "/admin/invites" && req.method === "GET")
      .flush({ invites: [invite({ id: "inv-active", label: "qa team", revokedAt: ONE })] });
    await settle();
    expect(rowByInvite("inv-active").textContent).toContain("revoked");
    expect(rowByInvite("inv-active").querySelector(".revoke")).toBeNull();
  });
  it("renders moderation actions, routes mute/timeout/roles and restricts invites to keepers", async () => {
    await openCabinet();
    const bob: CabinetPerson = {
      id: "p1",
      username: "bob",
      name: "Bob",
      hue: "hsl(140,55%,45%)",
      muted: true,
    };
    const cara: CabinetPerson = {
      id: "p2",
      username: "cara",
      name: "Cara",
      hue: "hsl(30,55%,45%)",
      timedOut: true,
      isModerator: true,
    };
    // Moderator (not keeper): People + Banned only, no role/invite controls.
    bridge.setRole(false, true);
    bridge.setPeople([bob, cara]);
    await settle();
    expect(root().querySelector("#ctabInvites")).toBeNull();
    const rows = [...root().querySelectorAll<HTMLElement>("#cabinetBody .person-row")];
    expect(rows.length).toBe(TWO);
    expect(rows[ZERO]?.textContent).toContain("@bob");
    expect(rows[ZERO]?.querySelector(".sanction-tag")?.textContent).toBe("muted");
    expect(rows[ONE]?.querySelector(".role-tag")?.textContent).toBe("moderator");
    expect(rows[ZERO]?.querySelector(".mod-role")).toBeNull();
    expect(rows[ZERO]?.querySelector<HTMLButtonElement>(".mod-mute")?.textContent?.trim()).toBe(
      "Unmute"
    );
    const muteBtn = rows[ZERO]?.querySelector<HTMLButtonElement>(".mod-mute");
    expect(muteBtn?.getAttribute("aria-label")).toBe("Unmute Bob");
    muteBtn?.click();
    expect(mutes).toEqual([[bob, false]]);

    // Timed-out person exposes Clear timeout instead of a duration select.
    expect(rows[ONE]?.querySelector(".mod-duration")).toBeNull();
    const clearBtn = rows[ONE]?.querySelector<HTMLButtonElement>(".mod-untimeout");
    expect(clearBtn?.getAttribute("aria-label")).toBe("Clear Cara's timeout");
    clearBtn?.click();
    expect(clearedTimeouts).toEqual([cara]);

    // Second person without timedOut gets duration select + Timeout button.
    bridge.setPeople([{ ...cara, timedOut: false, muted: false }]);
    await settle();
    const row = root().querySelector<HTMLElement>("#cabinetBody .person-row");
    const select = row?.querySelector<HTMLSelectElement>(".mod-duration");
    expect(select?.getAttribute("aria-label")).toBe("Timeout duration for Cara");
    select!.value = "900";
    select!.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    (row?.querySelector(".mod-timeout") as HTMLButtonElement).click();
    expect(timeouts).toEqual([[{ ...cara, timedOut: false, muted: false }, 900]]);

    // Moderator cannot open Invites; keeper gets role controls + Invites back.
    bridge.setRole(true, false);
    bridge.setPeople([bob]);
    await settle();
    expect(root().querySelector("#ctabInvites")).toBeTruthy();
    const roleBtn = root().querySelector<HTMLButtonElement>(".mod-role");
    expect(roleBtn?.textContent?.trim()).toBe("Make moderator");
    expect(roleBtn?.getAttribute("aria-label")).toBe("Make Bob a moderator");
    roleBtn?.click();
    expect(roleChanges).toEqual([[bob, true]]);

    bridge.setPeople([{ ...bob, isModerator: true }]);
    await settle();
    expect(root().querySelector(".mod-role")?.textContent?.trim()).toBe("Remove moderator");
  });

  it("mints scoped guest passes with TTL/uses/geofence and Keeper reset links", async () => {
    await openInvites();
    ctrl
      .expectOne((req) => req.url === "/admin/invites" && req.method === "GET")
      .flush({ invites: [] });
    await settle();
    expect(root().querySelector("#inviteDays")).toBeTruthy();
    expect(root().querySelector("#inviteHours")).toBeNull();
    (root().querySelector("#inviteKindGuest") as HTMLButtonElement).click();
    await flushHttpStart();
    const mapReq = ctrl.expectOne((req) => req.url === "/maps/office.json" && req.method === "GET");
    mapReq.flush({
      regions: [
        { id: "pod1", name: "Pod 1" },
        { id: "large1", name: "Large 1" },
      ],
    });
    await settle();
    expect(root().querySelector("#inviteDays")).toBeNull();
    expect(root().querySelector("#inviteHours")).toBeTruthy();
    expect(root().querySelector("#inviteRegions")?.textContent).toContain("Pod 1");
    expect(root().querySelector("#inviteKindGuest")?.getAttribute("aria-pressed")).toBe("true");

    const form = root().querySelector("#inviteMintForm") as HTMLFormElement;
    const label = root().querySelector("#inviteLabel") as HTMLInputElement;
    const hours = root().querySelector("#inviteHours") as HTMLInputElement;
    const uses = root().querySelector("#inviteUses") as HTMLInputElement;
    expect(hours.value).toBe("12");

    fill(hours, "25");
    await settle();
    submit(form);
    await settle();
    expect(root().querySelector("#inviteHoursErr")?.textContent).toContain("1–24 hours");
    expect(hours.getAttribute("aria-invalid")).toBe("true");
    ctrl.expectNone((req) => req.url === "/admin/invites" && req.method === "POST");

    fill(label, "visitor");
    fill(hours, "2");
    fill(uses, "2");
    const regions = root().querySelector("#inviteRegions") as HTMLSelectElement;
    const pod1 = [...regions.options].find((o) => o.value === "pod1")!;
    pod1.selected = true;
    regions.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(root().querySelector("#inviteRegions")?.parentElement?.textContent).toContain(
      "1 selected"
    );
    submit(form);
    await flushHttpStart();
    const mint = ctrl.expectOne((req) => req.url === "/admin/invites" && req.method === "POST");
    expect(mint.request.body).toEqual({
      label: "visitor",
      kind: "guest_pass",
      expiryHours: TWO,
      maxUses: TWO,
      allowedRegionIds: ["pod1"],
    });
    mint.flush({
      ok: true,
      id: "pass-1",
      kind: "guest_pass",
      token: "GUEST-LINK-SECRET",
      url: "/guest/GUEST-LINK-SECRET",
      label: "visitor",
      expiresAt: null,
      maxUses: TWO,
      allowedRegionIds: ["pod1"],
    });
    await flushHttpStart();
    expect(toasts.some(([msg]) => String(msg).includes("Guest pass minted"))).toBe(true);
    expect(root().querySelector(".crow.invite .ic")?.textContent).toContain(
      "/guest/GUEST-LINK-SECRET"
    );
    expect(root().querySelector(".crow.invite .ic")?.textContent).toMatch(/^https?:\/\//);
    expect(root().querySelector("#copyInvite")?.textContent?.trim()).toBe("Copy link");
    ctrl
      .expectOne((req) => req.url === "/admin/invites" && req.method === "GET")
      .flush({
        invites: [
          {
            id: "pass-1",
            label: "visitor",
            createdAt: ZERO,
            expiresAt: null,
            maxUses: TWO,
            uses: ZERO,
            revokedAt: null,
            createdBy: "root",
            active: true,
            kind: "guest_pass",
            allowedRegionIds: ["pod1"],
          },
        ],
      });
    await settle();
    const guestRow = rowByInvite("pass-1");
    expect(guestRow.textContent).toContain("guest pass");
    expect(guestRow.textContent).toContain("regions: pod1");

    // Keeper-only reset link minting from the People pane.
    bridge.setPeople([{ id: "p1", username: "maya", name: "Maya", hue: "hsl(30,55%,45%)" }]);
    (root().querySelector("#ctabPeople") as HTMLButtonElement).click();
    await settle();
    const resetBtn = root().querySelector<HTMLButtonElement>(".mod-reset-link");
    expect(resetBtn?.getAttribute("aria-label")).toBe("Mint password reset link for Maya");
    resetBtn?.click();
    await flushHttpStart();
    const resetReq = ctrl.expectOne(
      (req) => req.url === "/admin/accounts/maya/reset-token" && req.method === "POST"
    );
    expect(resetReq.request.withCredentials).toBe(true);
    resetReq.flush({
      ok: true,
      token: "RESET-TOKEN-SECRET",
      url: "/reset?token=RESET-TOKEN-SECRET",
      expiresAt: 1_800_000_900,
      expiresInSeconds: 900,
    });
    await settle();
    expect(root().querySelector("#resetLinkValue")?.textContent).toBe(
      "/reset?token=RESET-TOKEN-SECRET"
    );
    expect(root().querySelector("#resetLinkBox")?.textContent).toContain("@maya");
    expect(toasts.some(([msg]) => String(msg).includes("Reset link minted"))).toBe(true);
  });
  it("enforces hidden-field validity by kind and blocks guest minting until the map region list loads", async () => {
    await openInvites();
    ctrl
      .expectOne((req) => req.url === "/admin/invites" && req.method === "GET")
      .flush({ invites: [] });
    await settle();

    // Invalid signup-invite days must not block a guest-pass submission.
    const days = root().querySelector("#inviteDays") as HTMLInputElement;
    fill(days, "31");
    await settle();
    (root().querySelector("#inviteKindGuest") as HTMLButtonElement).click();
    await flushHttpStart();
    const mapFail = ctrl.expectOne(
      (req) => req.url === "/maps/office.json" && req.method === "GET"
    );
    mapFail.flush({ error: "unavailable" }, { status: 503, statusText: "Service Unavailable" });
    await settle();
    expect(root().querySelector("#inviteRegionsErr")?.textContent).toContain(
      "Couldn't load Regions"
    );
    expect((root().querySelector("#mintInvite") as HTMLButtonElement).disabled).toBe(true);
    expect(fixture.componentInstance.inviteForm.expiryDays().hidden()).toBe(true);
    expect(fixture.componentInstance.inviteForm.expiryHours().valid()).toBe(true);

    const label = root().querySelector("#inviteLabel") as HTMLInputElement;
    const hours = root().querySelector("#inviteHours") as HTMLInputElement;
    const uses = root().querySelector("#inviteUses") as HTMLInputElement;
    fill(label, "visitor");
    fill(hours, "2");
    fill(uses, "2");
    await settle();
    const form = root().querySelector("#inviteMintForm") as HTMLFormElement;
    submit(form);
    await settle();
    ctrl.expectNone((req) => req.url === "/admin/invites" && req.method === "POST");

    (root().querySelector("#retryRegions") as HTMLButtonElement).click();
    await flushHttpStart();
    ctrl
      .expectOne((req) => req.url === "/maps/office.json" && req.method === "GET")
      .flush({ regions: [{ id: "pod1", name: "Pod 1" }] });
    await settle();
    expect(root().querySelector("#inviteRegionsErr")).toBeNull();
    expect((root().querySelector("#mintInvite") as HTMLButtonElement).disabled).toBe(false);

    submit(form);
    await flushHttpStart();
    const mint = ctrl.expectOne((req) => req.url === "/admin/invites" && req.method === "POST");
    expect(mint.request.body).toEqual({
      label: "visitor",
      kind: "guest_pass",
      expiryHours: TWO,
      maxUses: TWO,
      allowedRegionIds: [],
    });
    mint.flush({
      ok: true,
      id: "pass-2",
      kind: "guest_pass",
      token: "GUEST-SECOND",
      url: "/guest/GUEST-SECOND",
      label: "visitor",
      expiresAt: null,
      maxUses: TWO,
      allowedRegionIds: [],
    });
    await flushHttpStart();
    ctrl
      .expectOne((req) => req.url === "/admin/invites" && req.method === "GET")
      .flush({ invites: [] });
    await settle();
  });

  it("announces and retries a failed usage-history load", async () => {
    await openInvites();
    ctrl
      .expectOne((req) => req.url === "/admin/invites" && req.method === "GET")
      .flush({ invites: [invite({ id: "inv-active", label: "qa team" })] });
    await settle();
    (rowByInvite("inv-active").querySelector(".history") as HTMLButtonElement).click();
    await flushHttpStart();
    const usage = ctrl.expectOne(
      (req) => req.url === "/admin/invites/inv-active/usage" && req.method === "GET"
    );
    expect(
      rowByInvite("inv-active").querySelector(".invite-usage [role='status']")?.textContent
    ).toContain("loading history");
    usage.flush(null, { status: ZERO, statusText: "Network Error" });
    await settle();
    const expanded = rowByInvite("inv-active").querySelector(".invite-usage") as HTMLElement;
    expect(expanded.querySelector("[role='alert']")?.textContent).toContain("Couldn't reach");
    const retry = [...expanded.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Try again"
    );
    expect(retry).toBeTruthy();
    retry!.click();
    await flushHttpStart();
    ctrl
      .expectOne((req) => req.url === "/admin/invites/inv-active/usage" && req.method === "GET")
      .flush({ usage: [] });
    await settle();
    expect(rowByInvite("inv-active").querySelector(".invite-usage")?.textContent).toContain(
      "no one has used this code yet."
    );
  });
});
