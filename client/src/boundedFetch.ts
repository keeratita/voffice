// Pure bounded-fetch transport shared by the Angular shell and the imperative
// runtime. Keeps framework imports out so both layers can enforce the same
// deadlines and cancellation semantics.

/** Default bounded request budget shared by raw-fetch and httpResource surfaces. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export interface BoundedFetchOptions {
  timeoutMs?: number;
  outerSignal?: AbortSignal;
  /** Injectable fetch for tests / custom transports; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

export interface BoundedJsonResponse<T> {
  ok: boolean;
  status: number;
  body: T;
}

/**
 * Parse a JSON body while the bounded fetch's deadline/listener wiring is
 * still active. Malformed JSON falls back to `{}`; abort/timeout errors are
 * rethrown so callers report the timeout instead of a bogus empty body.
 */
export async function readJsonResponse<T>(res: Response): Promise<BoundedJsonResponse<T>> {
  try {
    return { ok: res.ok, status: res.status, body: (await res.json()) as T };
  } catch (err) {
    if (isAbortError(err)) throw err;
    return { ok: res.ok, status: res.status, body: {} as T };
  }
}

/** True when a thrown value represents an aborted/timeout fetch. */
export function isAbortError(err: unknown): boolean {
  return (
    err instanceof DOMException
      ? err.name === "AbortError"
      : err instanceof Error && err.name === "AbortError"
  );
}

/**
 * Fetch bounded by both a timeout and optional cancellation signals
 * (`opts.outerSignal` plus any standard `init.signal`). The returned promise
 * keeps the deadline/abort wiring alive until `consume` finishes reading the
 * body, so a stalled response stream cannot leak busy/loading state.
 *
 * Without `consume`, callers receive the raw `Response` (headers only) and
 * must not perform an unbounded body read afterwards.
 */
export async function fetchWithTimeout<T = Response>(
  input: RequestInfo | URL,
  init: RequestInit = {},
  opts: BoundedFetchOptions = {},
  consume?: (response: Response) => Promise<T>
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const abortFromSignal = (): void => controller.abort();
  const signals = new Set<AbortSignal>();
  if (opts.outerSignal) signals.add(opts.outerSignal);
  if (init.signal) signals.add(init.signal);
  const linked: AbortSignal[] = [];
  for (const signal of signals) {
    if (signal.aborted) controller.abort();
    else {
      signal.addEventListener("abort", abortFromSignal, { once: true });
      linked.push(signal);
    }
  }
  const timer = controller.signal.aborted
    ? null
    : setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(input, { ...init, signal: controller.signal });
    if (consume) return await consume(response);
    return response as unknown as T;
  } finally {
    if (timer !== null) clearTimeout(timer);
    for (const signal of linked) signal.removeEventListener("abort", abortFromSignal);
  }
}
