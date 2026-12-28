import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { ApplicationRef } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type SessionProfile, SESSION_RESTORE_TIMEOUT_MS, SessionService } from "./session.service";

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("SessionService (httpResource /me restore)", () => {
  let service: SessionService;
  let ctrl: HttpTestingController;
  let appRef: ApplicationRef;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(SessionService);
    ctrl = TestBed.inject(HttpTestingController);
    appRef = TestBed.inject(ApplicationRef);
    appRef.tick();
  });

  afterEach(() => {
    ctrl.verify();
    TestBed.resetTestingModule();
  });

  it("sends no request until restore() is called, then loads the profile", async () => {
    expect(service.active()).toBe(false);
    expect(service.profile.hasValue()).toBe(false);
    expect(service.settled()).toBe(false);
    expect(service.unavailable()).toBe(false);
    ctrl.expectNone("/me");

    service.restore();
    appRef.tick();
    expect(service.active()).toBe(true);
    const req = ctrl.expectOne("/me");
    expect(req.request.method).toBe("GET");
    expect(req.request.timeout).toBe(SESSION_RESTORE_TIMEOUT_MS);
    // While `/me` is in flight the gate is neither settled nor unavailable.
    expect(service.settled()).toBe(false);
    expect(service.unavailable()).toBe(false);
    const profile: SessionProfile = {
      ok: true,
      username: "maya",
      name: "Maya R.",
      hue: "hsl(30,55%,45%)",
      isAdmin: false,
    };
    req.flush(profile);
    appRef.tick();
    await flushMicrotasks();
    expect(service.profile.hasValue()).toBe(true);
    expect(service.profile.value()).toEqual(profile);
    expect(service.isAuthenticated()).toBe(true);
    expect(service.profile.status()).toBe("resolved");
    expect(service.settled()).toBe(true);
    expect(service.unavailable()).toBe(false);
  });

  it("a 401 rejected cookie leaves no profile and settles unauthenticated (not unavailable)", async () => {
    service.restore();
    appRef.tick();
    const req = ctrl.expectOne("/me");
    expect(service.settled()).toBe(false);
    expect(service.unavailable()).toBe(false);
    expect(service.failureSummary()).toBeNull();
    req.flush({ error: "auth_required" }, { status: 401, statusText: "Unauthorized" });
    appRef.tick();
    await flushMicrotasks();
    expect(service.profile.hasValue()).toBe(false);
    expect(service.profile.status()).toBe("error");
    expect(service.profile.statusCode()).toBe(401);
    expect(service.isAuthenticated()).toBe(false);
    expect(service.settled()).toBe(true);
    expect(service.unavailable()).toBe(false);
  });

  it("a 5xx/network failure settles as unavailable so the gate can show recovery instead of login", async () => {
    service.restore();
    appRef.tick();
    const req = ctrl.expectOne("/me");
    req.flush(
      { error: "unavailable", message: "SECRET_SENTINEL_PROFILE_DATA" },
      { status: 503, statusText: "Service Unavailable" }
    );
    appRef.tick();
    await flushMicrotasks();
    expect(service.isAuthenticated()).toBe(false);
    expect(service.profile.status()).toBe("error");
    expect(service.profile.statusCode()).toBe(503);
    expect(service.settled()).toBe(true);
    expect(service.unavailable()).toBe(true);
    const summary = service.failureSummary();
    expect(summary).toEqual({ status: 503, error: "HttpErrorResponse" });
    expect(JSON.stringify(summary)).not.toContain("SECRET_SENTINEL");
  });

  it("a transport timeout/network error (no status code) is unavailable, not unauthenticated", async () => {
    service.restore();
    appRef.tick();
    const req = ctrl.expectOne("/me");
    req.error(new ProgressEvent("error"));
    appRef.tick();
    await flushMicrotasks();
    expect(service.isAuthenticated()).toBe(false);
    expect(service.profile.status()).toBe("error");
    expect(service.profile.statusCode()).toBe(0);
    expect(service.settled()).toBe(true);
    expect(service.unavailable()).toBe(true);
    expect(service.failureSummary()).toEqual({ status: 0, error: "HttpErrorResponse" });
  });

  it("clear() skips subsequent requests and resets active/unavailable state", async () => {
    service.restore();
    appRef.tick();
    ctrl.expectOne("/me").flush({ ok: false, username: "", name: "", hue: "", isAdmin: false });
    service.clear();
    appRef.tick();
    await flushMicrotasks();
    expect(service.active()).toBe(false);
    expect(service.profile.hasValue()).toBe(false);
    expect(service.settled()).toBe(false);
    expect(service.unavailable()).toBe(false);
    ctrl.expectNone("/me");
  });

  it("clear() while /me is in flight cancels the resource and resets the gate", async () => {
    service.restore();
    appRef.tick();
    const req = ctrl.expectOne("/me");
    service.clear();
    appRef.tick();
    expect(req.cancelled).toBe(true);
    await flushMicrotasks();
    expect(service.active()).toBe(false);
    expect(service.settled()).toBe(false);
    expect(service.unavailable()).toBe(false);
    expect(service.failureSummary()).toBeNull();
    expect(service.profile.hasValue()).toBe(false);
  });

  it("treats a 200 {ok:false} profile as settled unauthenticated, not unavailable", async () => {
    service.restore();
    appRef.tick();
    ctrl.expectOne("/me").flush({ ok: false, username: "", name: "", hue: "", isAdmin: false });
    appRef.tick();
    await flushMicrotasks();
    expect(service.profile.status()).toBe("resolved");
    expect(service.isAuthenticated()).toBe(false);
    expect(service.settled()).toBe(true);
    expect(service.unavailable()).toBe(false);
    expect(service.failureSummary()).toBeNull();
  });

  it("bounds the restore request with the session-check timeout budget", () => {
    expect(SESSION_RESTORE_TIMEOUT_MS).toBe(8000);
  });
});
