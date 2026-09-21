export type AudioRecordingPhase =
  | "idle"
  | "requesting"
  | "countIn"
  | "recording"
  | "finalizing"
  | "error";

export type AudioRecordingCapabilityCode =
  | "supported"
  | "insecure-context"
  | "media-devices-unavailable"
  | "audio-worklet-unavailable"
  | "wav-worker-unavailable"
  | "opfs-unavailable";

export interface AudioRecordingCapability {
  readonly supported: boolean;
  readonly code: AudioRecordingCapabilityCode;
  readonly reason: string | null;
}

export interface AudioRecordingPreferences {
  /** Route the microphone to the master output. Off by default to prevent feedback. */
  readonly monitoring: boolean;
  /** Positive values move the resulting clip earlier in addition to browser latency. */
  readonly manualLatencyMs: number;
  readonly countInBars: 1 | 2;
  /** Temporarily enable the regular metronome while recording. */
  readonly forceMetronome: boolean;
}

export interface StartAudioRecordingOptions {
  readonly trackId: string;
}

export interface AudioRecordingResult {
  readonly sessionId: string;
  readonly trackId: string;
  readonly clipId: string | null;
  readonly sampleId: string | null;
  readonly frameCount: number;
  readonly sampleRate: number;
  readonly startBeat: number;
  readonly sourceOffsetBeats: number;
  readonly lengthBeats: number;
  readonly cancelled: boolean;
  readonly discardedReason: string | null;
}

export interface RecorderBeginCommand {
  readonly type: "begin";
  readonly sessionId: string;
  readonly startFrame: number;
}

export interface RecorderFlushCommand {
  readonly type: "flush";
  readonly sessionId: string;
  readonly requestId: number;
}

export interface RecorderStopCommand {
  readonly type: "stop";
  readonly sessionId: string;
  readonly requestId: number;
}

export interface RecorderCancelCommand {
  readonly type: "cancel";
  readonly sessionId: string;
}

export type RecorderWorkletCommand =
  | RecorderBeginCommand
  | RecorderFlushCommand
  | RecorderStopCommand
  | RecorderCancelCommand;

export interface RecorderChunkMessage {
  readonly type: "chunk";
  readonly sessionId: string;
  readonly channels: Float32Array[];
  readonly frameCount: number;
}

export interface RecorderFlushCompleteMessage {
  readonly type: "flush-complete";
  readonly sessionId: string;
  readonly requestId: number;
  readonly totalFrames: number;
}

export interface RecorderStopCompleteMessage {
  readonly type: "stop-complete";
  readonly sessionId: string;
  readonly requestId: number;
  readonly totalFrames: number;
}

export type RecorderWorkletMessage =
  | RecorderChunkMessage
  | RecorderFlushCompleteMessage
  | RecorderStopCompleteMessage;

export interface CapturedAudio {
  readonly channels: Float32Array[];
  readonly frameCount: number;
  readonly sampleRate: number;
}
