// Centralized user-facing validation, error, and status copy for the Account
// settings modal. Pure and framework-free; zero Angular imports.

export const ACCOUNT_VALIDATION = {
  displayNameRequired: "A display name is required.",
  displayNameTooLong: "Too long (max 15 glyphs)",
  bothPasswordsRequired: "Both passwords are required.",
  passwordTooLong: "Password too long (max 128 chars)",
  passwordTooShort: "password too short (min 8 chars)",
} as const;

export const ACCOUNT_ERRORS = {
  saveNameFailed: "Couldn't save the name.",
  changePasswordFailed: "Couldn't change the password.",
  wrongCurrentPassword: "The current password is wrong.",
} as const;

export const ACCOUNT_STATUS = {
  passwordChanged: "Password changed",
} as const;
