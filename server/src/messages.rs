//! Single authoritative server error catalog: validation copy, all wire/HTTP
//! error codes and every server-emitted error message.
//!
//! Change a code or message here and the WS/HTTP surfaces pick it up via the
//! `ERR_*` / `MSG_*` constants below. Wire code strings remain sourced from
//! the contract enum; all codes
//! are listed once in `ALL_WIRE_ERROR_CODES` so drift is test-covered. The
//! client maps errors by `code` (and only inspects `message` for a handful of
//! stable protocol discriminators), so code/message pairs are additive wire
//! contract and must not change casually.

use voffice_contract::{ErrorPayload, WireErrorCode as Code};

/// Build a WS `ErrorPayload` from catalog constants (or a dynamic detail).
pub fn err(code: impl Into<String>, message: impl Into<String>) -> ErrorPayload {
    let code = code.into();
    ErrorPayload {
        code,
        message: message.into(),
        id: String::new(),
    }
}

/// Bounded timeout detail used by moderation media/chat gates.
pub fn timeout_message(secs: u64) -> String {
    format!("timed out — try again in {secs}s")
}

/// Oversized layout-spec diagnostic detail shared by admin endpoints/compiler.
pub fn layout_spec_too_large_message(max_bytes: usize) -> String {
    format!("layout spec exceeds {max_bytes} bytes")
}

// --- validation messages (shown to the user) ----
pub const MSG_USERNAME_RULES: &str = "username must be 3–15 chars: letters, digits, . _ -";
pub const MSG_PASSWORD_SHORT: &str = "password too short (min 8 chars)";
pub const MSG_PASSWORD_LONG: &str = "password too long (max 128 chars)";
pub const MSG_TOO_MANY_ATTEMPTS: &str = "too many sign-in attempts — wait a moment and try again";
pub const MSG_NAME_REQUIRED: &str = "name required";
pub const MSG_NAME_TOO_LONG: &str = "name too long (max 15 glyphs)";
pub const MSG_NAME_CHARS: &str = "name contains characters that aren't allowed";

