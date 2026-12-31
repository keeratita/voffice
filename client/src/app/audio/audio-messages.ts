// Centralized user-facing labels for the audio settings dialog. Pure and
// framework-free; zero Angular imports.

export const AUDIO_MIC_STATE = {
  active: "Microphone live",
  requesting: "Requesting microphone…",
  muted: "Microphone muted",
  listenOnly: "Listen-only — microphone off",
  outside: "Outside voice area",
  error: "Microphone unavailable",
  idle: "Microphone idle",
} as const;
