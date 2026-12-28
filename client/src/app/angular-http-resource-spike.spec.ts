import { httpResource, provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { ApplicationRef, Service } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, describe, expect, it } from "vitest";

interface Me {
  username: string;
  name: string;
}

@Service()
class MeService {
  readonly me = httpResource<Me>(() => "/me");
}

describe("httpResource spike", () => {
  afterEach(() => TestBed.resetTestingModule());

  function setup() {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const appRef = TestBed.inject(ApplicationRef);
    const svc = TestBed.runInInjectionContext(() => new MeService());
    const ctrl = TestBed.inject(HttpTestingController);
    appRef.tick();
    return { appRef, svc, ctrl };
  }

  it("loads a signal resource and exposes success/value/status", async () => {
    const { appRef, svc, ctrl } = setup();
    expect(svc.me.hasValue()).toBe(false);
    const req = ctrl.expectOne("/me");
    req.flush({ username: "maya", name: "Maya" });
    appRef.tick();
    await fixtureTick();
    expect(svc.me.hasValue()).toBe(true);
    expect(svc.me.value()).toEqual({ username: "maya", name: "Maya" });
    expect(svc.me.status()).toBe("resolved");
    ctrl.verify();
  });

  it("surfaces a 401 error without reading value()", async () => {
    const { appRef, svc, ctrl } = setup();
    const req = ctrl.expectOne("/me");
    req.flush({ error: "unauthorized" }, { status: 401, statusText: "Unauthorized" });
    appRef.tick();
    await fixtureTick();
    expect(svc.me.hasValue()).toBe(false);
    expect(svc.me.error()).toBeTruthy();
    expect(svc.me.status()).toBe("error");
    expect(svc.me.statusCode()).toBe(401);
    ctrl.verify();
  });
});

async function fixtureTick(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}
