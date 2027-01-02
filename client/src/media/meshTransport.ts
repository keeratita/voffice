// WebRTC peer mesh transport (<=10 peers). Media never flows through the server.

import type { Connection } from "../connection";
import { AudioSinks, streamForTrack } from "./audioSinks";
import { AudioLevelBank } from "./levelMeter";
import { VideoPresenter } from "./videoPresenter";
import { sharePreset, type ShareQualityId } from "../sharePrefs";
import { STUN_URLS } from "../wire";
import { VOICE_POLICY } from "../contracts/layout-rules.generated";
import { isLiveMediaTrack, LocalMediaCapture, type ShareReplacement } from "./localCapture";
import { fetchWithTimeout } from "../boundedFetch";
import { MEDIA_ERRORS, MEDIA_LABELS } from "../mediaMessages";
import type { MediaEvents, MediaSinksOptions, MediaTransport } from "./types";

const STUN_FALLBACK: RTCIceServer[] = STUN_URLS.map((urls) => ({ urls }));

export class MeshTransport implements MediaTransport {
  static readonly MAX_PEERS = VOICE_POLICY.maxScope;
  private conn: Connection;
  public readonly peers = new Map<string, RTCPeerConnection>();
  /** Per-peer dedicated audio transceiver carrying captured screen audio
   * (separate from the mic m-line; reused across share cycles). */
  private readonly shareAudioTx = new Map<string, RTCRtpTransceiver>();
  private events: MediaEvents;
  private audioSinks: AudioSinks;
  private presenter: VideoPresenter;
  private readonly capture: LocalMediaCapture;
  private readonly ownsCapture: boolean;
  private playbackFor?: (peerId: string) => { volume: number; muted: boolean } | undefined;
  private readonly levels = new AudioLevelBank();
  private readonly remoteAudio = new Map<string, MediaStream>();
  /** One peer can deliver both mic audio and share audio tracks; merge
   * them into a single remote stream fed to the peer's AudioSink. */
  private readonly remoteAudioParts = new Map<
    string,
    Map<MediaStreamTrack, { track: MediaStreamTrack; source: unknown; cleanup?: () => void }>
  >();
  private readonly activeAttempts = new Map<string, object>();
  private sessionGen = 0;
  private iceServers: RTCIceServer[] = STUN_FALLBACK;
  private iceLoaded = false;
  private iceLoading: Promise<void> | null = null;

  constructor(conn: Connection, events: MediaEvents, sinks: MediaSinksOptions = {}) {
    this.conn = conn;
    this.events = events;
    this.audioSinks = sinks.audioSinks ?? new AudioSinks();
    this.presenter = sinks.presenter ?? new VideoPresenter();
    this.playbackFor = sinks.playbackFor;
    this.ownsCapture = !sinks.capture;
    this.capture =
      sinks.capture ??
      new LocalMediaCapture({
        presenter: this.presenter,
        onError: (message, code) => this.events.onError(message, code),
        onShareAudio: (available, muted) => this.events.onShareAudio?.(available, muted),
        onShareVideoEnded: () => void this.setShare(false),
        onShareAudioEnded: (track) => this.detachShareAudioTrack(track),
      });
  }

  setPreferredAudioDevice(deviceId: string | undefined): void {
    this.capture.setPreferredAudioDevice(deviceId);
  }

  /** Apply noise suppression / echo cancellation live when a mic track
   * exists and retain them for the next capture (device switches included). */
  setAudioProcessing(noiseSuppression: boolean, echoCancellation: boolean): void {
    this.capture.setAudioProcessing(noiseSuppression, echoCancellation);
  }

  /** Local input meter: RMS lifted 4× so normal speech visibly moves the bars. */
  micLevel(): number {
    return this.capture.micLevel();
  }

  /** Remote speech levels for the roster/avatar speaking indicators. */
  peerLevels(): Map<string, number> {
    const out = new Map<string, number>();
    for (const [id, stream] of this.remoteAudio) {
      const track = stream.getAudioTracks()[0];
      if (!track || track.readyState === "ended") continue;
      out.set(id, this.levels.level(`peer:${id}`, stream, true));
    }
    return out;
  }

  /** Bind the active microphone stream onto every peer's sendrecv audio transceiver. */
  async publishMic(stream: MediaStream | null): Promise<void> {
    if (!stream) return;
    for (const [id, p] of this.peers) {
      let fallbackAdded = false;
      for (const t of stream.getAudioTracks()) {
        if (!(await this.bindAudioTrack(id, p, t, stream))) fallbackAdded = true;
      }
      if (fallbackAdded) {
        this.ignoreNegotiation.add(id);
        this.requestRenegotiate(id);
      }
    }
  }

  /** Mic is a conversation tool: enabled only inside scope; leaving force-mutes. */
  async setMic(on: boolean): Promise<boolean> {
    return this.capture.setMic(on, (stream) => this.publishMic(stream));
  }

  /** Captured tab/system audio state + local sharer mute control. */
  shareAudioAvailable(): boolean {
    return this.capture.shareAudioAvailable();
  }

  shareAudioMuted(): boolean {
    return this.capture.shareAudioMuted();
  }

