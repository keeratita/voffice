//  LiveKit Server SFU backend. Lazily imported only when a
// server-minted SfuGrant arrives, so livekit-client never enters the initial
// bundle. Policies enforced here are defense-in-depth around the Rust Space
// authority: microphone + screen share/audio only, never camera; token room/
// identity are bound by the server; grant validation happens in Hybrid.

import {
  ConnectionState,
  Room,
  RoomEvent,
  Track,
  VideoPreset,
  type LocalTrackPublication,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  type RoomOptions,
  type TrackPublishOptions,
} from "livekit-client";
import type { ShareQualityId } from "../sharePrefs";
import { sharePreset } from "../sharePrefs";
import {
  SFU_PUBLISH_SOURCES,
  screenShareSimulcast,
  sessionIdFromSfuIdentity,
  sfuPublishDefaults,
} from "../sfu";
import type { SfuGrantPayload } from "../wire";
import type { AudioSinks } from "./audioSinks";
import { AudioLevelBank } from "./levelMeter";
import { LIVEKIT_LABELS } from "./livekitMessages";
import type { SfuBackend, SfuBackendOptions, SfuLocalMedia } from "./sfuBackend";

type BackendState = "disconnected" | "connecting" | "connected" | "reconnecting" | "error";

interface RemoteAudioPart {
  track: MediaStreamTrack;
  source: MediaStream;
  cleanup?: () => void;
}

function makeStream(tracks: MediaStreamTrack[]): MediaStream | null {
  const Ctor = (globalThis as { MediaStream?: new (tracks?: MediaStreamTrack[]) => MediaStream })
    .MediaStream;
  if (!Ctor) return null;
  try {
    return new Ctor(tracks);
  } catch {
    return null;
  }
}

function liveAudioTracks(stream: MediaStream | null): MediaStreamTrack[] {
  if (!stream) return [];
  return stream
    .getAudioTracks()
    .filter((t) => (t as { readyState?: string }).readyState !== "ended");
}

class LiveKitSfuBackend implements SfuBackend {
  readonly kind = "livekit";
  state: BackendState = "disconnected";
  roomName: string | null = null;
  private lkRoom: Room | null = null;

  private readonly options: SfuBackendOptions;
  private readonly levels = new AudioLevelBank();
  private readonly remoteAudioParts = new Map<string, Map<MediaStreamTrack, RemoteAudioPart>>();
  private readonly remoteAudioStreams = new Map<string, MediaStream>();
  private readonly remoteNames = new Map<string, string>();
  private readonly remoteVideoPeers = new Map<
    string,
    Map<MediaStreamTrack, (() => void) | undefined>
  >();

  private intentionalDisconnect = false;
  private canPublish = false;
  private allowedSources: Set<string> = new Set();

  private localMicStream: MediaStream | null = null;
  private micEnabled = false;
  private micPublication: LocalTrackPublication | null = null;
  private micQueue: Promise<void> = Promise.resolve();

  private localShareStream: MediaStream | null = null;
  private shareQuality: ShareQualityId = "balanced";
  private shareAudioMuted = false;
  private shareVideoPublication: LocalTrackPublication | null = null;
  private readonly shareAudioPublications = new Map<MediaStreamTrack, LocalTrackPublication>();
  private shareQueue: Promise<void> = Promise.resolve();

  constructor(options: SfuBackendOptions) {
    this.options = options;
  }

  get room(): string | null {
    return this.roomName;
  }

  private setState(state: BackendState): void {
    if (this.state === state) return;
    this.state = state;
    this.options.onState?.(state);
  }

  private sourceAllowed(source: Track.Source): boolean {
    return this.canPublish && this.allowedSources.has(source);
  }

