// Centralized user-facing error and label copy for the non-lazy media layer
// (`media.ts`, `media/hybrid.ts`, `media/localCapture.ts`,
// `media/videoPresenter.ts`). Pure and framework-free; zero imports. The lazy
// LiveKit backend keeps its own copy in `client/src/media/livekitMessages.ts`.

export const MEDIA_ERRORS = {
  micNeedsHttps: "Microphone needs HTTPS — open vOffice over https:// to enable voice",
  shareNeedsHttps: "Screen share needs HTTPS — open vOffice over https:// to present",
  micUnsupported: "Microphone capture isn't available in this browser",
  shareUnsupported:
    "Screen sharing isn't available in this browser — try Safari 27+ on iOS or a desktop browser",
  voiceConnectionHiccup: "Voice connection hiccup — retrying",
  voiceGroupFull: "Voice group is full (max 10 peers)",
  connectVoiceFailed: "Couldn't connect voice to someone — try stepping out and back in",
  listenOnlyMicOff: "Listen-only stage — microphone is off",
  outsideVoiceMic: "Step into a voice area to unmute",
  micUnavailable: "Microphone unavailable — check your browser permissions",
  outsideVoiceShare: "Screen share is unavailable outside a voice scope",
  shareUnavailable: "Screen share unavailable — try a different tab or browser",
  replaceShareFailed: "Couldn't replace the shared screen — try again",
  listMicrophonesFailed: "Couldn't list microphones",
  sfuGrantRejected: "SFU grant rejected — staying on peer mesh",
  sfuUnavailable: "SFU voice is unavailable — staying on peer mesh",
  sfuJoinFailed: "Couldn't join SFU voice — retrying on peer mesh",
} as const;

export const MEDIA_LABELS = {
  someone: "Someone",
  sharingScreen: (name: string): string => `${name} is sharing their screen`,
} as const;