  /** Expose local capture/preview streams for SFU publishing. */
  localAudioStream(): MediaStream | null {
    return this.capture.micStream;
  }

  shareMediaStream(): MediaStream | null {
    return this.capture.shareStream;
  }

  shareQuality(): ShareQualityId {
    return this.capture.shareQuality();
  }

  setShareAudioMuted(muted: boolean): boolean {
    return this.capture.setShareAudioMuted(muted);
  }

  /** Detach a single ended screen-share audio track across active peers. */
  detachShareAudioTrack(track: MediaStreamTrack): void {
    for (const [, p] of this.peers) {
      for (const sender of p.getSenders()) {
        if (sender.track !== track) continue;
        const swap = sender.replaceTrack;
        if (typeof swap !== "function") continue;
        try {
          void swap.call(sender, null).catch(() => {});
        } catch {
          // ignore detachment failure; ended track no longer emits audio
        }
      }
    }
  }

  /** Slide a share audio track onto the peer's dedicated audio m-line,
   * creating that transceiver lazily (or falling back to addTrack on mocks). */
  private async attachShareAudio(
    id: string,
    pc: RTCPeerConnection,
    track: MediaStreamTrack,
    stream: MediaStream,
    initial: boolean
  ): Promise<boolean> {
    const result = await this.bindShareAudioSender(id, pc, track, stream, {
      renegotiateOnNewTx: !initial,
      fallThroughOnReplaceFail: true,
    });
    return result.renegotiate;
  }

  private async bindShareAudioSender(
    id: string,
    pc: RTCPeerConnection,
    track: MediaStreamTrack,
    stream: MediaStream,
    options: { renegotiateOnNewTx: boolean; fallThroughOnReplaceFail: boolean }
  ): Promise<{ renegotiate: boolean; failed: boolean }> {
    const tx = this.shareAudioTx.get(id);
    if (tx?.sender) {
      if (tx.sender.track === track) return { renegotiate: false, failed: false };
      if (typeof tx.sender.replaceTrack === "function") {
        try {
          await tx.sender.replaceTrack(track);
          return { renegotiate: false, failed: false };
        } catch {
          if (!options.fallThroughOnReplaceFail) {
            return { renegotiate: false, failed: true };
          }
        }
      }
    } else if (!tx) {
      const addTx = pc.addTransceiver as unknown as
        | ((
            track?: MediaStreamTrack,
            init?: RTCRtpTransceiverInit
          ) => RTCRtpTransceiver | undefined)
        | undefined;
      let created: RTCRtpTransceiver | undefined;
      if (typeof addTx === "function") {
        try {
          created = addTx.call(pc, track, { direction: "sendonly", streams: [stream] });
        } catch {
          created = undefined;
        }
      }
      if (created) {
        this.shareAudioTx.set(id, created);
        return { renegotiate: options.renegotiateOnNewTx, failed: false };
      }
    }
    if (!pc.getSenders().some((s) => s.track === track)) {
      pc.addTrack(track, stream);
      return { renegotiate: options.renegotiateOnNewTx, failed: false };
    }
    return { renegotiate: false, failed: false };
  }

  private async attachShareTracks(
    id: string,
    pc: RTCPeerConnection,
    initial: boolean
  ): Promise<boolean> {
    const share = this.capture.shareStream;
    if (!share) return false;
    let needsRenegotiate = false;
    for (const t of share.getVideoTracks()) {
      if (!isLiveMediaTrack(t)) continue;
      if (!pc.getSenders().some((s) => s.track === t)) {
        pc.addTrack(t, share);
        if (!initial) needsRenegotiate = true;
      }
    }
    const audio = this.capture.liveShareAudioTracks()[0];
    if (audio) {
      const needs = await this.attachShareAudio(id, pc, audio, share, initial);
      if (needs) needsRenegotiate = true;
    }
    return needsRenegotiate;
  }

  private async attachShareTracksToPeers(initial = false): Promise<void> {
    for (const [id, pc] of this.peers) {
      const needs = await this.attachShareTracks(id, pc, initial);
      if (needs) {
        // Swallow the negotiationneeded queued by addTrack/addTransceiver;
        // the explicit renewal below already includes these m-lines.
        this.ignoreNegotiation.add(id);
        this.requestRenegotiate(id);
      }
    }
  }

  /** Publish or clear the captured screen-share tracks across peer connections. */
  async publishShare(stream: MediaStream | null): Promise<void> {
    if (stream) {
      await this.attachShareTracksToPeers(false);
      this.applyShareSenderBitrate(this.capture.shareQuality());
      return;
    }
    const detaches: Promise<void>[] = [];
    for (const tx of this.shareAudioTx.values()) {
      const sender = tx.sender;
      if (!sender || typeof sender.replaceTrack !== "function" || !sender.track) continue;
      try {
        detaches.push(sender.replaceTrack(null).catch(() => {}));
      } catch {
        // sender is already gone with its peer connection
      }
    }
    if (detaches.length > 0) await Promise.all(detaches);
  }

