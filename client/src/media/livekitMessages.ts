// Centralized user-facing label copy isolated for the lazy LiveKit SFU chunk
// (`client/src/media/livekitSfu.ts`). Zero imports so the lazy chunk never
// pulls shared media copy and the initial bundle never pulls LiveKit helpers.

export const LIVEKIT_LABELS = {
  someone: "Someone",
} as const;