// --- wire/HTTP error codes (the `error` field — the client maps these) ----
// Derived from the contract enum: no stringly duplicated list.
pub const ERR_INVITE_INVALID: &str = Code::InviteInvalid.as_str();
pub const ERR_BAD_USERNAME: &str = Code::BadUsername.as_str();
pub const ERR_BAD_PASSWORD: &str = Code::BadPassword.as_str();
pub const ERR_BAD_NAME: &str = Code::BadName.as_str();
pub const ERR_USERNAME_TAKEN: &str = Code::UsernameTaken.as_str();
pub const ERR_SIGNUP_FAILED: &str = Code::SignupFailed.as_str();
pub const ERR_BAD_CREDENTIALS: &str = Code::BadCredentials.as_str();
pub const ERR_BANNED: &str = Code::Banned.as_str();
pub const ERR_AUTH_REQUIRED: &str = Code::AuthRequired.as_str();
pub const ERR_NO_ACCOUNT: &str = Code::NoAccount.as_str();
pub const ERR_TOO_MANY_ATTEMPTS: &str = Code::TooManyAttempts.as_str();
pub const ERR_UNAVAILABLE: &str = Code::Unavailable.as_str();
pub const ERR_SPACE_FULL: &str = Code::SpaceFull.as_str();
pub const ERR_INVALID_MOVE: &str = Code::InvalidMove.as_str();
pub const ERR_RATE_LIMITED: &str = Code::RateLimited.as_str();
pub const ERR_FORBIDDEN: &str = Code::Forbidden.as_str();
pub const ERR_OUTBOX_OVERFLOW: &str = Code::OutboxOverflow.as_str();
pub const ERR_UNKNOWN_VERSION: &str = Code::UnknownVersion.as_str();
pub const ERR_WORLD_CHAT_DISABLED: &str = Code::WorldChatDisabled.as_str();
pub const ERR_ALREADY_ALLOWED: &str = Code::AlreadyAllowed.as_str();
pub const ERR_ALREADY_PRESENTING: &str = Code::AlreadyPresenting.as_str();
pub const ERR_ATTACHMENT_INVALID: &str = Code::AttachmentInvalid.as_str();
pub const ERR_ATTACHMENT_NOT_FOUND: &str = Code::AttachmentNotFound.as_str();
pub const ERR_ATTACHMENT_STORAGE_FULL: &str = Code::AttachmentStorageFull.as_str();
pub const ERR_ATTACHMENT_TOO_LARGE: &str = Code::AttachmentTooLarge.as_str();
pub const ERR_ATTACHMENT_UNAVAILABLE: &str = Code::AttachmentUnavailable.as_str();
pub const ERR_BAD_ALLOWED_REGIONS: &str = Code::BadAllowedRegions.as_str();
pub const ERR_BAD_DURATION: &str = Code::BadDuration.as_str();
pub const ERR_BAD_EXPIRY: &str = Code::BadExpiry.as_str();
pub const ERR_BAD_FRAME: &str = Code::BadFrame.as_str();
pub const ERR_BAD_JSON: &str = Code::BadJson.as_str();
pub const ERR_BAD_KIND: &str = Code::BadKind.as_str();
pub const ERR_BAD_LABEL: &str = Code::BadLabel.as_str();
pub const ERR_BAD_MAX_USES: &str = Code::BadMaxUses.as_str();
pub const ERR_BAD_SPEC: &str = Code::BadSpec.as_str();
pub const ERR_BAD_TARGET: &str = Code::BadTarget.as_str();
pub const ERR_BAD_TARGET_KIND: &str = Code::BadTargetKind.as_str();
pub const ERR_BEYOND_HORIZON: &str = Code::BeyondHorizon.as_str();
pub const ERR_BOOKING_CONFLICT: &str = Code::BookingConflict.as_str();
pub const ERR_BOOKING_IN_PAST: &str = Code::BookingInPast.as_str();
pub const ERR_CLAIM_LIMIT: &str = Code::ClaimLimit.as_str();
pub const ERR_CLAIM_NOT_INSIDE: &str = Code::ClaimNotInside.as_str();
pub const ERR_CLAIM_OWNED: &str = Code::ClaimOwned.as_str();
pub const ERR_FORGOT_PASSWORD_DISABLED: &str = Code::ForgotPasswordDisabled.as_str();
pub const ERR_GROUP_TOO_LARGE: &str = Code::GroupTooLarge.as_str();
pub const ERR_GUEST_PASS_INVALID: &str = Code::GuestPassInvalid.as_str();
pub const ERR_INVALID_SEAT: &str = Code::InvalidSeat.as_str();
pub const ERR_MAP_NOT_FOUND: &str = Code::MapNotFound.as_str();
pub const ERR_MAP_REVISION_NOT_FOUND: &str = Code::MapRevisionNotFound.as_str();
pub const ERR_MUTED: &str = Code::Muted.as_str();
pub const ERR_NO_OFFER: &str = Code::NoOffer.as_str();
pub const ERR_NO_ONE_NEARBY: &str = Code::NoOneNearby.as_str();
pub const ERR_NO_PRESENTER: &str = Code::NoPresenter.as_str();
pub const ERR_NOT_FOUND: &str = Code::NotFound.as_str();
pub const ERR_NOT_IN_REGION: &str = Code::NotInRegion.as_str();
pub const ERR_NOT_IN_SCOPE: &str = Code::NotInScope.as_str();
pub const ERR_NOT_IN_STAGE: &str = Code::NotInStage.as_str();
pub const ERR_NOT_NEAR_POD: &str = Code::NotNearPod.as_str();
pub const ERR_NOT_ON_OPEN_FLOOR: &str = Code::NotOnOpenFloor.as_str();
pub const ERR_OWNER_OFFLINE: &str = Code::OwnerOffline.as_str();
pub const ERR_POD_EVICTED: &str = Code::PodEvicted.as_str();
pub const ERR_POD_GUEST_LIMIT: &str = Code::PodGuestLimit.as_str();
pub const ERR_POD_LOCKED: &str = Code::PodLocked.as_str();
pub const ERR_POD_NOT_OWNED: &str = Code::PodNotOwned.as_str();
pub const ERR_POD_UNLOCKED: &str = Code::PodUnlocked.as_str();
pub const ERR_POD_DECOR_INVALID: &str = Code::PodDecorInvalid.as_str();
pub const ERR_POD_DECOR_CONFLICT: &str = Code::PodDecorConflict.as_str();
pub const ERR_POD_DECOR_OCCUPIED: &str = Code::PodDecorOccupied.as_str();
pub const ERR_POD_DECOR_BLOCKED_PATH: &str = Code::PodDecorBlockedPath.as_str();
pub const ERR_PRESENTER_LIMIT: &str = Code::PresenterLimit.as_str();
pub const ERR_PRESENTER_TAKEN: &str = Code::PresenterTaken.as_str();
pub const ERR_REACTION_LIMIT: &str = Code::ReactionLimit.as_str();
pub const ERR_RESET_TOKEN_INVALID: &str = Code::ResetTokenInvalid.as_str();
pub const ERR_REVISION_OVERFLOW: &str = Code::RevisionOverflow.as_str();
pub const ERR_ROOM_TIMEOUT: &str = Code::RoomTimeout.as_str();
pub const ERR_SHARE_REQUEST_FULL: &str = Code::ShareRequestFull.as_str();
pub const ERR_SPEC_TOO_LARGE: &str = Code::SpecTooLarge.as_str();
pub const ERR_STAGE_QUEUE_FULL: &str = Code::StageQueueFull.as_str();
pub const ERR_TIMED_OUT: &str = Code::TimedOut.as_str();
pub const ERR_TOO_LONG: &str = Code::TooLong.as_str();
pub const ERR_UNDELIVERABLE: &str = Code::Undeliverable.as_str();
pub const ERR_UNKNOWN_SESSION: &str = Code::UnknownSession.as_str();
pub const ERR_UNKNOWN_TARGET: &str = Code::UnknownTarget.as_str();
pub const ERR_JOIN_REQUIRED: &str = Code::JoinRequired.as_str();