  /** Share the screen: STREAM scoped like audio, STATE rides presence, and
   * optional captured tab/system audio rides its own peer audio transceiver
   * (never a local sink -> no sharer echo). */
  async setShare(on: boolean): Promise<boolean> {
    if (on) {
      return this.capture.startShare((stream) => this.publishShare(stream));
    }
    await this.capture.stopShare(() => this.publishShare(null));
    return true;
  }

  /** Swap screen-share video/audio tracks across active mesh peer connections. */
  async replaceShareOnPeers(swap: ShareReplacement): Promise<boolean> {
    const { oldVideos, oldAudios, newStream, newVideo, newAudio } = swap;
    let failed = false;
    const renegPeers = new Set<string>();
    for (const [id, p] of this.peers) {
      let sentAudio = false;
      for (const sender of p.getSenders()) {
        const tr = sender.track;
        if (!tr) continue;
        if (oldVideos.includes(tr)) {
          if (typeof sender.replaceTrack !== "function") {
            failed = true;
            continue;
          }
          try {
            await sender.replaceTrack(newVideo);
          } catch {
            failed = true;
          }
        } else if (oldAudios.includes(tr)) {
          sentAudio = true;
          if (typeof sender.replaceTrack !== "function") {
            failed = true;
            continue;
          }
          try {
            await sender.replaceTrack(newAudio ?? null);
          } catch {
            failed = true;
          }
        }
      }
      if (newAudio && !sentAudio) {
        const result = await this.bindShareAudioSender(id, p, newAudio, newStream, {
          renegotiateOnNewTx: true,
          fallThroughOnReplaceFail: false,
        });
        if (result.failed) failed = true;
        if (result.renegotiate) renegPeers.add(id);
      }
    }
    if (failed) return false;
    for (const id of renegPeers) {
      this.ignoreNegotiation.add(id);
      this.requestRenegotiate(id);
    }
    return true;
  }

  /** Replace the screen source while keeping the share active. */
  async replaceShare(): Promise<boolean> {
    if (!this.capture.shareStream) return this.setShare(true);
    return this.capture.replaceShare((swap) => this.replaceShareOnPeers(swap));
  }

  forceMute(): void {
    this.capture.disableMicAndCancelPending();
    void this.setShare(false);
  }

  /** Load server-provided STUN + optional short-lived TURN credentials once
   * per media session; failures fall back to public STUN. */
  private async ensureIceConfig(): Promise<void> {
    if (this.iceLoaded) return;
    if (!this.iceLoading) {
      const gen = this.sessionGen;
      this.iceLoading = (async () => {
        try {
          if (typeof fetch === "function") {
            const body = await fetchWithTimeout(
              "/rtc/config",
              { credentials: "include" },
              { timeoutMs: 8_000 },
              async (res) =>
                res.ok ? ((await res.json()) as { iceServers?: RTCIceServer[] }) : null
            );
            if (
              gen === this.sessionGen &&
              body &&
              Array.isArray(body.iceServers) &&
              body.iceServers.length > 0
            ) {
              this.iceServers = body.iceServers;
            }
          }
        } catch {
          // public STUN fallback remains
        } finally {
          if (gen === this.sessionGen) {
            this.iceLoaded = true;
            this.iceLoading = null;
          }
        }
      })();
    }
    return this.iceLoading;
  }

  /** Merge a peer's incoming audio tracks (mic + captured screen audio)
   * into one stream for the peer's AudioSink, keeping per-peer playback prefs. */
  private attachRemoteAudioTrack(peerId: string, track: MediaStreamTrack, source: unknown): void {
    if (!track) return;
    let parts = this.remoteAudioParts.get(peerId);
    if (!parts) {
      parts = new Map();
      this.remoteAudioParts.set(peerId, parts);
    }
    if (parts.has(track)) return;
    const onEnded = () => this.removeRemoteAudioTrack(peerId, track);
    const t = track as unknown as {
      addEventListener?: (type: string, cb: () => void) => void;
      removeEventListener?: (type: string, cb: () => void) => void;
    };
    t.addEventListener?.("ended", onEnded);
    const cleanup =
      typeof t.removeEventListener === "function"
        ? () => t.removeEventListener?.("ended", onEnded)
        : undefined;
    parts.set(track, { track, source, cleanup });
    this.refreshRemoteAudio(peerId);
  }

  private removeRemoteAudioTrack(peerId: string, track: MediaStreamTrack): void {
    const parts = this.remoteAudioParts.get(peerId);
    const entry = parts?.get(track);
    if (!parts || !entry) return;
    entry.cleanup?.();
    parts.delete(track);
    if (parts.size === 0) {
      this.clearRemoteAudio(peerId);
      return;
    }
    this.refreshRemoteAudio(peerId);
  }