  async connect(grant: SfuGrantPayload, local: SfuLocalMedia): Promise<void> {
    if (this.lkRoom) await this.disconnect();
    this.connectSetup(grant, local);
    const defaults = sfuPublishDefaults(local.quality);
    const presetLayers = defaults.screenShareSimulcastLayers.map(
      (layer) => new VideoPreset(layer.width, layer.height, layer.maxBitrate, layer.frameRate)
    );
    const roomOptions: RoomOptions = {
      adaptiveStream: true,
      dynacast: true,
      stopLocalTrackOnUnpublish: false,
      publishDefaults: {
        simulcast: true,
        videoCodec: "vp8",
        videoEncoding: defaults.videoEncoding,
        screenShareEncoding: defaults.screenShareEncoding,
        videoSimulcastLayers: presetLayers,
        screenShareSimulcastLayers: presetLayers,
      },
    };
    const room = new Room(roomOptions);
    this.lkRoom = room;
    this.setupRoomEvents(room);
    this.setState("connecting");
    try {
      await room.connect(grant.url, grant.accessToken, { autoSubscribe: true });
      if (this.lkRoom !== room) {
        await room.disconnect().catch(() => {});
        return;
      }
      this.setState("connected");
      void room.startAudio().catch(() => {
        // Browser autoplay may need a user gesture; AudioSinks retries too.
      });
      this.localMicStream = local.micStream;
      this.micEnabled = local.micEnabled && !!local.micStream;
      this.localShareStream = local.shareStream;
      this.shareAudioMuted = local.shareAudioMuted;
      this.shareQuality = local.quality;
      if (this.canPublish) {
        await Promise.all([this.enqueueMicSync(), this.enqueueShareSync()]);
      }
    } catch (err) {
      this.setState("error");
      if (this.lkRoom === room) this.lkRoom = null;
      this.roomName = null;
      try {
        await room.disconnect();
      } catch {
        // already disconnected
      }
      throw err;
    }
  }

  private connectSetup(grant: SfuGrantPayload, local: SfuLocalMedia): void {
    this.intentionalDisconnect = false;
    this.roomName = grant.room;
    this.canPublish = !!grant.canPublish;
    this.allowedSources = new Set(
      (grant.canPublishSources ?? []).filter((s) =>
        (SFU_PUBLISH_SOURCES as readonly string[]).includes(s)
      )
    );
    this.localMicStream = local.micStream;
    this.micEnabled = local.micEnabled;
    this.localShareStream = local.shareStream;
    this.shareAudioMuted = local.shareAudioMuted;
    this.shareQuality = local.quality;
  }

