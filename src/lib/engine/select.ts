// Picks which YouTube streams to download for a given output choice.

import { AppError } from '../errors';
import { activeEncode, ENCODE_CODEC_LABELS, isAudioFormat } from '../settings';
import type {
  DownloadOptions,
  EncodeOptions,
  OutputFormat,
  QualityOption,
  Settings,
  StreamFormat,
  VideoInfo,
  VideoSummary,
} from '../types';

export interface Plan {
  output: OutputFormat;
  video?: StreamFormat;
  audio?: StreamFormat;
  /** re-encode video to H.264 (source codec isn't H.264 but MP4 edit-ready was requested) */
  transcodeVideo: boolean;
  /** custom re-encode (size / fps / codec / bitrate), already validated */
  encode?: EncodeOptions;
  /** codec the video is encoded to when it is re-encoded */
  targetCodec: EncodeOptions['codec'];
  /** audio codec to produce; null = copy as-is */
  audioCodec: null | 'aac' | 'opus' | 'mp3' | 'pcm-s16';
  ext: string;
  label: string; // e.g. "2160p60 · MP4 (converted from VP9)"
}

/** The "resolution" YouTube labels with: the short side, so vertical Shorts read 1080p, not 1920p. */
export const res = (f: StreamFormat) => Math.min(f.width ?? 0, f.height ?? 0) || (f.height ?? 0);

const qualityLabel = (f: StreamFormat) => `${res(f)}p${(f.fps ?? 30) > 30 ? f.fps : ''}`;

function videoCandidates(info: VideoInfo, s: Pick<Settings, 'allowHdr'>, output: OutputFormat): StreamFormat[] {
  const allowHdr = s.allowHdr && output !== 'mp4';
  return info.formats.filter((f) => f.kind === 'video' && f.vcodec !== 'other' && f.vcodec !== 'hevc' && (allowHdr || !f.hdr));
}

function pickAudio(info: VideoInfo, want: 'aac' | 'opus' | 'best', trackId?: string): StreamFormat | undefined {
  let list = info.formats.filter((f) => f.kind === 'audio' && !f.isDrc && (f.acodec === 'aac' || f.acodec === 'opus'));
  if (!list.length) list = info.formats.filter((f) => f.kind === 'audio' && (f.acodec === 'aac' || f.acodec === 'opus'));
  const hasTracks = list.some((f) => f.audioTrackId);
  if (hasTracks) {
    const byTrack = trackId ? list.filter((f) => f.audioTrackId === trackId) : [];
    const defaults = list.filter((f) => f.audioIsDefault);
    list = byTrack.length ? byTrack : defaults.length ? defaults : list;
  }
  const score = (f: StreamFormat) => {
    let sc = f.bitrate;
    if ((f.audioChannels ?? 2) > 2) sc -= 1e7; // prefer stereo; surround AAC is unusual for editing
    if (want !== 'best' && f.acodec !== want) sc -= 1e9;
    if (want === 'best' && f.acodec === 'opus') sc += 5e4; // opus 160k beats aac 128k
    return sc;
  };
  return [...list].sort((a, b) => score(b) - score(a))[0];
}

export const CODEC_NAME: Record<string, string> = { avc: 'H.264', vp9: 'VP9', av1: 'AV1', hevc: 'HEVC', other: '?' };

const CODEC_RANK: Record<Settings['originalCodec'], Record<string, number>> = {
  best: { av1: 3, vp9: 2, avc: 1 },
  av1: { av1: 3, vp9: 2, avc: 1 },
  vp9: { vp9: 3, av1: 2, avc: 1 },
  avc: { avc: 3, vp9: 2, av1: 1 },
};

function targetRes(cands: StreamFormat[], quality: DownloadOptions['quality']): number {
  const all = [...new Set(cands.map(res))].sort((a, b) => b - a);
  if (!all.length) return 0;
  if (quality === 'best') return all[0];
  return all.find((r) => r <= quality) ?? all[all.length - 1];
}

function bestBy(list: StreamFormat[], rank: (f: StreamFormat) => number): StreamFormat | undefined {
  return [...list].sort((a, b) => (b.fps ?? 0) - (a.fps ?? 0) || rank(b) - rank(a) || b.bitrate - a.bitrate)[0];
}

const clamp = (v: unknown, lo: number, hi: number, dflt: number) => (typeof v === 'number' && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);
const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