  private refreshRemoteAudio(peerId: string): void {
    const parts = this.remoteAudioParts.get(peerId);
    if (!parts) return;
    const live = [...parts.values()].filter((p) => isLiveMediaTrack(p.track));
    if (!live.length) {
      this.clearRemoteAudio(peerId);
      return;
    }
    let stream: unknown = null;
    const MediaStreamCtor = (globalThis as { MediaStream?: new (tracks: unknown[]) => unknown })
      .MediaStream;
    if (live.length === 1 && live[0]!.source) {
      // Preserve the single-source stream identity (and its tracks).
      stream = live[0]!.source;
    } else if (typeof MediaStreamCtor === "function") {
      stream = new MediaStreamCtor(live.map((p) => p.track));
    } else {
      stream = live[0]!.source ?? null;
    }
    if (!stream) return;
    this.remoteAudio.set(peerId, stream as MediaStream);
    this.audioSinks.attach(peerId, stream);
    const playback = this.playbackFor?.(peerId);
    if (playback) {
      this.audioSinks.setVolume(peerId, playback.volume);
      this.audioSinks.setMuted(peerId, playback.muted);
    }
  }

  private clearRemoteAudio(peerId: string): void {
    const parts = this.remoteAudioParts.get(peerId);
    if (parts) {
      for (const entry of parts.values()) entry.cleanup?.();
    }
    this.remoteAudioParts.delete(peerId);
    this.remoteAudio.delete(peerId);
    this.audioSinks.remove(peerId);
    this.levels.forget(`peer:${peerId}`);
  }

  private clearPeerHandlers(pc: RTCPeerConnection | undefined): void {
    if (!pc) return;
    pc.onicecandidate = null;
    pc.ontrack = null;
    pc.oniceconnectionstatechange = null;
    pc.onconnectionstatechange = null;
    pc.onnegotiationneeded = null;
  }

  private ensurePeer(id: string): RTCPeerConnection {
    let pc = this.peers.get(id);
    if (pc) return pc;
    const gen = this.sessionGen;
    pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.peers.set(id, pc);
    pc.onicecandidate = (e) => {
      if (this.sessionGen !== gen || this.peers.get(id) !== pc) return;
      if (e.candidate) {
        this.conn.sendRelay("ice", id, "", JSON.stringify(e.candidate));
      }
    };
    // Remote media sinks: WebRTC's ontrack is the only path that delivers
    // remote audio/video; RTP arrival without it stays silent and invisible.
    pc.ontrack = (event: RTCTrackEvent) => {
      if (this.sessionGen !== gen || this.peers.get(id) !== pc) return;
      if (event.track.kind === "audio") {
        const stream: unknown = streamForTrack({ streams: event.streams, track: event.track });
        if (stream) this.attachRemoteAudioTrack(id, event.track as MediaStreamTrack, stream);
      } else if (event.track.kind === "video") {
        const stream: unknown = streamForTrack({ streams: event.streams, track: event.track });
        if (stream) {
          const name = this.conn.state.participants?.get(id)?.name ?? MEDIA_LABELS.someone;
          this.presenter.showRemote(id, name, stream);
        }
      }
    };
    pc.oniceconnectionstatechange = () => {
      if (this.sessionGen !== gen || this.peers.get(id) !== pc) return;
      if (pc!.iceConnectionState === "failed") {
        this.disposePeer(id, true);
        // ICE can fail transiently under load (9-browser headless) — if the
        // peer is still in scope, re-open the mesh with backoff instead of
        // leaving the pair silent (the smoke's cap checks read the mesh)
        const n = (this.dialRetries.get(id) ?? 0) + 1;
        this.dialRetries.set(id, n);
        if (n <= 4) {
          const timer = setTimeout(
            () => {
              this.dialTimers.delete(id);
              if (this.sessionGen !== gen) return;
              if (this.conn.state.scopeOf.get(this.conn.state.meId ?? "")?.has(id)) {
                void this.dial(id).catch(() => {
                  this.teardown([id]);
                  this.events.onError(MEDIA_ERRORS.voiceConnectionHiccup, "renegotiation_failed");
                });
              } else {
                this.dialRetries.delete(id);
              }
            },
            1000 * Math.pow(2, n - 1)
          );
          this.dialTimers.set(id, timer);
        } else {
          this.dialRetries.delete(id);
        }
      }
    };
    pc.onconnectionstatechange = () => {
      if (this.sessionGen !== gen || this.peers.get(id) !== pc) return;
      // turns queued renegotiations loose only once the mesh stands — a
      // renew offer mid-handshake rolls the DTLS transport back and ICE
      // fails (SSL-role attribution) instead of upgrading
      if (pc!.connectionState === "connected") {
        this.dialRetries.delete(id);
        this.handshakeDone.add(id);
        this.drainRenegotiate(id);
      }
    };
    // Tracks attach AFTER the initial offer — the group forms first, the
    // user unmutes later (the real flow). The audio m-line is sendrecv
    // from the first offer, so unmute needs no renewal at all; only NEW
    // track kinds (screen share → video) genuinely need renegotiation.
    pc.onnegotiationneeded = () => {
      if (this.sessionGen !== gen || this.peers.get(id) !== pc) return;
      if (this.ignoreNegotiation.delete(id)) return;
      this.requestRenegotiate(id);
    };
    return pc;
  }