/// Every catalogued code, checked against `WireErrorCode:ALL` in unit tests.
pub const ALL_WIRE_ERROR_CODES: &[&str] = &[
    ERR_INVITE_INVALID,
    ERR_BAD_USERNAME,
    ERR_BAD_PASSWORD,
    ERR_BAD_NAME,
    ERR_USERNAME_TAKEN,
    ERR_SIGNUP_FAILED,
    ERR_BAD_CREDENTIALS,
    ERR_BANNED,
    ERR_AUTH_REQUIRED,
    ERR_NO_ACCOUNT,
    ERR_TOO_MANY_ATTEMPTS,
    ERR_UNAVAILABLE,
    ERR_SPACE_FULL,
    ERR_INVALID_MOVE,
    ERR_RATE_LIMITED,
    ERR_FORBIDDEN,
    ERR_OUTBOX_OVERFLOW,
    ERR_UNKNOWN_VERSION,
    ERR_WORLD_CHAT_DISABLED,
    ERR_ALREADY_ALLOWED,
    ERR_ALREADY_PRESENTING,
    ERR_ATTACHMENT_INVALID,
    ERR_ATTACHMENT_NOT_FOUND,
    ERR_ATTACHMENT_STORAGE_FULL,
    ERR_ATTACHMENT_TOO_LARGE,
    ERR_ATTACHMENT_UNAVAILABLE,
    ERR_BAD_ALLOWED_REGIONS,
    ERR_BAD_DURATION,
    ERR_BAD_EXPIRY,
    ERR_BAD_FRAME,
    ERR_BAD_JSON,
    ERR_BAD_KIND,
    ERR_BAD_LABEL,
    ERR_BAD_MAX_USES,
    ERR_BAD_SPEC,
    ERR_BAD_TARGET,
    ERR_BAD_TARGET_KIND,
    ERR_BEYOND_HORIZON,
    ERR_BOOKING_CONFLICT,
    ERR_BOOKING_IN_PAST,
    ERR_CLAIM_LIMIT,
    ERR_CLAIM_NOT_INSIDE,
    ERR_CLAIM_OWNED,
    ERR_FORGOT_PASSWORD_DISABLED,
    ERR_GROUP_TOO_LARGE,
    ERR_GUEST_PASS_INVALID,
    ERR_INVALID_SEAT,
    ERR_MAP_NOT_FOUND,
    ERR_MAP_REVISION_NOT_FOUND,
    ERR_MUTED,
    ERR_NO_OFFER,
    ERR_NO_ONE_NEARBY,
    ERR_NO_PRESENTER,
    ERR_NOT_FOUND,
    ERR_NOT_IN_REGION,
    ERR_NOT_IN_SCOPE,
    ERR_NOT_IN_STAGE,
    ERR_NOT_NEAR_POD,
    ERR_NOT_ON_OPEN_FLOOR,
    ERR_OWNER_OFFLINE,
    ERR_POD_EVICTED,
    ERR_POD_GUEST_LIMIT,
    ERR_POD_LOCKED,
    ERR_POD_NOT_OWNED,
    ERR_POD_UNLOCKED,
    ERR_POD_DECOR_INVALID,
    ERR_POD_DECOR_CONFLICT,
    ERR_POD_DECOR_OCCUPIED,
    ERR_POD_DECOR_BLOCKED_PATH,
    ERR_PRESENTER_LIMIT,
    ERR_PRESENTER_TAKEN,
    ERR_REACTION_LIMIT,
    ERR_RESET_TOKEN_INVALID,
    ERR_REVISION_OVERFLOW,
    ERR_ROOM_TIMEOUT,
    ERR_SHARE_REQUEST_FULL,
    ERR_SPEC_TOO_LARGE,
    ERR_STAGE_QUEUE_FULL,
    ERR_TIMED_OUT,
    ERR_TOO_LONG,
    ERR_UNDELIVERABLE,
    ERR_UNKNOWN_SESSION,
    ERR_UNKNOWN_TARGET,
    ERR_JOIN_REQUIRED,
];

