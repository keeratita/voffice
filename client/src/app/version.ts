declare const __VOFFICE_VERSION__: string;

/**
 * Application version injected by the client build (`1.0.0-<commit>`).
 * Falls back to a plain dev marker when running unbundled (for example in
 * unit tests that do not pass the build define).
 */
export const APP_VERSION: string =
  typeof __VOFFICE_VERSION__ === "string" ? __VOFFICE_VERSION__ : "1.0.0-dev";