  private negotiating = new Set<string>();
  private audioAdded = new Set<string>(); // peer ids whose audio transceiver exists
  private audioTx = new Map<string, RTCRtpTransceiver>(); // existing sendrecv audio m-lines
  // addTransceiver/addTrack queues a negotiationneeded task; when we already
  // account for those changes explicitly (or the initial handshake owns the
  // m-line) swallow that single event so it cannot start a competing offer.
  private ignoreNegotiation = new Set<string>();
  private handshakeDone = new Set<string>();
  private pendingRenegotiate = new Set<string>(); // renewal queued until stable

  /** Request a renewal; drainRenegotiate defers it until the initial
   * handshake is stable/connected and the signalling state allows an offer. */
  private requestRenegotiate(id: string): void {
    this.pendingRenegotiate.add(id);
    this.drainRenegotiate(id);
  }

  /** Start one queued renewal if the peer is ready. Safe to call repeatedly
   * from connection/answer handlers: pending is consumed once. */
  private drainRenegotiate(id: string): void {
    if (this.negotiating.has(id)) return;
    const pc = this.peers.get(id);
    if (!pc) return;
    if (pc.connectionState !== "connected" || !this.handshakeDone.has(id)) return;
    if (pc.signalingState !== "stable") return; // drain after answer/stable
    if (!this.pendingRenegotiate.delete(id)) return;
    void this.renegotiate(id);
  }

  private renegRetries = new Map<string, number>(); // failed-renewal retry count
  private dialRetries = new Map<string, number>(); // failed-ICE re-dial backoff count
  private dialTimers = new Map<string, ReturnType<typeof setTimeout>>(); // pending ICE re-dial timers

  /** Re-negotiate an established peer: new offer when the state is stable.
 Used for new track KINDS (screen share → video); mic changes ride the
 initial sendrecv audio m-line via replaceTrack and need no offer. */
  private async renegotiate(id: string): Promise<void> {
    const pc = this.peers.get(id);
    if (!pc) return; // torn down — nothing to renegotiate
    if (pc.signalingState !== "stable") {
      this.pendingRenegotiate.add(id);
      return;
    }
    this.negotiating.add(id);
    try {
      this.ensureAudio(pc, id);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.conn.sendRelay("offer", id, offer.sdp ?? "", "");
      this.renegRetries.delete(id);
      // The renewal may have just added the screen-share video sender.
      this.applyShareSenderBitrate(this.capture.shareQuality());
    } catch (e) {
      // A dropped renewal must be retried, not lost: a NEW track kind
      // (screen share → video) has no m-line until a renewal lands.
      const n = (this.renegRetries.get(id) ?? 0) + 1;
      this.renegRetries.set(id, n);
      console.warn(
        "renegotiate failed",
        id,
        `attempt ${n}`,
        pc.connectionState,
        pc.signalingState,
        e
      );
      if (n <= 2) {
        this.pendingRenegotiate.add(id);
        queueMicrotask(() => this.drainRenegotiate(id));
      }
    } finally {
      this.negotiating.delete(id);
    }
  }

  /** Open media to a peer in scope. */
  async dial(id: string): Promise<void> {
    const gen = this.sessionGen;
    const token = {};
    this.activeAttempts.set(id, token);
    try {
      await this.ensureIceConfig();
      if (this.sessionGen !== gen || this.activeAttempts.get(id) !== token) return;
      if (!this.peers.has(id) && this.peers.size >= MeshTransport.MAX_PEERS) {
        this.events.onError(MEDIA_ERRORS.voiceGroupFull, "scope_full");
        return;
      }
      const pc = this.ensurePeer(id);
      try {
        this.ensureAudio(pc, id);
        // attach BEFORE the initial offer so its m-lines already cover any
        // existing local tracks; no follow-up renewal is needed for those.
        await this.attachLocalTracks(id, true);
        if (this.sessionGen !== gen || this.peers.get(id) !== pc) return;
        const offer = await pc.createOffer();
        if (this.sessionGen !== gen || this.peers.get(id) !== pc) return;
        await pc.setLocalDescription(offer);
        if (this.sessionGen !== gen || this.peers.get(id) !== pc) return;
        this.handshakeDone.add(id);
        this.conn.sendRelay("offer", id, offer.sdp ?? "", "");
      } catch (err) {
        // Never leave a half-dialed PeerConnection occupying a mesh slot.
        if (this.peers.get(id) === pc) this.teardown([id]);
        throw err;
      }
    } finally {
      if (this.activeAttempts.get(id) === token) this.activeAttempts.delete(id);
    }
  }

  /** The audio m-line must exist from the FIRST offer — later additions
 crash Chrome's m-line order check. Sendrecv from the start: a recvonly
 transceiver would NOT qualify for addTrack (it binds a fresh
 transceiver → a duplicated audio m-line), while a sendrecv one lets
 the mic attach to the existing m-line with no renegotiation at all. */
  private ensureAudio(pc: RTCPeerConnection, id: string): void {
    if (this.audioAdded.has(id)) return;
    if (typeof pc.addTransceiver === "function") {
      const tx = pc.addTransceiver("audio", { direction: "sendrecv" });
      if (tx?.sender && typeof tx.sender.replaceTrack === "function") this.audioTx.set(id, tx);
      this.audioAdded.add(id);
      this.ignoreNegotiation.add(id);
    }
  }