// --- server error messages (WS `message` / HTTP JSON `message`) ----
pub const MSG_ALREADY_ALLOWED: &str = "you're already allowed into this pod";
pub const MSG_ALREADY_PRESENTING: &str = "you are already sharing";
pub const MSG_ATTACHMENT_INVALID_EMPTY: &str = "empty image";
pub const MSG_ATTACHMENT_INVALID_MISSING: &str = "image attachment is missing or expired";
pub const MSG_ATTACHMENT_INVALID_UNSUPPORTED: &str =
    "unsupported or corrupt image (PNG, JPEG, WebP only)";
pub const MSG_ATTACHMENT_STORAGE_FULL_PERSISTENT: &str =
    "image storage is full — older attachments may still be attached";
pub const MSG_ATTACHMENT_STORAGE_FULL_TEMPORARY: &str =
    "temporary image storage is full — try again shortly";
pub const MSG_ATTACHMENT_TOO_LARGE_LIMIT: &str = "image exceeds the 1 MB limit";
pub const MSG_BAD_FRAME_ATTACHMENT_ID: &str = "attachment id too long";
pub const MSG_BAD_FRAME_AVATAR: &str = "avatar";
pub const MSG_BAD_FRAME_AVATAR_HUE: &str = "avatar hue (hsl(h,55%,45%), h ≤ 360)";
pub const MSG_BAD_FRAME_AVATAR_STYLE: &str =
    "avatar style (non-empty, ≤32 chars: letters, digits, - or _)";
pub const MSG_BAD_FRAME_CHAT: &str = "chat";
pub const MSG_BAD_FRAME_CHAT_DELETE: &str = "chat-delete";
pub const MSG_BAD_FRAME_CHAT_EDIT: &str = "chat-edit";
pub const MSG_BAD_FRAME_CHAT_ID: &str = "chat id too long";
pub const MSG_BAD_FRAME_CHAT_SEARCH: &str = "chat-search";
pub const MSG_BAD_FRAME_CLAIM: &str = "claim";
pub const MSG_BAD_FRAME_DM_HISTORY: &str = "dm-history";
pub const MSG_BAD_FRAME_DM_THREAD_KEY: &str = "invalid dm thread key";
pub const MSG_BAD_FRAME_EMPTY_CHAT_EDIT: &str = "empty chat edit";
pub const MSG_BAD_FRAME_EMPTY_CHAT_MESSAGE: &str = "empty chat message";
pub const MSG_BAD_FRAME_FRAME_TOO_LARGE: &str = "frame too large";
pub const MSG_BAD_FRAME_GARBAGE_FRAME: &str = "garbage frame";
pub const MSG_BAD_FRAME_GROUP_ID: &str = "group whisper needs a group id";
pub const MSG_BAD_FRAME_GUEST_TARGET: &str = "invalid guest target";
pub const MSG_BAD_FRAME_HISTORY: &str = "history";
pub const MSG_BAD_FRAME_JOIN: &str = "join";
pub const MSG_BAD_FRAME_KNOCK: &str = "knock";
pub const MSG_BAD_FRAME_MEDIA_STATE: &str = "media-state";
pub const MSG_BAD_FRAME_MOD: &str = "mod";
pub const MSG_BAD_FRAME_MOD_ACTION: &str = "mod-action";
pub const MSG_BAD_FRAME_MOD_TARGET: &str = "invalid moderation target";
pub const MSG_BAD_FRAME_MOVE: &str = "move";
pub const MSG_BAD_FRAME_NEARBY_CHAT_RETAINED: &str = "nearby chat is not retained";
pub const MSG_BAD_FRAME_NEARBY_HISTORY_RETAINED: &str = "nearby history is not retained";
pub const MSG_BAD_FRAME_NOT_A_POD: &str = "not a pod";
pub const MSG_BAD_FRAME_POD_GUEST: &str = "pod-guest";
pub const MSG_BAD_FRAME_POD_LOCK: &str = "pod-lock";
pub const MSG_BAD_FRAME_POD_DECOR_SET: &str = "pod-decor-set";
pub const MSG_BAD_FRAME_POD_DECOR_RESET: &str = "pod-decor-reset";
pub const MSG_BAD_FRAME_POKE: &str = "poke";
pub const MSG_BAD_FRAME_REACTION: &str = "reaction";
pub const MSG_BAD_FRAME_REGION_CHAT_RETAINED: &str = "region chat is not retained";
pub const MSG_BAD_FRAME_REGION_HISTORY_RETAINED: &str = "region history is not retained";
pub const MSG_BAD_FRAME_RELAY: &str = "relay";
pub const MSG_BAD_FRAME_REPLY_TO_ID: &str = "reply_to id too long";
pub const MSG_BAD_FRAME_ROLE: &str = "role";
pub const MSG_BAD_FRAME_ROLE_TARGET: &str = "invalid role target";
pub const MSG_BAD_FRAME_SEARCH_QUERY: &str = "search query";
pub const MSG_BAD_FRAME_SERVER_ONLY: &str = "server-only frame kind";
pub const MSG_BAD_FRAME_SHARE_REQUEST: &str = "share-request";
pub const MSG_BAD_FRAME_SHARE_TARGET: &str = "share target";
pub const MSG_BAD_FRAME_STAGE: &str = "stage";
pub const MSG_BAD_FRAME_STATUS: &str = "status";
pub const MSG_BAD_FRAME_STATUS_TEXT: &str = "status text (≤64 glyphs, no control characters)";
pub const MSG_BAD_FRAME_TIMEOUT_DURATION: &str = "invalid timeout duration";
pub const MSG_BAD_FRAME_TYPING: &str = "typing";
pub const MSG_BAD_FRAME_TYPING_SCOPE: &str = "typing scope";
pub const MSG_BAD_FRAME_TYPING_THREAD: &str = "invalid typing thread";
pub const MSG_BAD_FRAME_WHISPER: &str = "whisper";
pub const MSG_BAD_FRAME_WHISPER_ID: &str = "whisper id too long";
pub const MSG_BANNED: &str = "banned";
pub const MSG_BOOKING_CONFLICT: &str =
    "That desk or your calendar already has a booking in this slot.";
