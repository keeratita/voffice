// Audio — the two-note chime (DESIGN "Sound"). WebAudio oscillator, two
// phrases: a soft rising two-note chime when a conversation begins, a falling
// chirp when poked. Silent failure is tolerated; unlocks
// on the first user gesture (browser autoplay rules).

let audioCtx: AudioContext | null = null;

export function unlockAudio(): void {
  try {
    audioCtx = audioCtx ?? new AudioContext();
    if (audioCtx.state === "suspended") void audioCtx.resume();
  } catch {
    /* never let sound break the office */
  }
}

export function chime(up: boolean): void {
  try {
    audioCtx = audioCtx ?? new AudioContext();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    const freqs = up ? [660, 880] : [440, 330];
    freqs.forEach((f, i) => {
      const o = audioCtx!.createOscillator();
      const g = audioCtx!.createGain();
      o.type = "sine";
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, audioCtx!.currentTime);
      g.gain.exponentialRampToValueAtTime(0.05, audioCtx!.currentTime + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx!.currentTime + 0.45);
      o.connect(g);
      g.connect(audioCtx!.destination);
      o.start(audioCtx!.currentTime + i * 0.12);
      o.stop(audioCtx!.currentTime + 0.6 + i * 0.12);
    });
  } catch {
    /* chime failing silently is acceptable */
  }
}

/** Chat alert tone: brighter double-ping for a mention, gentle single
 * falling note for a whisper. Shares the unlocked AudioContext + silent-fail
 * policy of chime. */
export function chatChime(kind: "mention" | "whisper"): void {
  try {
    audioCtx = audioCtx ?? new AudioContext();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    const freqs = kind === "mention" ? [880, 1175] : [587, 494];
    freqs.forEach((f, i) => {
      const o = audioCtx!.createOscillator();
      const g = audioCtx!.createGain();
      o.type = "sine";
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, audioCtx!.currentTime);
      g.gain.exponentialRampToValueAtTime(0.045, audioCtx!.currentTime + 0.025);
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx!.currentTime + 0.32);
      o.connect(g);
      g.connect(audioCtx!.destination);
      o.start(audioCtx!.currentTime + i * 0.09);
      o.stop(audioCtx!.currentTime + 0.42 + i * 0.09);
    });
  } catch {
    /* sound is best-effort */
  }
}