  /** Associate the transceiver created by a remote offer with our peer id.
   * Mocks without getTransceivers keep the legacy pre-created path. */
  private adoptRemoteAudio(id: string, pc: RTCPeerConnection): void {
    if (this.audioAdded.has(id)) return;
    const txs = typeof pc.getTransceivers === "function" ? pc.getTransceivers() : [];
    const tx = txs.find((t) => t.receiver?.track?.kind === "audio");
    if (!tx) {
      this.ensureAudio(pc, id);
      return;
    }
    this.audioTx.set(id, tx);
    this.audioAdded.add(id);
    const dir: string = typeof tx.direction === "string" ? tx.direction : "";
    if (dir !== "sendrecv") tx.direction = "sendrecv";
    // Direction flips applied before createAnswer can queue one
    // negotiationneeded task; it is already reflected in the answer.
    this.ignoreNegotiation.add(id);
  }

  /** Attach the mic track to the peer's sendrecv audio transceiver. Returns
   * true when bound via replaceTrack (no renegotiation needed); false when a
   * fallback addTrack was needed (caller must queue a renewal). */
  private async bindAudioTrack(
    id: string,
    pc: RTCPeerConnection,
    track: MediaStreamTrack,
    stream: MediaStream
  ): Promise<boolean> {
    const tx = this.audioTx.get(id);
    if (tx?.sender && typeof tx.sender.replaceTrack === "function") {
      if (tx.sender.track === track) return true;
      try {
        await tx.sender.replaceTrack(track);
        return true;
      } catch {
        // fall through to addTrack fallback
      }
    }
    if (!pc.getSenders().some((s) => s.track === track)) {
      pc.addTrack(track, stream);
      return false;
    }
    return true;
  }

  /** Attach local mic/share tracks. `initial`: called before the initial
   * offer/answer so included tracks need no renewal. Locally added video or
   * fallback audio (FakePC/mocks without transceivers) queues a renewal. */
  private async attachLocalTracks(id: string, initial: boolean): Promise<void> {
    const pc = this.ensurePeer(id);
    let renegotiate = false;
    const localStream = this.capture.micStream;
    if (localStream) {
      for (const t of localStream.getTracks()) {
        if (t.kind === "audio") {
          const bound = await this.bindAudioTrack(id, pc, t, localStream);
          if (!bound && !initial) renegotiate = true;
        } else if (!pc.getSenders().some((s) => s.track === t)) {
          pc.addTrack(t, localStream);
          if (!initial) renegotiate = true;
        }
      }
    }
    if (this.capture.shareStream) {
      if (await this.attachShareTracks(id, pc, initial)) renegotiate = true;
    }
    if (renegotiate) {
      this.ignoreNegotiation.add(id);
      this.requestRenegotiate(id);
    } else if (initial) {
      this.ignoreNegotiation.add(id);
    }
  }

  async onOffer(offer: {
    from?: string;
    target: string;
    sdp: string;
    candidate?: string;
  }): Promise<void> {
    // `from` is pinned by the relay at forward (the C→S frame names only the
    // target) — the receiver keys the peer by the SENDER, so the answer and
    // ICE candidates land on this connection.
    // Defensive fallback: a pre-`from` server leaves the sender unknown, so
    // the peer is keyed by the receiver's own id (the old convention) —
    // best-effort only; the shipped pair always stamps `from`.
    const peerId = offer.from || offer.target;
    const gen = this.sessionGen;
    const token = {};
    this.activeAttempts.set(peerId, token);
    try {
      await this.ensureIceConfig();
      if (this.sessionGen !== gen || this.activeAttempts.get(peerId) !== token) return;
      if (!this.peers.has(peerId) && this.peers.size >= MeshTransport.MAX_PEERS) {
        this.events.onError(MEDIA_ERRORS.voiceGroupFull, "scope_full");
        return;
      }
      const pc = this.ensurePeer(peerId);
      try {
        if (
          pc.signalingState === "have-local-offer" ||
          pc.signalingState === "have-local-pranswer"
        ) {
          // renegotiation glare: both sides offered at once (e.g. two users
          // unmuting in the same group) — roll back and take their offer
          await pc.setLocalDescription({ type: "rollback" });
          if (this.sessionGen !== gen || this.peers.get(peerId) !== pc) return;
        }
        // remote offer FIRST — its m-lines define the negotiation; attaching
        // local tracks before setRemoteDescription would add an extra local
        // transceiver and the answer's m-lines would mismatch the offer
        await pc.setRemoteDescription(new RTCSessionDescription({ type: "offer", sdp: offer.sdp }));
        if (this.sessionGen !== gen || this.peers.get(peerId) !== pc) return;
        // Adopt the audio m-line the REMOTE offer created (rather than
        // pre-creating a local transceiver, which Chrome leaves unmatched at
        // mid=null and drops from the answer → one-way audio). Flip it to
        // sendrecv before createAnswer so later replaceTrack needs no renewal.
        this.adoptRemoteAudio(peerId, pc);
        await this.attachLocalTracks(peerId, false);
        if (this.sessionGen !== gen || this.peers.get(peerId) !== pc) return;
        const answer = await pc.createAnswer();
        if (this.sessionGen !== gen || this.peers.get(peerId) !== pc) return;
        await pc.setLocalDescription(answer);
        if (this.sessionGen !== gen || this.peers.get(peerId) !== pc) return;
        this.handshakeDone.add(peerId);
        this.conn.sendRelay("answer", peerId, answer.sdp ?? "", "");
        this.drainRenegotiate(peerId);
      } catch (err) {
        // A failed answer path must release the peer slot for the next attempt.
        if (this.peers.get(peerId) === pc) this.teardown([peerId]);
        throw err;
      }
    } finally {
      if (this.activeAttempts.get(peerId) === token) this.activeAttempts.delete(peerId);
    }
  }

