// Declarative server error router for OfficeUiController. Maps wire error
// codes and reasons to structured actions so routing stays unit-testable.

import { CHAT_ERROR_REASONS, CHAT_ERRORS, friendlyChatError } from "../messages";
import { OFFICE_ERRORS, POD_MESSAGES } from "./officeMessages";

export interface WireErrorInput {
  code: string;
  message: string;
  id?: string;
}

export type ErrorRouteAction =
  | { kind: "toast"; message: string }
  | { kind: "toastIfAbsent"; message: string }
  | { kind: "notInScope"; message: string }
  | { kind: "presenterRefusal"; code: "presenter_taken" | "presenter_limit" }
  | { kind: "timedOut"; message: string; reason: string }
  | { kind: "clearKnockAndToast"; message: string }
  | { kind: "podDecorError"; code: string; message: string };

const FRIENDLY_CHAT_CODES = new Set([
  "attachment_unavailable",
  "attachment_invalid",
  "attachment_too_large",
  "attachment_storage_full",
  "reaction_limit",
  "not_on_open_floor",
  "no_one_nearby",
  "world_chat_disabled",
]);

const CHAT_BAD_FRAME_REASONS = new Set([
  "reaction",
  "chat-edit",
  "chat-delete",
  "chat-search",
  "search query",
  "empty chat edit",
]);

const SIMPLE_TOAST_BY_CODE: Readonly<Record<string, string>> = {
  no_presenter: OFFICE_ERRORS.noPresenter,
  share_request_full: OFFICE_ERRORS.shareRequestFull,
  muted: OFFICE_ERRORS.serverMuted,
  room_timeout: POD_MESSAGES.roomTimeout,
  invalid_seat: OFFICE_ERRORS.invalidSeat,
  pod_locked: POD_MESSAGES.locked,
  pod_not_owned: POD_MESSAGES.notOwned,
  pod_evicted: POD_MESSAGES.evicted,
  pod_guest_limit: POD_MESSAGES.guestLimit,
  forbidden: OFFICE_ERRORS.adminActionRefused,
};

const CLEAR_KNOCK_TOAST_BY_CODE: Readonly<Record<string, string>> = {
  pod_unlocked: POD_MESSAGES.unlocked,
  not_near_pod: POD_MESSAGES.notNearPod,
  owner_offline: POD_MESSAGES.ownerOffline,
  already_allowed: POD_MESSAGES.alreadyAllowed,
};

const POD_DECOR_CODES = new Set(["pod_decor_invalid", "pod_decor_conflict", "pod_decor_occupied"]);

export function routeServerError(err: WireErrorInput): ErrorRouteAction {
  if (err.code === "undeliverable") {
    if (err.message === CHAT_ERROR_REASONS.cannotWhisperYourself) {
      return { kind: "toast", message: OFFICE_ERRORS.cannotWhisperYourself };
    }
    if (err.message === CHAT_ERROR_REASONS.addresseeNotConnected) {
      return { kind: "toast", message: OFFICE_ERRORS.noColleagueWithHandle };
    }
    return { kind: "toast", message: OFFICE_ERRORS.whisperUndeliverable };
  }
  if (err.code === "unknown_target") {
    if (err.message === "not banned") {
      return { kind: "toast", message: OFFICE_ERRORS.accountNotBanned };
    }
    if (err.message === CHAT_ERROR_REASONS.messageNotFound) {
      return { kind: "toast", message: CHAT_ERRORS.noteNotFound };
    }
    return { kind: "toast", message: OFFICE_ERRORS.personSteppedOutRetry };
  }
  if (err.code === "forbidden" && err.message.includes(CHAT_ERROR_REASONS.authorToken)) {
    return { kind: "toast", message: CHAT_ERRORS.authorOnly };
  }
  if (FRIENDLY_CHAT_CODES.has(err.code)) {
    return { kind: "toast", message: friendlyChatError(err.code, err.message) };
  }
  if (err.code === "rate_limited") {
    if (err.message === "edit" || err.message === "reaction" || err.message === "search") {
      return { kind: "toast", message: CHAT_ERRORS.rateLimited };
    }
    if (err.message === "pod-decor") {
      return { kind: "podDecorError", code: err.code, message: CHAT_ERRORS.rateLimited };
    }
    if (err.message === "knock") {
      return { kind: "clearKnockAndToast", message: POD_MESSAGES.knockRateLimited };
    }
    if (err.message === "pod" || err.message === "claim") {
      return { kind: "toast", message: CHAT_ERRORS.rateLimited };
    }
  }
  if (err.code === "bad_frame" && CHAT_BAD_FRAME_REASONS.has(err.message)) {
    return { kind: "toast", message: friendlyChatError(err.code, err.message) };
  }
  if (err.code === "invalid_move") {
    return { kind: "toastIfAbsent", message: err.message || OFFICE_ERRORS.moveRejected };
  }
  if (err.code === "not_in_scope") {
    return { kind: "notInScope", message: err.message };
  }
  if (err.code === "presenter_taken" || err.code === "presenter_limit") {
    return { kind: "presenterRefusal", code: err.code };
  }
  if (err.code === "timed_out") {
    return {
      kind: "timedOut",
      reason: OFFICE_ERRORS.chatTimedOutLocked,
      message: OFFICE_ERRORS.timedOutWait,
    };
  }
  const clearKnockMessage = CLEAR_KNOCK_TOAST_BY_CODE[err.code];
  if (clearKnockMessage) {
    return { kind: "clearKnockAndToast", message: clearKnockMessage };
  }
  if (POD_DECOR_CODES.has(err.code)) {
    return { kind: "podDecorError", code: err.code, message: err.message };
  }
  const simple = SIMPLE_TOAST_BY_CODE[err.code];
  if (simple) {
    return { kind: "toast", message: simple };
  }
  return { kind: "toast", message: err.message };
}
