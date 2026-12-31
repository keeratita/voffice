import {
  HttpErrorResponse,
  type HttpResourceRef,
  type HttpResourceRequest,
} from "@angular/common/http";
import { effect, type WritableSignal } from "@angular/core";
import { SHELL_ERRORS } from "./shell-messages";

/** Shared copy for transport failures so every Surface reports offline alike. */
export const NETWORK_ERROR_COPY = SHELL_ERRORS.network;

export {
  DEFAULT_REQUEST_TIMEOUT_MS,
  fetchWithTimeout,
  isAbortError,
  readJsonResponse,
  type BoundedFetchOptions,
  type BoundedJsonResponse,
} from "../boundedFetch";

interface HttpErrorLike {
  status: number;
  error?: unknown;
}

function httpErrorLike(error: unknown): HttpErrorLike | null {
  if (error instanceof HttpErrorResponse) {
    return { status: error.status, error: error.error };
  }
  if (error && typeof error === "object" && "status" in error) {
    const candidate = error as { status?: unknown; error?: unknown };
    return {
      status: typeof candidate.status === "number" ? candidate.status : 0,
      error: candidate.error,
    };
  }
  return null;
}

/** True when the error resembles an HttpErrorResponse (directly or in tests). */
export function isHttpErrorLike(error: unknown): boolean {
  return httpErrorLike(error) !== null;
}

/** True for transport/network errors (HTTP status 0). */
export function isNetworkHttpError(error: unknown): boolean {
  const like = httpErrorLike(error);
  return like !== null && like.status === 0;
}

/**
 * Extract the JSON object body carried by an `httpResource` error, accepting
 * both parsed objects and stringified JSON payloads. Unknown shapes return null.
 */
export function httpErrorBody<T>(error: unknown): T | null {
  const like = httpErrorLike(error);
  if (!like) return null;
  const raw = like.error;
  if (raw && typeof raw === "object") return raw as T;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as T) : null;
    } catch {
      return null;
    }
  }
  return null;
}

export interface HttpRequestHandlers<T> {
  onValue(value: T): void;
  onError(error: unknown): void;
}

/**
 * Observe a one-shot `httpResource` produced from a writable request signal.
 * Must be called from an injection context (typically a component constructor).
 * Loading keeps the request alive; settling clears the request before invoking
 * the caller's outcome handler so it cannot re-trigger itself.
 */
export function observeHttpRequest<T>(
  request: WritableSignal<HttpResourceRequest | undefined>,
  resource: HttpResourceRef<T>,
  handlers: HttpRequestHandlers<T>
): void {
  effect(() => {
    if (!request()) return;
    if (resource.isLoading()) return;
    if (resource.hasValue()) {
      const value = resource.value();
      request.set(undefined);
      handlers.onValue(value);
    } else if (resource.error()) {
      const error = resource.error();
      request.set(undefined);
      handlers.onError(error);
    }
  });
}
