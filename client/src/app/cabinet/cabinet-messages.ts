// Centralized user-facing validation, error, toast, and label copy for the
// Filing Cabinet moderation and invitation modal. Pure and framework-free;
// zero Angular imports.

export const CABINET_LABELS = {
  timeoutPresets: {
    min5: "5 min",
    min15: "15 min",
    hour1: "1 hour",
  },
  inviteMeta: {
    unlimited: "unlimited",
    used: (uses: number, max: number | string): string => `${uses}/${max} used`,
    neverExpires: "never expires",
    expires: (when: string): string => `expires ${when}`,
    guestPass: "guest pass",
    signupInvite: "signup invite",
    regions: (ids: readonly string[]): string => `regions: ${ids.join(", ")}`,
    wholeOffice: "whole office",
    summary: (
      kind: string,
      status: string,
      uses: string,
      expires: string,
      regions: string
    ): string => `${kind} · ${status} · ${uses} · ${expires}${regions}`,
    utcTimestamp: (dateTime: string): string => `${dateTime} UTC`,
  },
} as const;

export const CABINET_VALIDATION = {
  invalidValue: "Invalid value.",
  labelControlChars: "Label can't contain control characters.",
  labelTooLong: "Label is too long (max 64 characters).",
  expiryRequired: "Expiry is required.",
  expiryDaysRange: "Expiry must be 1–30 days.",
  expiryHoursRange: "Guest-pass expiry must be 1–24 hours.",
  usesRequired: "Uses is required.",
  usesRange: "Uses must be 1–10000.",
} as const;

export const CABINET_ERRORS = {
  badLabel: "That label isn't valid — use up to 64 printable characters.",
  badExpiry: "Expiry is out of range — invites use 1–30 days, guest passes 1–24 hours.",
  badMaxUses: "Uses must be 1–10000.",
  badKind: "Unknown invitation kind.",
  badAllowedRegions: "Pick only valid Regions from the office list.",
  forbidden: "Admin action refused",
  noAccount: "No account with that username.",
  notFound: "That invitation is already gone.",
  loadInvitesFailed: "Couldn't load invitations — try again.",
  loadRegionsFailed: "Couldn't load Regions — retry before minting a guest pass.",
  regionsUnavailable: "Region list is unavailable — retry before minting a guest pass.",
  mintNoCode: "The office didn't return an invitation code — try again.",
  mintFailed: "Couldn't mint the invitation.",
  revokeFailed: "Couldn't revoke the invitation.",
  resetLinkFailed: "Couldn't mint a reset link.",
  resetLinkRetry: "Couldn't mint a reset link — try again.",
  loadUsageFailed: "Couldn't load usage history.",
  copyResetLinkFailed: "Couldn't copy — select the link and copy manually",
  copyInviteFailed: "Couldn't copy — select the code and copy manually",
} as const;

export const CABINET_TOASTS = {
  guestPassMinted: "Guest pass minted — copy the link now, it won't be shown again",
  inviteMinted: "Invitation minted — copy it now, it won't be shown again",
  inviteRevoked: "Invitation revoked",
  resetLinkMinted: "Reset link minted — share it privately with the member",
  resetLinkCopied: "Reset link copied — share it privately",
  guestLinkCopied: "Guest link copied — share it privately",
  inviteCopied: "Invitation copied — share it privately",
} as const;
