// Shared types used by every part of the extension.

export type VideoCodecFamily = 'avc' | 'vp9' | 'av1' | 'hevc' | 'other';
export type AudioCodecFamily = 'aac' | 'opus' | 'ac3' | 'eac3' | 'other';

export interface StreamFormat {
  itag: number;
  url: string;
  mime: string; // e.g. video/mp4
  container: 'mp4' | 'webm' | 'other';
  codecs: string; // raw codec string, e.g. avc1.64002A
  kind: 'video' | 'audio' | 'muxed';
  vcodec?: VideoCodecFamily;
  acodec?: AudioCodecFamily;
  width?: number;
  height?: number;
  fps?: number;
  hdr?: boolean;
  bitrate: number;
  size?: number; // bytes (contentLength)
  audioChannels?: number;
  audioSampleRate?: number;
  audioTrackId?: string;
  audioTrackName?: string;
  audioIsDefault?: boolean;
  isDrc?: boolean;
  lastModified?: string;
}

export interface VideoInfo {
  id: string;
  title: string;
  author: string;
  durationSec: number;
  thumbnail: string;
  isLive: boolean;
  isShort: boolean;
  formats: StreamFormat[];
  hlsManifestUrl?: string;
  client: string; // which client produced the formats
  fetchedAt: number;
}

/** Light version of VideoInfo that is safe to send to UI (no URLs). */
export interface VideoSummary {
  id: string;
  title: string;
  author: string;
  durationSec: number;
  thumbnail: string;
  isLive: boolean;
  qualities: QualityOption[];
  hasAv1: boolean;
  hasVp9: boolean;
  maxAvcHeight: number;
  audioTracks: { id: string; name: string; isDefault: boolean }[];
  audioSize?: number; // bytes of the AAC track
}

export interface QualityOption {
  height: number;
  fps: number;
  label: string; // "2160p60"
  sizeMp4?: number; // estimated bytes for edit-ready MP4 (video + audio, before transcode)
  sizeOriginal?: number;
  needsTranscodeForMp4: boolean;
  origCodec: string; // codec used for "original" downloads at this quality (AV1/VP9/H.264)
  mp4Codec: string; // source codec for the MP4 option (H.264, or what gets converted)
}

export type OutputFormat =
  | 'mp4' // H.264 + AAC, edit-ready (transcodes if YouTube has no H.264 at that quality)
  | 'mp4-original' // best codec (AV1/VP9/H.264) + AAC in MP4, never re-encoded
  | 'webm' // VP9/AV1 + Opus, never re-encoded
  | 'm4a' // AAC audio, never re-encoded
  | 'opus' // Opus audio in WebM, never re-encoded
  | 'mp3' // encoded locally
  | 'wav'; // decoded PCM, best for editing

export const AUDIO_FORMATS: OutputFormat[] = ['m4a', 'opus', 'mp3', 'wav'];

export type QualityPref = 'best' | number; // number = max height

export type EncodeCodec = 'avc' | 'hevc' | 'vp9' | 'av1';

export interface CustomSize {
  width: number;
  height: number;
  /** contain = letterbox, cover = crop to fill, fill = stretch */
  fit: 'contain' | 'cover' | 'fill';
}

/** Custom re-encode settings (video formats only). */
export interface EncodeOptions {
  codec: EncodeCodec;
  /** 'source' keeps the size, a number is the short side ("720p"), or an exact box. */
  size: 'source' | number | CustomSize;
  fps: 'source' | number;
  /** Mbps, or 'auto' (from the conversion quality setting) */
  bitrate: 'auto' | number;
}

export interface DownloadOptions {
  format: OutputFormat;
  quality: QualityPref;
  videoOnly?: boolean; // drop the audio track
  audioTrackId?: string; // dubbed audio language, default = original
  trim?: { start: number; end: number } | null; // seconds
  encode?: EncodeOptions | null; // custom re-encode (mp4 / webm)
}

export interface Preset extends DownloadOptions {
  id: string;
  name: string;
}

export type JobState =
  | 'queued'
  | 'extracting'
  | 'downloading'
  | 'processing'
  | 'saving'
  | 'done'
  | 'error'
  | 'canceled';

export interface FriendlyError {
  code: string;
  title: string;
  message: string;
  hint?: string;
  retryable: boolean;
  detail?: string; // technical detail, shown collapsed
}

export interface Job {
  id: string;
  videoId: string;
  title: string;
  thumbnail?: string;
  options: DownloadOptions;
  label: string; // "1080p60 MP4", "WAV"
  state: JobState;
  progress: number; // 0..1 overall
  phase: string; // human text: "Downloading video 45%"
  speed?: number; // bytes/sec
  eta?: number; // sec
  bytesDone?: number;
  bytesTotal?: number;
  attempts: number;
  notes: string[]; // non-fatal events ("Link expired, refreshed", "Retried chunk 3")
  error?: FriendlyError;
  filename?: string;
  downloadId?: number;
  createdAt: number;
  finishedAt?: number;
}

export interface Settings {
  showWatchButton: boolean;
  showShortsButton: boolean;
  contextMenu: boolean;
  defaultPresetId: string;
  presets: Preset[];
  filenameTemplate: string;
  subfolder: string;
  askWhereToSave: boolean;
  transcodeQuality: 'high' | 'very-high' | 'max';
  keyframeInterval: number; // seconds, used when transcoding
  preciseTrim: boolean; // re-encode trimmed MP4 for frame-accurate cuts
  originalCodec: 'best' | 'vp9' | 'av1' | 'avc';
  maxConcurrent: number;
  notifyOnDone: boolean;
  notifyOnError: boolean;
  allowHdr: boolean;
}
