import {
  HttpErrorResponse,
  httpResource,
  provideHttpClient,
  type HttpResourceRequest,
} from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { ApplicationRef, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  fetchWithTimeout,
  httpErrorBody,
  isAbortError,
  isHttpErrorLike,
  isNetworkHttpError,
  NETWORK_ERROR_COPY,
  observeHttpRequest,
} from "./http-resource";

async function flush(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("shared HTTP resource helpers", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    TestBed.resetTestingModule();
  });

  it("normalizes object and stringified error bodies and detects transport errors", () => {
    const objectError = { status: 409, error: { error: "conflict", message: "Taken" } };
    expect(isHttpErrorLike(objectError)).toBe(true);
    expect(isNetworkHttpError(objectError)).toBe(false);
    expect(httpErrorBody<{ error: string }>(objectError)).toEqual({
      error: "conflict",
      message: "Taken",
    });

    const stringBody = { status: 422, error: '{"error":"bad_name"}' };
    expect(httpErrorBody<{ error: string }>(stringBody)).toEqual({ error: "bad_name" });

    expect(httpErrorBody({ status: 500, error: "[1,2]" })).toEqual([1, 2]);
    expect(httpErrorBody({ status: 500, error: "plain text" })).toBeNull();
    expect(httpErrorBody({ status: 504, error: '{"broken":' })).toBeNull();
    expect(httpErrorBody({ status: 502, error: null })).toBeNull();
    expect(httpErrorBody(new Error("nope"))).toBeNull();
    expect(httpErrorBody(null)).toBeNull();

    const network = { status: 0, error: new ProgressEvent("error") };
    expect(isHttpErrorLike(network)).toBe(true);
    expect(isNetworkHttpError(network)).toBe(true);
    expect(isHttpErrorLike("status 0")).toBe(false);
    expect(isNetworkHttpError(null)).toBe(false);

    const angularError = new HttpErrorResponse({
      status: 503,
      statusText: "Unavailable",
      error: '{"error":"unavailable"}',
    });
    expect(isHttpErrorLike(angularError)).toBe(true);
    expect(isNetworkHttpError(angularError)).toBe(false);
    expect(httpErrorBody(angularError)).toEqual({ error: "unavailable" });
    expect(NETWORK_ERROR_COPY).toContain("office");
    expect(DEFAULT_REQUEST_TIMEOUT_MS).toBe(15_000);
  });

  it("recognizes DOMException and Error abort-shaped failures", () => {
    expect(isAbortError(new DOMException("aborted", "AbortError"))).toBe(true);
    const error = new Error("stopped");
    error.name = "AbortError";
    expect(isAbortError(error)).toBe(true);
    expect(isAbortError(new Error("boom"))).toBe(false);
    expect(isAbortError({ name: "AbortError" })).toBe(false);
    expect(isAbortError(null)).toBe(false);
  });

  it("aborts a bounded fetch after timeoutMs and rejects with AbortError", async () => {
    vi.useFakeTimers();
    const fetchSpy = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("timed out", "AbortError"));
        });
      });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const pending = fetchWithTimeout("/slow", { method: "POST" }, { timeoutMs: 500 });
    const rejected = expect(pending).rejects.toSatisfy((err: unknown) => isAbortError(err));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const signal = fetchSpy.mock.calls[0]?.[1]?.signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    await rejected;
    expect(signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("propagates an active outer signal and cleans up its listener and timer", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const addSpy = vi.spyOn(controller.signal, "addEventListener");
    const removeSpy = vi.spyOn(controller.signal, "removeEventListener");
    let capturedSignal: AbortSignal | undefined;
    const fetchSpy = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        const abort = (): void => reject(new DOMException("aborted", "AbortError"));
        if (init?.signal?.aborted) abort();
        else init?.signal?.addEventListener("abort", abort);
      });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const pending = fetchWithTimeout("/cancel", {}, { outerSignal: controller.signal });
    const rejected = expect(pending).rejects.toSatisfy((err: unknown) => isAbortError(err));
    controller.abort();
    await rejected;
    expect(capturedSignal?.aborted).toBe(true);
    expect(addSpy).toHaveBeenCalledWith("abort", expect.any(Function), { once: true });
    const installed = addSpy.mock.calls[0]?.[1];
    expect(removeSpy).toHaveBeenCalledWith("abort", installed);
    expect(vi.getTimerCount()).toBe(0);

    // An already-aborted outer signal marks the request signal up front.
    const preAborted = fetchWithTimeout("/already", {}, { outerSignal: controller.signal });
    await expect(preAborted).rejects.toSatisfy((err: unknown) => isAbortError(err));
    expect(capturedSignal?.aborted).toBe(true);
  });

  it("honors standard RequestInit.signal and combines it with outerSignal", async () => {
    vi.useFakeTimers();
    const outer = new AbortController();
    const initController = new AbortController();
    let capturedSignal: AbortSignal | undefined;
    const fetchSpy = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        const abort = (): void => reject(new DOMException("aborted", "AbortError"));
        if (init?.signal?.aborted) abort();
        else init?.signal?.addEventListener("abort", abort);
      });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const pending = fetchWithTimeout(
      "/init-signal",
      { signal: initController.signal },
      { outerSignal: outer.signal }
    );
    const rejected = expect(pending).rejects.toSatisfy((err: unknown) => isAbortError(err));
    initController.abort();
    await rejected;
    expect(capturedSignal?.aborted).toBe(true);
    expect(outer.signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    const preAborted = fetchWithTimeout("/pre", { signal: initController.signal }, {});
    await expect(preAborted).rejects.toSatisfy((err: unknown) => isAbortError(err));
    expect(capturedSignal?.aborted).toBe(true);
  });

  it("keeps the timeout armed until the response consumer finishes reading the body", async () => {
    vi.useFakeTimers();
    let releaseBody: () => void = () => {};
    const fetchSpy = vi.fn(async () => new Response("hello", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    let consumed: string | null = null;
    const pending = fetchWithTimeout("/body", {}, { timeoutMs: 200 }, async (res) => {
      await new Promise<void>((resolve) => {
        releaseBody = resolve;
      });
      const text = await res.text();
      consumed = text;
      return text;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(vi.getTimerCount()).toBe(1);
    releaseBody();
    await pending;
    expect(consumed).toBe("hello");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the timeout timer and outer listener after a successful response", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const addSpy = vi.spyOn(controller.signal, "addEventListener");
    const removeSpy = vi.spyOn(controller.signal, "removeEventListener");
    const response = new Response('{"ok":true}', { status: 200 });
    const fetchSpy = vi.fn(async () => response);
    vi.stubGlobal("fetch", fetchSpy);

    const result = await fetchWithTimeout(
      "/ok",
      { headers: { accept: "application/json" } },
      {
        outerSignal: controller.signal,
      }
    );
    expect(result).toBe(response);
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    const installed = addSpy.mock.calls[0]?.[1];
    expect(removeSpy).toHaveBeenCalledWith("abort", installed);
  });

  it("observes a one-shot source request, clears it before handlers, and avoids re-triggering", async () => {
    await TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const appRef = TestBed.inject(ApplicationRef);
    const ctrl = TestBed.inject(HttpTestingController);
    const request = signal<HttpResourceRequest | undefined>(undefined);
    const resource = TestBed.runInInjectionContext(() =>
      httpResource<{ ok: boolean }>(() => request())
    );
    const values: Array<{ ok: boolean }> = [];
    const errors: unknown[] = [];
    let clearedBeforeHandler = false;
    TestBed.runInInjectionContext(() =>
      observeHttpRequest(request, resource, {
        onValue: (value) => {
          clearedBeforeHandler = request() === undefined;
          values.push(value ?? { ok: false });
        },
        onError: (error) => {
          errors.push(error);
        },
      })
    );
    appRef.tick();
    ctrl.expectNone("/one-shot");

    request.set({ url: "/one-shot", method: "POST", body: { n: 1 } });
    appRef.tick();
    const req = ctrl.expectOne("/one-shot");
    expect(req.request.method).toBe("POST");
    expect(req.request.body).toEqual({ n: 1 });
    req.flush({ ok: true });
    appRef.tick();
    await flush();
    appRef.tick();
    expect(values).toEqual([{ ok: true }]);
    expect(errors).toEqual([]);
    expect(clearedBeforeHandler).toBe(true);
    expect(request()).toBeUndefined();
    ctrl.verify();
  });

  it("routes one-shot errors to onError and clears the request", async () => {
    await TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const appRef = TestBed.inject(ApplicationRef);
    const ctrl = TestBed.inject(HttpTestingController);
    const request = signal<HttpResourceRequest | undefined>(undefined);
    const resource = TestBed.runInInjectionContext(() =>
      httpResource<{ ok: boolean }>(() => request())
    );
    const values: unknown[] = [];
    const errors: unknown[] = [];
    TestBed.runInInjectionContext(() =>
      observeHttpRequest(request, resource, {
        onValue: (value) => values.push(value),
        onError: (error) => {
          expect(request()).toBeUndefined();
          errors.push(error);
        },
      })
    );
    appRef.tick();

    request.set({ url: "/fail-once", method: "GET" });
    appRef.tick();
    ctrl
      .expectOne("/fail-once")
      .flush({ error: "boom" }, { status: 500, statusText: "Server Error" });
    appRef.tick();
    await flush();
    appRef.tick();
    expect(values).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(request()).toBeUndefined();
    ctrl.verify();
  });
});
