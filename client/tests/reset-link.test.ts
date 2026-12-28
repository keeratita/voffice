import { describe, expect, test, vi } from "vitest";
import {
  RESET_TOKEN_MAX_LENGTH,
  RESET_TOKEN_MIN_LENGTH,
  RESET_TOKEN_STORAGE_KEY,
  RESET_TOKEN_TTL_MS,
  clearResetLinkPath,
  clearStoredResetToken,
  readStoredResetToken,
  storeResetToken,
  isPlausibleResetToken,
  resetTokenFromLocation,
} from "../src/app/reset-link";

describe("password reset link parsing", () => {
  test("only accepts bounded alphanumeric tokens on the /reset route", () => {
    const token = "a".repeat(32);
    expect(resetTokenFromLocation({ pathname: "/reset", search: `?token=${token}` })).toBe(token);
    expect(resetTokenFromLocation({ pathname: "/reset/", search: `?token=${token}` })).toBe(token);
    expect(resetTokenFromLocation({ pathname: "/", search: `?token=${token}` })).toBeNull();
    expect(resetTokenFromLocation({ pathname: "/reset", search: "?token=short" })).toBeNull();
    expect(resetTokenFromLocation({ pathname: "/reset", search: `?token=${"a".repeat(RESET_TOKEN_MAX_LENGTH + 1)}` })).toBeNull();
    expect(resetTokenFromLocation({ pathname: "/reset", search: `?token=${"a b"}` })).toBeNull();
    expect(resetTokenFromLocation(null)).toBeNull();
  });

  test("plausibility bounds are exported and defensive", () => {
    expect(isPlausibleResetToken("a".repeat(RESET_TOKEN_MIN_LENGTH))).toBe(true);
    expect(isPlausibleResetToken("a".repeat(RESET_TOKEN_MIN_LENGTH - 1))).toBe(false);
    expect(isPlausibleResetToken(null)).toBe(false);
    expect(isPlausibleResetToken(123)).toBe(false);
  });

  test("clearResetLinkPath is a safe no-op outside a browser route", () => {
    expect(() => clearResetLinkPath()).not.toThrow();
  });

  test("clearResetLinkPath replaces /reset paths and leaves other paths alone", () => {
    const replaceState = vi.fn();
    const previousHistory = Reflect.getOwnPropertyDescriptor(globalThis, "history");
    const previousLocation = Reflect.getOwnPropertyDescriptor(globalThis, "location");
    try {
      Object.defineProperty(globalThis, "history", {
        configurable: true,
        value: { replaceState },
      });
      Object.defineProperty(globalThis, "location", {
        configurable: true,
        value: { pathname: "/reset", search: "?token=" + "a".repeat(32) },
      });
      clearResetLinkPath();
      expect(replaceState).toHaveBeenCalledWith(null, "", "/");

      replaceState.mockClear();
      Object.defineProperty(globalThis, "location", {
        configurable: true,
        value: { pathname: "/reset/", search: "" },
      });
      clearResetLinkPath();
      expect(replaceState).toHaveBeenCalledWith(null, "", "/");

      replaceState.mockClear();
      Object.defineProperty(globalThis, "location", {
        configurable: true,
        value: { pathname: "/office", search: "" },
      });
      clearResetLinkPath();
      expect(replaceState).not.toHaveBeenCalled();
    } finally {
      if (previousHistory) Object.defineProperty(globalThis, "history", previousHistory);
      else Reflect.deleteProperty(globalThis, "history");
      if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation);
      else Reflect.deleteProperty(globalThis, "location");
    }
  });

  test("persists the reset token in tab-scoped storage with expiry and cleans invalid entries", () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    } as unknown as Storage;
    const token = "b".repeat(32);
    storeResetToken(token, storage, 1_000);
    expect(readStoredResetToken(storage, 1_010)).toBe(token);
    expect(JSON.parse(data.get(RESET_TOKEN_STORAGE_KEY) ?? "{}")).toEqual({
      token,
      exp: 1_000 + RESET_TOKEN_TTL_MS,
    });
    // Expired credentials are removed rather than silently restored.
    expect(readStoredResetToken(storage, 1_000 + RESET_TOKEN_TTL_MS)).toBeNull();
    expect(data.has(RESET_TOKEN_STORAGE_KEY)).toBe(false);

    // Plausibility checks apply on write and corrupt storage is discarded.
    storeResetToken("short", storage, 1_000);
    expect(data.has(RESET_TOKEN_STORAGE_KEY)).toBe(false);
    data.set(RESET_TOKEN_STORAGE_KEY, "{broken");
    expect(readStoredResetToken(storage, 1_020)).toBeNull();
    expect(data.has(RESET_TOKEN_STORAGE_KEY)).toBe(false);

    storeResetToken(token, storage, 2_000);
    clearStoredResetToken(storage);
    expect(data.has(RESET_TOKEN_STORAGE_KEY)).toBe(false);

    // Denied storage never throws.
    const denying = {
      getItem: () => {
        throw new DOMException("denied", "SecurityError");
      },
      setItem: () => {
        throw new DOMException("denied", "SecurityError");
      },
      removeItem: () => {
        throw new DOMException("denied", "SecurityError");
      },
    } as unknown as Storage;
    expect(() => storeResetToken(token, denying)).not.toThrow();
    expect(readStoredResetToken(denying)).toBeNull();
    expect(() => clearStoredResetToken(denying)).not.toThrow();
  });
})