pub const MSG_CLAIM_LIMIT: &str = "you already own a pod";
pub const MSG_CLAIM_NOT_INSIDE_NOT_POD: &str = "not a pod";
pub const MSG_CLAIM_NOT_INSIDE_OUTSIDE: &str = "you are not inside the pod";
pub const MSG_CLAIM_OWNED_ALREADY: &str = "pod already claimed";
pub const MSG_CLAIM_OWNED_NOT_CLAIMED: &str = "pod is not claimed";
pub const MSG_CLAIM_OWNED_NOT_OWNER: &str = "you do not own this pod";
pub const MSG_FORBIDDEN_GUEST_ATTACHMENT: &str = "Guests can't use Messages attachments";
pub const MSG_FORBIDDEN_GUEST_BOOKING: &str = "Guests cannot use desk bookings";
pub const MSG_FORBIDDEN_GUEST_CLAIM: &str = "guests cannot claim pods";
pub const MSG_FORBIDDEN_GUEST_DM: &str = "Guests can't use Messages or DMs";
pub const MSG_FORBIDDEN_KEEPER_ONLY: &str = "only the keeper can manage moderators";
pub const MSG_FORBIDDEN_KEEPER_POWER: &str = "keepers already hold full moderation power";
pub const MSG_FORBIDDEN_KEEPER_ROLE: &str = "the keeper cannot change their own role";
pub const MSG_FORBIDDEN_MOD_RANK: &str = "cannot moderate a keeper or fellow moderator";
pub const MSG_FORBIDDEN_MOD_SELF: &str = "moderators do not moderate themselves";
pub const MSG_FORBIDDEN_NOT_AUTHOR: &str = "only the author can change this note";
pub const MSG_FORBIDDEN_NOT_MEMBER: &str = "not a member of that conversation";
pub const MSG_FORBIDDEN_NOT_MOD: &str = "not a moderator";
pub const MSG_FORBIDDEN_PRESENTER_ONLY: &str = "only a current presenter can answer share requests";
pub const MSG_FORBIDDEN_ROOM_MOD: &str =
    "only the pod owner or a moderator can use room moderation";
pub const MSG_FORBIDDEN_ROOM_MOD_SELF: &str =
    "cannot use room moderation on yourself or the pod owner";
pub const MSG_FORGOT_CONFIRMATION: &str = "If that account exists, a reset link is on its way.";
pub const MSG_FORGOT_PASSWORD_DISABLED: &str =
    "Self-service reset isn't enabled — ask a keeper for a reset link.";
pub const MSG_GROUP_TOO_LARGE: &str = "group whispers support up to 8 recipients";
pub const MSG_GUEST_PASS_INVALID: &str = "This guest link is invalid, expired, or used up.";
pub const MSG_HTTP_NOT_FOUND: &str = "not found";
pub const MSG_HTTP_SERVER_BUSY: &str = "server busy";
pub const MSG_INVALID_MOVE: &str = "move rejected";
pub const MSG_INVALID_SEAT: &str = "seat rejected";
pub const MSG_JOIN_FIRST: &str = "join first";
pub const MSG_JOIN_REFUSED: &str = "join refused";
pub const MSG_JOIN_REQUIRED: &str = "first frame must be join";
pub const MSG_LAYOUT_SPEC_INVALID_SHAPE: &str = "layout spec must be a JSON object";
pub const MSG_LAYOUT_SPEC_TOO_LARGE: &str = "layout spec exceeds 2 MiB";
pub const MSG_MUTED: &str = "you are server-muted — mic and share are locked";
pub const MSG_NEARBY_OPEN_FLOOR: &str = "nearby chat is only available on the open floor";
pub const MSG_NOT_IN_REGION_LEAVE_REGION: &str = "step into the region to change this note";
pub const MSG_NOT_IN_REGION_OPEN_FLOOR: &str = "region chat from the open floor";
pub const MSG_NOT_IN_SCOPE_LEFT: &str = "Left voice scope — mic and share cleared";
pub const MSG_NOT_IN_SCOPE_LISTEN_ONLY: &str = "Listen-only stage — mic and share are off";
pub const MSG_NOT_IN_SCOPE_MEDIA_GATE: &str = "media gate: different scope";
pub const MSG_NOT_IN_SCOPE_OUTSIDE_VOICE: &str = "Step into a voice area to use mic or share";
pub const MSG_NOT_IN_SCOPE_REQUESTER: &str = "requester is not in your voice scope";
pub const MSG_NOT_IN_STAGE_NOT_LISTENER: &str = "only stage listeners can raise their hand";
pub const MSG_NOT_IN_STAGE_NOT_LISTEN_ONLY: &str =
    "the speaker queue is only available on a listen-only stage";