  private setupRoomEvents(room: Room): void {
    room.on(RoomEvent.ConnectionStateChanged, (state) => {
      if (this.lkRoom !== room) return;
      if (state === ConnectionState.Reconnecting) this.setState("reconnecting");
      else if (state === ConnectionState.Connected) this.setState("connected");
      else if (state === ConnectionState.Disconnected) this.setState("disconnected");
    });
    room.on(RoomEvent.Reconnecting, () => {
      if (this.lkRoom === room) this.setState("reconnecting");
    });
    room.on(RoomEvent.Reconnected, () => {
      if (this.lkRoom === room) this.setState("connected");
    });
    room.on(RoomEvent.Disconnected, (reason) => {
      if (this.lkRoom !== room) return;
      this.lkRoom = null;
      this.roomName = null;
      this.setState("disconnected");
      this.clearRemoteMedia();
      const wasIntentional = this.intentionalDisconnect;
      this.intentionalDisconnect = false;
      if (!wasIntentional) {
        this.options.onDisconnected?.(`disconnected:${reason ?? "unknown"}`);
      }
    });
    room.on(RoomEvent.ParticipantDisconnected, (participant) => {
      this.removeRemotePeer(sessionIdFromSfuIdentity(participant.identity));
    });
    room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
      this.onTrackSubscribed(track, publication, participant);
    });
    room.on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
      this.onTrackUnsubscribed(track, publication, participant);
    });
    room.on(RoomEvent.TrackUnpublished, (_publication, participant) => {
      const peerId = sessionIdFromSfuIdentity(participant.identity);
      // If no screen track remains subscribed for this peer, hide the stage.
      const hasVideo = this.remoteVideoPeers.get(peerId)?.size ?? 0;
      if (hasVideo === 0) this.options.presenter.removeRemote(peerId);
    });
  }

  private remoteName(participant: RemoteParticipant, peerId: string): string {
    const name =
      participant.name && participant.name.trim()
        ? participant.name
        : this.options.resolveName?.(peerId) || LIVEKIT_LABELS.someone;
    this.remoteNames.set(peerId, name);
    return name;
  }

  private onTrackSubscribed(
    track: RemoteTrack,
    publication: RemoteTrackPublication,
    participant: RemoteParticipant
  ): void {
    const source = publication.source ?? track.source;
    // Webcam / camera video is permanently excluded: never render.
    if (source === Track.Source.Camera) return;
    const peerId = sessionIdFromSfuIdentity(participant.identity);
    const name = this.remoteName(participant, peerId);
    if (track.kind === Track.Kind.Audio) {
      if (source !== Track.Source.Microphone && source !== Track.Source.ScreenShareAudio) return;
      const mediaTrack = track.mediaStreamTrack;
      this.addRemoteAudio(peerId, mediaTrack, track.mediaStream ?? null);
      return;
    }
    if (track.kind === Track.Kind.Video && source === Track.Source.ScreenShare) {
      const mediaTrack = track.mediaStreamTrack;
      let map = this.remoteVideoPeers.get(peerId);
      if (!map) {
        map = new Map();
        this.remoteVideoPeers.set(peerId, map);
      }
      if (!map.has(mediaTrack)) {
        const onEnded = () => this.removeRemoteVideo(peerId, mediaTrack);
        const t = mediaTrack as unknown as {
          addEventListener?: (type: string, cb: () => void) => void;
          removeEventListener?: (type: string, cb: () => void) => void;
        };
        t.addEventListener?.("ended", onEnded);
        const cleanup =
          typeof t.removeEventListener === "function"
            ? () => t.removeEventListener?.("ended", onEnded)
            : undefined;
        map.set(mediaTrack, cleanup);
      }
      const stream = makeStream([...map.keys()]);
      if (stream) this.options.presenter.showRemote(peerId, name, stream);
    }
  }

  private onTrackUnsubscribed(
    track: RemoteTrack,
    publication: RemoteTrackPublication,
    participant: RemoteParticipant
  ): void {
    const source = publication.source ?? track.source;
    if (source === Track.Source.Camera) return;
    const peerId = sessionIdFromSfuIdentity(participant.identity);
    if (track.kind === Track.Kind.Audio) {
      if (source !== Track.Source.Microphone && source !== Track.Source.ScreenShareAudio) return;
      this.removeRemoteAudio(peerId, track.mediaStreamTrack);
    } else if (track.kind === Track.Kind.Video && source === Track.Source.ScreenShare) {
      this.removeRemoteVideo(peerId, track.mediaStreamTrack);
    }
  }

  private addRemoteAudio(
    peerId: string,
    track: MediaStreamTrack,
    source: MediaStream | null
  ): void {
    if (!track) return;
    let parts = this.remoteAudioParts.get(peerId);
    if (!parts) {
      parts = new Map();
      this.remoteAudioParts.set(peerId, parts);
    }
    if (parts.has(track)) return;
    const stream = source && source.getTracks().includes(track) ? source : makeStream([track]);
    if (!stream) return;
    const onEnded = () => this.removeRemoteAudio(peerId, track);
    const t = track as unknown as {
      addEventListener?: (type: string, cb: () => void) => void;
      removeEventListener?: (type: string, cb: () => void) => void;
    };
    t.addEventListener?.("ended", onEnded);
    const cleanup =
      typeof t.removeEventListener === "function"
        ? () => t.removeEventListener?.("ended", onEnded)
        : undefined;
    parts.set(track, { track, source: stream, cleanup });
    this.refreshRemoteAudio(peerId);
  }

  private removeRemoteAudio(peerId: string, track: MediaStreamTrack): void {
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
    const live = [...parts.values()].filter(
      (p) => (p.track as { readyState?: string }).readyState !== "ended"
    );
    if (!live.length) {
      this.clearRemoteAudio(peerId);
      return;
    }
    // Prefer a single source stream (mic + share audio already combined by
    // MediaStream) preserving stream identity; otherwise merge live tracks.
    let stream: MediaStream | null = null;
    if (live.length === 1) stream = live[0]!.source;
    if (!stream) stream = makeStream(live.map((p) => p.track));
    if (!stream) return;
    this.remoteAudioStreams.set(peerId, stream);
    const sinks: AudioSinks = this.options.audioSinks;
    sinks.attach(peerId, stream);
    const playback = this.options.playbackFor?.(peerId);
    if (playback) {
      sinks.setVolume(peerId, playback.volume);
      sinks.setMuted(peerId, playback.muted);
    }
  }

  private clearRemoteAudio(peerId: string): void {
    const parts = this.remoteAudioParts.get(peerId);
    if (parts) {
      for (const entry of parts.values()) entry.cleanup?.();
    }
    this.remoteAudioParts.delete(peerId);
    this.remoteAudioStreams.delete(peerId);
    this.options.audioSinks.remove(peerId);
    this.levels.forget(`sfu:${peerId}`);
  }

  private removeRemoteVideo(peerId: string, track: MediaStreamTrack): void {
    const map = this.remoteVideoPeers.get(peerId);
    if (!map || !map.has(track)) return;
    map.get(track)?.();
    map.delete(track);
    if (map.size === 0) {
      this.remoteVideoPeers.delete(peerId);
      this.options.presenter.removeRemote(peerId);
    } else {
      const stream = makeStream([...map.keys()]);
      const name = this.remoteNames.get(peerId) ?? LIVEKIT_LABELS.someone;
      if (stream) this.options.presenter.showRemote(peerId, name, stream);
    }
  }

  private removeRemotePeer(peerId: string): void {
    for (const track of [...(this.remoteAudioParts.get(peerId)?.keys() ?? [])]) {
      this.removeRemoteAudio(peerId, track);
    }
    this.clearRemoteAudio(peerId);
    const videos = this.remoteVideoPeers.get(peerId);
    if (videos) {
      for (const cleanup of videos.values()) cleanup?.();
    }
    this.remoteVideoPeers.delete(peerId);
    this.remoteNames.delete(peerId);
    this.options.presenter.removeRemote(peerId);
  }

  private clearRemoteMedia(): void {
    for (const peerId of [
      ...new Set([...this.remoteAudioParts.keys(), ...this.remoteVideoPeers.keys()]),
    ]) {
      this.removeRemotePeer(peerId);
    }
    this.remoteNames.clear();
    this.levels.close();
  }

  private unpublishLocal(): Promise<void> {
    const room = this.lkRoom;
    const lp = room?.localParticipant;
    if (!lp) {
      this.micPublication = null;
      this.shareVideoPublication = null;
      this.shareAudioPublications.clear();
      return Promise.resolve();
    }
    const tasks: Promise<unknown>[] = [];
    for (const pub of [
      this.micPublication,
      this.shareVideoPublication,
      ...this.shareAudioPublications.values(),
    ]) {
      const t = pub?.track?.mediaStreamTrack;
      if (pub && t) tasks.push(lp.unpublishTrack(t, false).catch(() => undefined));
    }
    this.micPublication = null;
    this.shareVideoPublication = null;
    this.shareAudioPublications.clear();
    return Promise.allSettled(tasks).then(() => undefined);
  }

  async disconnect(): Promise<void> {
    this.intentionalDisconnect = true;
    const room = this.lkRoom;
    if (!room) {
      this.setState("disconnected");
      return;
    }
    await this.unpublishLocal().catch(() => undefined);
    this.lkRoom = null;
    this.roomName = null;
    this.clearRemoteMedia();
    try {
      await room.disconnect();
    } catch {
      // room may already be gone (Room Service revocation)
    }
    this.setState("disconnected");
    this.intentionalDisconnect = false;
  }

  private enqueueMicSync(): Promise<void> {
    this.micQueue = this.micQueue
      .catch(() => undefined)
      .then(() => this.syncMic())
      .catch((err) => {
        console.warn("SFU mic publish failed", err);
      });
    return this.micQueue;
  }

  async publishMicrophone(stream: MediaStream | null, enabled: boolean): Promise<void> {
    this.localMicStream = stream;
    this.micEnabled = enabled && !!stream;
    await this.enqueueMicSync();
  }

  private async syncMic(): Promise<void> {
    const room = this.lkRoom;
    if (!room || this.state === "disconnected" || room.state !== ConnectionState.Connected) return;
    const lp = room.localParticipant;
    const tracks = liveAudioTracks(this.localMicStream);
    const track = tracks[0] ?? null;
    if (!track || !this.sourceAllowed(Track.Source.Microphone)) {
      if (this.micPublication?.track?.mediaStreamTrack) {
        const old = this.micPublication.track.mediaStreamTrack;
        await lp.unpublishTrack(old, false).catch(() => undefined);
      }
      this.micPublication = null;
      return;
    }
    if (this.micPublication && this.micPublication.track?.mediaStreamTrack !== track) {
      const old = this.micPublication.track?.mediaStreamTrack;
      if (old) await lp.unpublishTrack(old, false).catch(() => undefined);
      this.micPublication = null;
    }
    if (!this.micPublication) {
      const pub = await lp.publishTrack(track, {
        source: Track.Source.Microphone,
        name: "microphone",
      });
      this.micPublication = pub;
    }
    const pub = this.micPublication;
    if (pub) {
      try {
        if (this.micEnabled) await pub.unmute();
        else await pub.mute();
      } catch {
        // publication may have ended concurrently
      }
    }
  }

  private enqueueShareSync(): Promise<void> {
    this.shareQueue = this.shareQueue
      .catch(() => undefined)
      .then(() => this.syncShare())
      .catch((err) => {
        console.warn("SFU screen publish failed", err);
      });
    return this.shareQueue;
  }

  async publishScreenShare(
    stream: MediaStream | null,
    state: { muted: boolean; quality: ShareQualityId }
  ): Promise<void> {
    this.localShareStream = stream;
    this.shareAudioMuted = state.muted;
    this.shareQuality = state.quality;
    await this.enqueueShareSync();
  }

  private sharePublishOptions(): TrackPublishOptions {
    const map = screenShareSimulcast(this.shareQuality);
    const presetLayers = map.layers.map(
      (layer) => new VideoPreset(layer.width, layer.height, layer.maxBitrate, layer.frameRate)
    );
    const encoding = {
      maxBitrate: map.primary.maxBitrate,
      maxFramerate: map.primary.frameRate,
    };
    return {
      name: "screen",
      source: Track.Source.ScreenShare,
      simulcast: true,
      videoEncoding: encoding,
      screenShareEncoding: encoding,
      videoSimulcastLayers: presetLayers,
      screenShareSimulcastLayers: presetLayers,
    };
  }

  private async syncShare(): Promise<void> {
    const room = this.lkRoom;
    if (!room || this.state === "disconnected" || room.state !== ConnectionState.Connected) return;
    const lp = room.localParticipant;
    if (!this.canPublish || !this.sourceAllowed(Track.Source.ScreenShare)) {
      await this.clearSharePublications(lp);
      return;
    }
    const stream = this.localShareStream;
    if (!stream) {
      await this.clearSharePublications(lp);
      return;
    }
    const videoTrack = stream
      .getVideoTracks()
      .find((t) => (t as { readyState?: string }).readyState !== "ended");
    if (!videoTrack) {
      await this.clearSharePublications(lp);
      return;
    }
    const oldVideo = this.shareVideoPublication?.track?.mediaStreamTrack;
    if (oldVideo && oldVideo !== videoTrack) {
      await lp.unpublishTrack(oldVideo, false).catch(() => undefined);
      this.shareVideoPublication = null;
    }
    if (!this.shareVideoPublication) {
      const pub = await lp.publishTrack(videoTrack, this.sharePublishOptions());
      this.shareVideoPublication = pub;
    }
    // Share audio: each captured audio track rides its own publication while
    // Music/voice mic pauses never stop the screen stream.
    const audioTracks = this.sourceAllowed(Track.Source.ScreenShareAudio)
      ? liveAudioTracks(stream)
      : [];
    const wanted = new Set(audioTracks);
    for (const [track, pub] of [...this.shareAudioPublications]) {
      if (!wanted.has(track)) {
        const old = pub.track?.mediaStreamTrack;
        if (old) await lp.unpublishTrack(old, false).catch(() => undefined);
        this.shareAudioPublications.delete(track);
      }
    }
    for (const track of audioTracks) {
      let pub = this.shareAudioPublications.get(track);
      if (!pub) {
        pub = await lp.publishTrack(track, {
          name: "screen-audio",
          source: Track.Source.ScreenShareAudio,
          dtx: false,
          red: true,
        });
        this.shareAudioPublications.set(track, pub);
      }
      try {
        if (this.shareAudioMuted) await pub.mute();
        else await pub.unmute();
      } catch {
        // publication ended concurrently
      }
    }
  }

  private async clearSharePublications(lp: Room["localParticipant"]): Promise<void> {
    const oldVideo = this.shareVideoPublication?.track?.mediaStreamTrack;
    if (oldVideo) await lp.unpublishTrack(oldVideo, false).catch(() => undefined);
    this.shareVideoPublication = null;
    for (const pub of this.shareAudioPublications.values()) {
      const old = pub.track?.mediaStreamTrack;
      if (old) await lp.unpublishTrack(old, false).catch(() => undefined);
    }
    this.shareAudioPublications.clear();
  }

  setShareQuality(quality: ShareQualityId): void {
    if (this.shareQuality === quality) return;
    this.shareQuality = quality;
    const stream = this.localShareStream;
    const video = stream?.getVideoTracks()[0];
    if (!video) return;
    const preset = sharePreset(quality);
    try {
      const apply = (
        video as unknown as { applyConstraints?: (c: MediaTrackConstraints) => Promise<void> }
      ).applyConstraints;
      void Promise.resolve(
        apply?.call(video, {
          width: { max: preset.width },
          height: { max: preset.height },
          frameRate: { max: preset.frameRate },
        })
      ).catch(() => undefined);
    } catch {
      // constraints best-effort
    }
    const pub = this.shareVideoPublication;
    const sender = (pub?.track as unknown as { sender?: RTCRtpSender } | undefined)?.sender;
    if (
      !sender ||
      typeof sender.getParameters !== "function" ||
      typeof sender.setParameters !== "function"
    ) {
      return;
    }
    try {
      const params = sender.getParameters();
      const encodings =
        params.encodings && params.encodings.length > 0
          ? params.encodings
          : [{} as RTCRtpEncodingParameters];
      const map = screenShareSimulcast(quality);
      const bitrates = [...map.layers.map((l) => l.maxBitrate), map.primary.maxBitrate];
      const next: RTCRtpSendParameters = {
        ...params,
        encodings: encodings.map((enc, index) => ({
          ...enc,
          maxBitrate: bitrates[Math.min(index, bitrates.length - 1)],
        })),
      };
      void sender.setParameters(next).catch(() => undefined);
    } catch {
      // sender may not support live parameter changes
    }
  }

  setShareAudioMuted(muted: boolean): void {
    this.shareAudioMuted = muted;
    const stream = this.localShareStream;
    if (stream) {
      for (const track of liveAudioTracks(stream)) track.enabled = !muted;
    }
    for (const pub of this.shareAudioPublications.values()) {
      try {
        if (muted) void pub.mute().catch(() => undefined);
        else void pub.unmute().catch(() => undefined);
      } catch {
        // ignore
      }
    }
  }

  setPeerPlayback(peerId: string, volume: number, muted: boolean): void {
    this.options.audioSinks.setVolume(peerId, volume);
    this.options.audioSinks.setMuted(peerId, muted);
  }

  forceMute(): void {
    this.localMicStream = null;
    this.micEnabled = false;
    this.localShareStream = null;
    void this.enqueueMicSync();
    void this.enqueueShareSync();
  }

  remotePeerGone(peerId: string): void {
    this.removeRemotePeer(peerId);
  }

  remoteShareStopped(peerId: string): void {
    this.options.presenter.removeRemote(peerId);
  }

  peerLevels(): Map<string, number> {
    const out = new Map<string, number>();
    for (const [peerId, stream] of this.remoteAudioStreams) {
      const track = stream.getAudioTracks()[0];
      if (!track || track.readyState === "ended") continue;
      out.set(peerId, this.levels.level(`sfu:${peerId}`, stream, true));
    }
    return out;
  }

  selectPresenter(peerId: string): void {
    this.options.presenter.select(peerId);
  }
}

export function createLiveKitBackend(options: SfuBackendOptions): SfuBackend {
  return new LiveKitSfuBackend(options);
}