/** Checks and clamps a custom encode coming from the UI or a stored preset. */
export function cleanEncode(o: DownloadOptions): EncodeOptions | undefined {
  const e = activeEncode(o);
  if (!e) return undefined;
  let size: EncodeOptions['size'] = 'source';
  if (typeof e.size === 'number') size = even(clamp(e.size, 16, 4320, 1080));
  else if (e.size && typeof e.size === 'object')
    size = { width: even(clamp(e.size.width, 16, 7680, 1920)), height: even(clamp(e.size.height, 16, 7680, 1080)), fit: ['contain', 'cover', 'fill'].includes(e.size.fit) ? e.size.fit : 'contain' };
  return {
    codec: e.codec,
    size,
    fps: e.fps === 'source' ? 'source' : clamp(e.fps, 1, 240, 30),
    bitrate: e.bitrate === 'auto' ? 'auto' : clamp(e.bitrate, 0.1, 500, 10),
  };
}

/** Output frame size for a custom encode. */
export function encodeDims(src: StreamFormat, e: EncodeOptions): { width: number; height: number; fit: 'contain' | 'cover' | 'fill' } {
  const w = src.width ?? 1920;
  const h = src.height ?? 1080;
  if (e.size === 'source') return { width: w, height: h, fit: 'fill' };
  if (typeof e.size === 'number') {
    const k = e.size / Math.min(w, h);
    return { width: even(w * k), height: even(h * k), fit: 'fill' };
  }
  return { ...e.size };
}

const ENCODE_SOURCE_RANK: Record<string, number> = { vp9: 3, av1: 2, avc: 1 };

/** Smallest source that still covers the output (no upscaling unless nothing is big enough). */
function sourceResFor(cands: StreamFormat[], e: EncodeOptions): number {
  const all = [...new Set(cands.map(res))].sort((a, b) => b - a);
  if (!all.length) return 0;
  if (e.size === 'source') return all[0];
  const need = typeof e.size === 'number' ? e.size : Math.min(e.size.width, e.size.height);
  return [...all].reverse().find((r) => r >= need) ?? all[0];
}

export function makePlan(info: VideoInfo, o: DownloadOptions, s: Settings): Plan {
  const output = o.format;
  const encode = isAudioFormat(output) ? undefined : cleanEncode(o);

  if (isAudioFormat(output)) {
    const want = output === 'm4a' ? 'aac' : output === 'opus' ? 'opus' : 'best';
    const audio = pickAudio(info, want, o.audioTrackId);
    if (!audio) throw new AppError('NO_FORMATS', undefined, 'no audio stream');
    const audioCodec =
      output === 'mp3' ? 'mp3' : output === 'wav' ? 'pcm-s16' : output === 'm4a' && audio.acodec !== 'aac' ? 'aac' : output === 'opus' && audio.acodec !== 'opus' ? 'opus' : null;
    const ext = output === 'opus' ? 'opus' : output;
    return { output, audio, transcodeVideo: false, targetCodec: 'avc', audioCodec, ext, label: output.toUpperCase() };
  }

  const cands = videoCandidates(info, s, output);
  if (!cands.length) throw new AppError('NO_FORMATS', undefined, 'no video stream');
  let pool = cands;
  if (output === 'webm') {
    const open = cands.filter((f) => f.vcodec === 'vp9' || f.vcodec === 'av1');
    if (open.length) pool = open;
  }
  const r = encode ? sourceResFor(pool, encode) : targetRes(pool, o.quality);
  const atRes = pool.filter((f) => res(f) === r);

  let video: StreamFormat | undefined;
  let transcodeVideo = false;
  if (encode) {
    // Re-encoded anyway: take the best-looking source (VP9 decodes in hardware almost everywhere).
    video = bestBy(atRes, (f) => ENCODE_SOURCE_RANK[f.vcodec ?? ''] ?? 0);
    transcodeVideo = true;
  } else if (output === 'mp4') {
    const avc = atRes.filter((f) => f.vcodec === 'avc');
    const maxFps = Math.max(...atRes.map((f) => f.fps ?? 0));
    const avcBest = bestBy(avc, () => 0);
    if (avcBest && (avcBest.fps ?? 0) >= maxFps) video = avcBest;
    else {
      // No H.264 at this quality (typical above 1080p): convert from VP9 (best hardware support), else AV1.
      video = bestBy(atRes.filter((f) => f.vcodec !== 'avc'), (f) => (f.vcodec === 'vp9' ? 2 : 1)) ?? avcBest;
      transcodeVideo = !!video && video.vcodec !== 'avc';
    }
  } else {
    const rank = CODEC_RANK[s.originalCodec] ?? CODEC_RANK.best;
    video = bestBy(atRes, (f) => rank[f.vcodec ?? ''] ?? 0);
  }
  if (!video) throw new AppError('NO_FORMATS', undefined, 'no video at requested quality');

  let audio: StreamFormat | undefined;
  let audioCodec: Plan['audioCodec'] = null;
  if (!o.videoOnly) {
    const want = output === 'webm' ? 'opus' : 'aac';
    audio = pickAudio(info, want, o.audioTrackId);
    if (audio && audio.acodec !== want) audioCodec = want;
  }

  const ext = output === 'webm' ? 'webm' : 'mp4';
  const codecName = CODEC_NAME[video.vcodec ?? 'other'];
  if (encode) {
    const d = encodeDims(video, encode);
    const fps = encode.fps === 'source' ? '' : ` ${+encode.fps.toFixed(3)}fps`;
    const label = `${d.width}×${d.height}${fps} · ${ext === 'webm' ? 'WebM' : 'MP4'} (${ENCODE_CODEC_LABELS[encode.codec]}, custom)`;
    return { output, video, audio, transcodeVideo, encode, targetCodec: encode.codec, audioCodec, ext, label };
  }
  const label =
    `${qualityLabel(video)} · ` +
    (output === 'mp4' ? (transcodeVideo ? `MP4 (H.264, converted from ${codecName})` : 'MP4 (H.264)') : output === 'webm' ? `WebM (${codecName})` : `MP4 (${codecName})`);
  return { output, video, audio, transcodeVideo, targetCodec: 'avc', audioCodec, ext, label };
}