pub const MSG_NOT_IN_STAGE_NOT_SPEAKER: &str = "only a stage speaker can yield the stage";
pub const MSG_NOT_NEAR_POD: &str = "stand closer to the pod to knock";
pub const MSG_NO_OFFER: &str = "no pending offer for this pair";
pub const MSG_NO_ONE_NEARBY: &str = "no one is nearby yet";
pub const MSG_NO_PRESENTER: &str = "no one is presenting right now";
pub const MSG_OWNER_OFFLINE: &str = "the pod owner is away — try again later";
pub const MSG_POD_EVICTED: &str = "you were removed from the locked pod";
pub const MSG_POD_GUEST_LIMIT: &str = "guest list is full";
pub const MSG_POD_LOCKED: &str = "this pod is locked — knock to ask for entry";
pub const MSG_POD_NOT_OWNED_GUESTS: &str = "only the pod owner can manage guests";
pub const MSG_POD_NOT_OWNED_LOCK: &str = "only the pod owner can lock or unlock this pod";
pub const MSG_POD_UNLOCKED: &str = "this pod is not locked";
pub const MSG_POD_DECOR_BLOCKED_PATH: &str =
    "keep a clear walking path from the door to the desk and seats";
pub const MSG_POD_DECOR_CONFLICT: &str = "pod decor changed elsewhere — synced latest layout";
pub const MSG_POD_DECOR_INVALID: &str = "that decoration can't be placed there";
pub const MSG_POD_DECOR_NOT_OWNED: &str = "only the pod owner can decorate this pod";
pub const MSG_POD_DECOR_OCCUPIED: &str = "move people out of that spot first";
pub const MSG_POD_DECOR_TOO_LARGE: &str = "pod decor payload is too large";
pub const MSG_PRESENTER_TAKEN_SCOPE: &str = "another presenter is already sharing this scope";
pub const MSG_PRESENTER_TAKEN_TAKEOVER: &str =
    "another presenter is already sharing — ask to take over";
pub const MSG_RATE_LIMITED_CHAT: &str = "chat";
pub const MSG_RATE_LIMITED_CLAIM: &str = "claim";
pub const MSG_RATE_LIMITED_EDIT: &str = "edit";
pub const MSG_RATE_LIMITED_HISTORY: &str = "history";
pub const MSG_RATE_LIMITED_KNOCK: &str = "knock";
pub const MSG_RATE_LIMITED_MODERATION: &str = "moderation";
pub const MSG_RATE_LIMITED_POD: &str = "pod";
pub const MSG_RATE_LIMITED_POD_DECOR: &str = "pod-decor";
pub const MSG_RATE_LIMITED_POKE: &str = "poke";
pub const MSG_RATE_LIMITED_REACTION: &str = "reaction";
pub const MSG_RATE_LIMITED_RELAY: &str = "relay";
pub const MSG_RATE_LIMITED_ROLE: &str = "role";
pub const MSG_RATE_LIMITED_SEARCH: &str = "search";
pub const MSG_RATE_LIMITED_SHARE: &str = "share";
pub const MSG_RATE_LIMITED_STAGE: &str = "stage";
pub const MSG_RATE_LIMITED_TRANSPORT: &str = "transport";
pub const MSG_REACTION_LIMIT: &str = "that message's reaction limit is full";
pub const MSG_RESET_TOKEN_INVALID: &str =
    "This reset link is invalid or has expired. Ask a keeper for a new one.";
pub const MSG_ROOM_TIMEOUT_BLOCKED: &str =
    "you're temporarily blocked from this pod — try again later";
