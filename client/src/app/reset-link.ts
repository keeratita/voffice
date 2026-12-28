// Password-reset link helpers: links look like `/reset?token=…`.
// Keep the token bounded before sending it to the API or rendering UI.

export const RESET_TOKEN_MIN_LENGTH = 16;
export const RESET_TOKEN_MAX_LENGTH = 256;

export function isPlausibleResetToken(token: unknown): token is string {
  return (
    typeof token === "string" &&
    token.length >= RESET_TOKEN_MIN_LENGTH &&
    token.length <= RESET_TOKEN_MAX_LENGTH &&
    /^[0-9a-z]+$/i.test(token)
  );
}

export function resetTokenFromLocation(
  loc: Pick<Location, "pathname" | "search"> | null = null
): string | null {
  const source =
    loc ??
    (typeof location === "undefined"
      ? null
      : { pathname: location.pathname, search: location.search });
  if (!source) return null;
  if (source.pathname !== "/reset" && source.pathname !== "/reset/") return null;
  try {
    const token = new URLSearchParams(source.search).get("token");
    return isPlausibleResetToken(token) ? token : null;
  } catch {
    return null;
  }
}

export function clearResetLinkPath(): void {
  if (typeof history === "undefined" || typeof location === "undefined") return;
  try {
    if (location.pathname === "/reset" || location.pathname === "/reset/") {
      history.replaceState(null, "", "/");
    }
  } catch {
    // history can be restricted in embedded contexts; the form still clears
  }
}

/** Session-scoped persistence for the stripped reset token so reload/boot
 * fallback keeps the flow recoverable without leaving a bearer token in the
 * address bar or browser history. Mirrors the server's 15-minute link TTL. */
export const RESET_TOKEN_STORAGE_KEY = "voffice.reset-token";
export const RESET_TOKEN_TTL_MS = 15 * 60 * 1000;

interface StoredResetToken {
  token: string;
  exp: number;
}

function defaultSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function storeResetToken(
  token: string,
  storage: Storage | null = defaultSessionStorage(),
  now = Date.now()
): void {
  if (!isPlausibleResetToken(token) || !storage) return;
  try {
    const value: StoredResetToken = { token, exp: now + RESET_TOKEN_TTL_MS };
    storage.setItem(RESET_TOKEN_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // private modes can deny storage; the in-memory flow still works
  }
}

export function readStoredResetToken(
  storage: Storage | null = defaultSessionStorage(),
  now = Date.now()
): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(RESET_TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredResetToken>;
    if (isPlausibleResetToken(parsed.token) && typeof parsed.exp === "number" && parsed.exp > now) {
      return parsed.token;
    }
    storage.removeItem(RESET_TOKEN_STORAGE_KEY);
    return null;
  } catch {
    try {
      storage.removeItem(RESET_TOKEN_STORAGE_KEY);
    } catch {
      // storage unavailable
    }
    return null;
  }
}

export function clearStoredResetToken(storage: Storage | null = defaultSessionStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(RESET_TOKEN_STORAGE_KEY);
  } catch {
    // storage unavailable
  }
}