  /** Resolve the peer an inbound relay frame belongs to. `from` is pinned by
   *  the relay (new servers) — the direct lookup is the real path. When
   *  `from` is absent (pre-`from` servers, best-effort only): the answer
   *  can only belong to our own outstanding offer, and ICE to a peer we
   *  offered or answered — match those states. */
  private resolvePeer(from: string | undefined): RTCPeerConnection | undefined {
    if (from) {
      const direct = this.peers.get(from);
      if (direct) return direct;
      return undefined;
    }
    const pending = [...this.peers.entries()].filter(
      ([, pc]) =>
        pc.signalingState === "have-local-offer" ||
        pc.signalingState === "have-local-pranswer" ||
        pc.signalingState === "have-remote-offer"
    );
    return pending.length === 1 ? pending[0][1] : undefined;
  }

  async onAnswer(answer: { from?: string; target: string; sdp: string }): Promise<void> {
    const pc = this.resolvePeer(answer.from);
    if (!pc) return;
    // an answer applies ONLY to our own pending offer (have-local-offer).
    // For the offerer the answer IS the first remote description — a
    // remoteDescription guard here would drop it (the pre-arbitration
    // double-dial masked this: both sides were offerer AND answerer).
    if (pc.signalingState !== "have-local-offer") return;
    try {
      await pc.setRemoteDescription(new RTCSessionDescription({ type: "answer", sdp: answer.sdp }));
    } catch {
      // stale negotiation — the next negotiationneeded re-syncs
    }
    const peerId = answer.from ?? answer.target;
    this.handshakeDone.add(peerId);
    // The offerer's renewal answer lands the share video m-line; re-apply the
    // preset bitrate now that the sender's parameters are negotiable.
    this.applyShareSenderBitrate(this.capture.shareQuality());
    this.drainRenegotiate(peerId);
  }

  async onIce(ice: { from?: string; target: string; candidate: string }): Promise<void> {
    const pc = this.resolvePeer(ice.from);
    if (!pc) return;
    try {
      await pc.addIceCandidate(JSON.parse(ice.candidate));
    } catch {
      // late candidates after renegotiation are harmless
    }
  }