pub const MSG_ROOM_TIMEOUT_REMOVED: &str = "you were removed from this pod for a timeout";
pub const MSG_SHARE_REQUEST_FULL: &str = "too many pending presenter requests";
pub const MSG_STAGE_QUEUE_FULL: &str = "the speaker queue is full";
pub const MSG_TOO_LONG_CHAT: &str = "chat";
pub const MSG_TOO_LONG_RELAY: &str = "relay payload too large";
pub const MSG_UNAVAILABLE_CHAT: &str = "chat";
pub const MSG_UNAVAILABLE_HISTORY: &str = "history";
pub const MSG_UNAVAILABLE_RESTRICTIONS: &str = "too many active restrictions";
pub const MSG_UNAVAILABLE_REVOKE_ROLE: &str = "could not revoke moderator role";
pub const MSG_UNAVAILABLE_SAVE_ROLE: &str = "could not save moderator role";
pub const MSG_UNAVAILABLE_SEARCH: &str = "search";
pub const MSG_UNDELIVERABLE_ADDRESSEE_OFFLINE: &str = "addressee not connected";
pub const MSG_UNDELIVERABLE_SELF: &str = "cannot whisper yourself";
pub const MSG_UNDELIVERABLE_TARGET_OFFLINE: &str = "target not connected";
pub const MSG_UNKNOWN_TARGET_ACCOUNT: &str = "account not found";
pub const MSG_UNKNOWN_TARGET_MESSAGE: &str = "message not found";
pub const MSG_UNKNOWN_TARGET_NOT_BANNED: &str = "not banned";
pub const MSG_UNKNOWN_TARGET_NOT_MOD: &str = "not a moderator";
pub const MSG_UNKNOWN_TARGET_OFFLINE: &str = "target not connected";
pub const MSG_UNKNOWN_TARGET_REQUESTER: &str = "requester is no longer in your voice scope";
pub const MSG_UNKNOWN_TARGET_SHARE_REQUEST: &str = "no pending share request";
pub const MSG_UNKNOWN_VERSION: &str = "unsupported protocol version";
pub const MSG_WORLD_CHAT_DISABLED: &str = "world chat is disabled — use Here or Messages";

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    #[test]
    fn catalog_covers_every_contract_error_code_exactly_once() {
        let catalog: Vec<&str> = ALL_WIRE_ERROR_CODES.to_vec();
        let catalog_set: BTreeSet<&str> = catalog.iter().copied().collect();
        assert_eq!(catalog.len(), catalog_set.len(), "duplicate ERR_* alias");
        let contract_set: BTreeSet<&str> = Code::ALL.iter().map(|c| c.as_str()).collect();
        assert_eq!(catalog_set, contract_set);
        assert_eq!(catalog.len(), Code::ALL.len());
    }

    #[test]
    fn aliases_match_their_contract_variants() {
        assert_eq!(ERR_INVITE_INVALID, "invite_invalid");
        assert_eq!(ERR_BAD_USERNAME, "bad_username");
        assert_eq!(ERR_BAD_PASSWORD, "bad_password");
        assert_eq!(ERR_BAD_NAME, "bad_name");
        assert_eq!(ERR_USERNAME_TAKEN, "username_taken");
        assert_eq!(ERR_SIGNUP_FAILED, "signup_failed");
        assert_eq!(ERR_BAD_CREDENTIALS, "bad_credentials");
        assert_eq!(ERR_BANNED, "banned");
        assert_eq!(ERR_AUTH_REQUIRED, "auth_required");
        assert_eq!(ERR_NO_ACCOUNT, "no_account");
        assert_eq!(ERR_TOO_MANY_ATTEMPTS, "too_many_attempts");
        assert_eq!(ERR_UNAVAILABLE, "unavailable");
        assert_eq!(ERR_SPACE_FULL, "space_full");
        assert_eq!(ERR_INVALID_MOVE, "invalid_move");
        assert_eq!(ERR_RATE_LIMITED, "rate_limited");
        assert_eq!(ERR_FORBIDDEN, "forbidden");
        assert_eq!(ERR_OUTBOX_OVERFLOW, "outbox_overflow");
        assert_eq!(ERR_UNKNOWN_VERSION, "unknown_version");
        assert_eq!(ERR_WORLD_CHAT_DISABLED, "world_chat_disabled");
        assert_eq!(ERR_ALREADY_ALLOWED, "already_allowed");
        assert_eq!(ERR_ALREADY_PRESENTING, "already_presenting");
        assert_eq!(ERR_ATTACHMENT_INVALID, "attachment_invalid");
        assert_eq!(ERR_ATTACHMENT_NOT_FOUND, "attachment_not_found");
        assert_eq!(ERR_ATTACHMENT_STORAGE_FULL, "attachment_storage_full");
        assert_eq!(ERR_ATTACHMENT_TOO_LARGE, "attachment_too_large");
        assert_eq!(ERR_ATTACHMENT_UNAVAILABLE, "attachment_unavailable");
        assert_eq!(ERR_BAD_ALLOWED_REGIONS, "bad_allowed_regions");
        assert_eq!(ERR_BAD_DURATION, "bad_duration");
        assert_eq!(ERR_BAD_EXPIRY, "bad_expiry");
        assert_eq!(ERR_BAD_FRAME, "bad_frame");
        assert_eq!(ERR_BAD_JSON, "bad_json");
        assert_eq!(ERR_BAD_KIND, "bad_kind");
        assert_eq!(ERR_BAD_LABEL, "bad_label");
        assert_eq!(ERR_BAD_MAX_USES, "bad_max_uses");
        assert_eq!(ERR_BAD_SPEC, "bad_spec");
        assert_eq!(ERR_BAD_TARGET, "bad_target");
        assert_eq!(ERR_BAD_TARGET_KIND, "bad_target_kind");
        assert_eq!(ERR_BEYOND_HORIZON, "beyond_horizon");
        assert_eq!(ERR_BOOKING_CONFLICT, "booking_conflict");
        assert_eq!(ERR_BOOKING_IN_PAST, "booking_in_past");
        assert_eq!(ERR_CLAIM_LIMIT, "claim_limit");
        assert_eq!(ERR_CLAIM_NOT_INSIDE, "claim_not_inside");
        assert_eq!(ERR_CLAIM_OWNED, "claim_owned");
        assert_eq!(ERR_FORGOT_PASSWORD_DISABLED, "forgot_password_disabled");
        assert_eq!(ERR_GROUP_TOO_LARGE, "group_too_large");
        assert_eq!(ERR_GUEST_PASS_INVALID, "guest_pass_invalid");
        assert_eq!(ERR_INVALID_SEAT, "invalid_seat");
        assert_eq!(ERR_MAP_NOT_FOUND, "map_not_found");
        assert_eq!(ERR_MAP_REVISION_NOT_FOUND, "map_revision_not_found");
        assert_eq!(ERR_MUTED, "muted");
        assert_eq!(ERR_NO_OFFER, "no_offer");
        assert_eq!(ERR_NO_ONE_NEARBY, "no_one_nearby");
        assert_eq!(ERR_NO_PRESENTER, "no_presenter");
        assert_eq!(ERR_NOT_FOUND, "not_found");
        assert_eq!(ERR_NOT_IN_REGION, "not_in_region");
        assert_eq!(ERR_NOT_IN_SCOPE, "not_in_scope");
        assert_eq!(ERR_NOT_IN_STAGE, "not_in_stage");
        assert_eq!(ERR_NOT_NEAR_POD, "not_near_pod");
        assert_eq!(ERR_NOT_ON_OPEN_FLOOR, "not_on_open_floor");
        assert_eq!(ERR_OWNER_OFFLINE, "owner_offline");
        assert_eq!(ERR_POD_EVICTED, "pod_evicted");
        assert_eq!(ERR_POD_GUEST_LIMIT, "pod_guest_limit");
        assert_eq!(ERR_POD_LOCKED, "pod_locked");
        assert_eq!(ERR_POD_NOT_OWNED, "pod_not_owned");
        assert_eq!(ERR_POD_UNLOCKED, "pod_unlocked");
        assert_eq!(ERR_POD_DECOR_INVALID, "pod_decor_invalid");
        assert_eq!(ERR_POD_DECOR_CONFLICT, "pod_decor_conflict");
        assert_eq!(ERR_POD_DECOR_OCCUPIED, "pod_decor_occupied");
        assert_eq!(ERR_POD_DECOR_BLOCKED_PATH, "pod_decor_blocked_path");
        assert_eq!(ERR_PRESENTER_LIMIT, "presenter_limit");
        assert_eq!(ERR_PRESENTER_TAKEN, "presenter_taken");
        assert_eq!(ERR_REACTION_LIMIT, "reaction_limit");
        assert_eq!(ERR_RESET_TOKEN_INVALID, "reset_token_invalid");
        assert_eq!(ERR_REVISION_OVERFLOW, "revision_overflow");
        assert_eq!(ERR_ROOM_TIMEOUT, "room_timeout");
        assert_eq!(ERR_SHARE_REQUEST_FULL, "share_request_full");
        assert_eq!(ERR_SPEC_TOO_LARGE, "spec_too_large");
        assert_eq!(ERR_STAGE_QUEUE_FULL, "stage_queue_full");
        assert_eq!(ERR_TIMED_OUT, "timed_out");
        assert_eq!(ERR_TOO_LONG, "too_long");
        assert_eq!(ERR_UNDELIVERABLE, "undeliverable");
        assert_eq!(ERR_UNKNOWN_SESSION, "unknown_session");
        assert_eq!(ERR_UNKNOWN_TARGET, "unknown_target");
        assert_eq!(ERR_JOIN_REQUIRED, "join_required");
    }

    #[test]
    fn timeout_message_keeps_dynamic_seconds() {
        assert!(timeout_message(12).ends_with("12s"));
    }
}
