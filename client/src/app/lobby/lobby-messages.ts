// Centralized user-facing validation, error, and status copy for the lobby
// and password-reset screens. Pure and framework-free; zero Angular imports.

export const LOBBY_VALIDATION = {
  enterUsernamePeriod: "Enter your username.",
  enterUsername: "Enter your username",
  usernameMaxPeriod: "Username must be 15 characters or fewer.",
  usernameMax: "Username must be 15 characters or fewer",
  enterPasswordPeriod: "Enter your password.",
  enterPassword: "Enter your password",
  passwordMaxPeriod: "Password must be 128 characters or fewer.",
  passwordMax: "Password must be 128 characters or fewer",
  passwordMin: "Password must be at least 8 characters.",
  checkLogin: "Check your username and password — then try again.",
  enterInvitePeriod: "Enter your invitation code.",
  enterInvite: "Enter your invitation code",
  chooseUsernamePeriod: "Choose a username.",
  chooseUsername: "Choose a username",
  choosePasswordPeriod: "Choose a password.",
  choosePassword: "Choose a password",
  chooseDisplayNamePeriod: "Choose a display name.",
  chooseDisplayName: "Choose a display name",
  displayNameMaxPeriod: "Display name must be 15 characters or fewer.",
  displayNameMax: "Display name must be 15 characters or fewer",
  checkSignup: "Check these details — then try again.",
  chooseNewPasswordPeriod: "Choose a new password.",
  chooseNewPassword: "Choose a new password",
  reenterNewPasswordPeriod: "Re-enter the new password.",
  reenterNewPassword: "Re-enter the new password",
  passwordsMismatch: "Those passwords don't match — try again.",
  checkReset: "Check the new password — then try again.",
  checkForgot: "Check your username — then try again.",
} as const;

export const LOBBY_ERRORS = {
  resetTokenInvalid: "This reset link is invalid or has expired — ask a keeper for a new one.",
  badPasswordRange: "Password must be 8–128 characters.",
  tooManyAttempts: "Too many attempts — wait a moment and try again.",
  resetFailed: "Couldn't reset the password — try again.",
  forgotDisabled: "Self-service reset isn't enabled — ask a keeper for a reset link.",
  forgotFailed: "Couldn't request a password reset — try again.",
  badCredentials: "That username and password don't match — try again.",
  banned: "This account is banned here — ask the keeper.",
  tooManySignIns: "Too many sign-in attempts — wait a moment and try again.",
  loginFailed: "Sign-in failed — try again.",
  inviteInvalid: "That invitation code doesn't open this office — check it and try again.",
  usernameTaken: "That username is taken — try another.",
  signupFailed: "Couldn't create the account — try again.",
} as const;

export const LOBBY_STATUS = {
  passwordUpdated: "Password updated — sign in with your new password.",
  forgotSent: "If that account exists, a reset link is on its way.",
} as const;