  private clearDialTimer(id: string): void {
    const timer = this.dialTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.dialTimers.delete(id);
    }
  }

  private disposePeer(id: string, preserveDialRetries: boolean): void {
    this.activeAttempts.delete(id);
    this.clearDialTimer(id);
    if (!preserveDialRetries) this.dialRetries.delete(id);
    const pc = this.peers.get(id);
    this.peers.delete(id);
    this.audioAdded.delete(id);
    this.audioTx.delete(id);
    this.ignoreNegotiation.delete(id);
    this.handshakeDone.delete(id);
    this.pendingRenegotiate.delete(id);
    this.negotiating.delete(id);
    this.renegRetries.delete(id);
    this.shareAudioTx.delete(id);
    this.clearPeerHandlers(pc);
    pc?.close();
    this.presenter.removeRemote(id);
    this.clearRemoteAudio(id);
  }

  /** Cancel any in-flight mesh dial/offer negotiations (used when switching to SFU). */
  cancelPending(): void {
    this.activeAttempts.clear();
    for (const timer of this.dialTimers.values()) clearTimeout(timer);
    this.dialTimers.clear();
    this.dialRetries.clear();
  }

  /** Server-directed teardown (scope split, convo-teardown, leave). */
  teardown(peerIds: string[]): void {
    for (const id of peerIds) {
      this.disposePeer(id, false);
    }
  }

  /** A scope gain: open mesh connections to every newly joined peer.
 Only the lexicographically-SMALLER side dials — if both dialed, every
 pair would get two offers (glare): rollbacks, mid re-assignment, and
 Chrome's m-line order rejection. The larger side answers the arriving
 offer. */
  async onScopeJoined(joined: string[]): Promise<void> {
    const me = this.conn.state.meId ?? "";
    for (const id of joined) {
      if (!this.peers.has(id) && me !== "" && me < id) {
        try {
          await this.dial(id);
        } catch {
          // One failed offer must not abort the rest of the scope: tear down
          // the half-built peer and report a typed UI error so the user can
          // retry (leave/re-enter or reconnect).
          this.teardown([id]);
          this.events.onError(MEDIA_ERRORS.connectVoiceFailed);
        }
      }
    }
  }

  /** A scope left: same as mapped teardown (server also sends teardown). */
  onScopeLeft(left: string[]): void {
    this.teardown(left);
  }

  /** Presence share=false (or participant gone): the peer stopped sharing
   * (or left) — close their viewer panel without tearing down audio/mic. */
  remoteShareStopped(peerId: string): void {
    this.presenter.removeRemote(peerId);
  }

  /** Participant removed from presence: tear down any peer state, timers, remote audio + presenter. */
  remotePeerGone(peerId: string): void {
    this.teardown([peerId]);
  }

  /** Per-peer playback preferences (volume 0..1 / independent mute). */
  setPeerPlayback(peerId: string, volume: number, muted: boolean): void {
    this.audioSinks.setVolume(peerId, volume);
    this.audioSinks.setMuted(peerId, muted);
  }

  /** Choose a screen-share quality preset for subsequent captures and
   * apply its limitations to an active share (track constraints + sender
   * maxBitrate, best-effort where the browser supports them). */
  setShareQuality(quality: ShareQualityId): void {
    this.capture.setShareQuality(quality);
    this.applyShareSenderBitrate(quality);
  }

  /** Apply the active preset's maxBitrate onto mesh screen-share video senders. */
  applyShareSenderBitrate(quality: ShareQualityId): void {
    const shareStream = this.capture.shareStream;
    if (!shareStream) return;
    const preset = sharePreset(quality);
    const tracks = new Set(shareStream.getVideoTracks());
    for (const [, pc] of this.peers) {
      for (const sender of pc.getSenders()) {
        const track = sender.track;
        if (!track || !tracks.has(track)) continue;
        const tunable = sender as unknown as {
          getParameters?: () => RTCRtpSendParameters;
          setParameters?: (params: RTCRtpSendParameters) => Promise<void>;
        };
        if (
          typeof tunable.getParameters !== "function" ||
          typeof tunable.setParameters !== "function"
        ) {
          continue;
        }
        try {
          const params = tunable.getParameters();
          const encodings =
            params.encodings && params.encodings.length > 0
              ? params.encodings
              : [{} as RTCRtpEncodingParameters];
          const next: RTCRtpSendParameters = {
            ...params,
            encodings: encodings.map((encoding) => ({
              ...encoding,
              maxBitrate: preset.maxBitrate,
            })),
          };
          void Promise.resolve(tunable.setParameters(next)).catch(() => {
            // browser/transport may reject encoding parameter changes
          });
        } catch {
          // mock/partial sender without real parameters
        }
      }
    }
  }

  /** Switch the displayed remote presenter stream by peer id. */
  selectPresenter(peerId: string): void {
    this.presenter.select(peerId);
  }

  /** Switch microphone input device via getUserMedia constraints, replacing
   * the transmitted audio track on every bound transceiver. Permission or
   * missing-device failures surface through MediaEvents.onError. */
  async setAudioDevice(deviceId: string | undefined): Promise<boolean> {
    return this.capture.switchAudioDevice(deviceId, (stream) => this.publishMic(stream));
  }

  /** ICE restart for one established peer (RFC 8446 / WebRTC restartIce):
   * renegotiates with a fresh ufrag on the existing connection. */
  async restartIce(peerId: string): Promise<void> {
    const pc = this.peers.get(peerId);
    if (!pc) return;
    if (pc.signalingState !== "stable") {
      this.pendingRenegotiate.add(peerId);
      return;
    }
    this.negotiating.add(peerId);
    try {
      const offer = await pc.createOffer({ iceRestart: true } as RTCOfferOptions);
      await pc.setLocalDescription(offer);
      this.conn.sendRelay("offer", peerId, offer.sdp ?? "", "");
    } catch {
      this.events.onError(MEDIA_ERRORS.voiceConnectionHiccup, "renegotiation_failed");
    } finally {
      this.negotiating.delete(peerId);
    }
  }

  closeAll(): void {
    this.sessionGen++;
    this.activeAttempts.clear();
    for (const timer of this.dialTimers.values()) clearTimeout(timer);
    this.dialTimers.clear();
    for (const pc of this.peers.values()) {
      this.clearPeerHandlers(pc);
      pc.close();
    }
    this.peers.clear();
    this.audioAdded.clear();
    this.audioTx.clear();
    this.ignoreNegotiation.clear();
    this.handshakeDone.clear();
    this.dialRetries.clear();
    this.negotiating.clear();
    this.pendingRenegotiate.clear();
    this.renegRetries.clear();
    this.shareAudioTx.clear();
    if (this.ownsCapture) this.capture.closeAll();
    for (const parts of this.remoteAudioParts.values()) {
      for (const entry of parts.values()) entry.cleanup?.();
    }
    this.remoteAudioParts.clear();
    this.audioSinks.closeAll();
    this.presenter.clear();
    this.audioSinks.reset();
    this.levels.close();
    this.remoteAudio.clear();
    // refresh TURN credentials on the next session
    this.iceServers = STUN_FALLBACK;
    this.iceLoaded = false;
    this.iceLoading = null;
  }
}
