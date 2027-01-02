// Centralized user-facing validation, error, and status copy for the Account
// settings modal. Pure and framework-free; zero Angular imports.

export const ACCOUNT_VALIDATION = {
  displayNameRequired: "A display name is required.",
  displayNameTooLong: "Too long (max 15 glyphs)",
  emailRequired: "An email address is required.",
  emailInvalid: "Enter a valid email address.",
  emailTooLong: "Email must be 254 characters or fewer.",
  passwordRequired: "Enter your current password.",
  bothPasswordsRequired: "Both passwords are required.",
  passwordTooLong: "Password too long (max 128 chars)",
  passwordTooShort: "password too short (min 8 chars)",
} as const;

export const ACCOUNT_ERRORS = {
  saveNameFailed: "Couldn't save the name.",
  changeEmailFailed: "Couldn't update the email address.",
  emailTaken: "That email address is already registered.",
  emailDeliveryDisabled: "Email delivery isn't configured on this server.",
  changePasswordFailed: "Couldn't change the password.",
  wrongCurrentPassword: "The current password is wrong.",
} as const;

export const ACCOUNT_STATUS = {
  passwordChanged: "Password changed",
  emailVerificationSent: "Check your new email address for a verification link.",
  emailAlreadyVerified: "That email address is already verified on your account.",
} as const;