/** Summary for the UI: available qualities with size estimates, no URLs. */
export function summarize(info: VideoInfo, s: Settings): VideoSummary {
  const vids = videoCandidates(info, s, 'mp4-original');
  const aac = pickAudio(info, 'aac');
  const aSize = aac?.size ?? 0;
  const combos = new Map<string, StreamFormat[]>();
  for (const f of vids) {
    const key = `${res(f)}@${(f.fps ?? 30) > 30 ? f.fps : 30}`;
    combos.set(key, [...(combos.get(key) ?? []), f]);
  }
  const qualities: QualityOption[] = [...combos.entries()]
    .map(([, list]) => {
      const f0 = list[0];
      const avc = list.filter((f) => f.vcodec === 'avc').sort((a, b) => b.bitrate - a.bitrate)[0];
      const orig = list.sort((a, b) => (CODEC_RANK[s.originalCodec]?.[b.vcodec ?? ''] ?? 0) - (CODEC_RANK[s.originalCodec]?.[a.vcodec ?? ''] ?? 0))[0];
      const vp9 = list.find((f) => f.vcodec === 'vp9') ?? orig;
      return {
        height: res(f0),
        fps: (f0.fps ?? 30) > 30 ? f0.fps ?? 30 : 30,
        label: qualityLabel(f0),
        sizeMp4: ((avc ?? vp9).size ?? 0) + aSize || undefined,
        sizeOriginal: (orig.size ?? 0) + aSize || undefined,
        needsTranscodeForMp4: !avc,
        origCodec: CODEC_NAME[orig.vcodec ?? 'other'],
        mp4Codec: CODEC_NAME[(avc ?? vp9).vcodec ?? 'other'],
      };
    })
    .sort((a, b) => b.height - a.height || b.fps - a.fps);

  const tracks = new Map<string, { id: string; name: string; isDefault: boolean }>();
  for (const f of info.formats) {
    if (f.kind === 'audio' && f.audioTrackId && !tracks.has(f.audioTrackId))
      tracks.set(f.audioTrackId, { id: f.audioTrackId, name: f.audioTrackName ?? f.audioTrackId, isDefault: !!f.audioIsDefault });
  }
  return {
    id: info.id,
    title: info.title,
    author: info.author,
    durationSec: info.durationSec,
    thumbnail: info.thumbnail,
    isLive: info.isLive,
    qualities,
    hasAv1: vids.some((f) => f.vcodec === 'av1'),
    hasVp9: vids.some((f) => f.vcodec === 'vp9'),
    maxAvcHeight: Math.max(0, ...vids.filter((f) => f.vcodec === 'avc').map(res)),
    audioSize: aac?.size,
    audioTracks: [...tracks.values()].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name)),
  };
}
