// Turns downloaded YouTube streams into the final file with Mediabunny:
// remux (no quality loss), optional trim, optional H.264 conversion via
// hardware WebCodecs, optional audio encode (AAC/Opus/MP3/WAV).

import {
  ALL_FORMATS,
  canDecodeVideo,
  canEncodeAudio,
  canEncodeVideo,
  Conversion,
  Input,
  Mp3OutputFormat,
  Mp4OutputFormat,
  OggOutputFormat,
  Output,
  Quality,
  StreamSource,
  WavOutputFormat,
  WebMOutputFormat,
  type ConversionAudioOptions,
  type ConversionVideoOptions,
  type OutputFormat as MbOutputFormat,
} from 'mediabunny';
import { browser } from 'wxt/browser';
import { AppError } from '../errors';
import { ENCODE_CODEC_LABELS } from '../settings';
import type { EncodeCodec, Settings } from '../types';
import { BlobWriter } from './blob-writer';
import type { RemoteFile } from './remote-file';
import { encodeDims, type Plan } from './select';

export interface ProcessInput {
  plan: Plan;
  video?: RemoteFile;
  audio?: RemoteFile;
  trim?: { start: number; end: number } | null;
  durationSec: number;
  settings: Settings;
  tags: { title: string; artist: string; comment: string; cover?: Uint8Array };
  signal: AbortSignal;
  onProgress: (fraction: number) => void;
  onNote: (msg: string) => void;
}

let mp3Registered = false;
let aacRegistered = false;

// The encoder extensions run in a Worker. By default they start it from a blob: URL,
// which Firefox's extension CSP forbids, so point them at the copies we ship.
function useShippedWorker(pkg: 'mp3-encoder' | 'aac-encoder') {
  (globalThis as Record<symbol, unknown>)[Symbol.for(`@mediabunny/${pkg}:workerUrl`)] = browser.runtime.getURL(`/workers/${pkg}.worker.js` as '/');
}

// Hardware encoders that failed at runtime in this session, so retries try the next option.
const failedHw = new Set<string>();
type Hw = 'prefer-hardware' | 'no-preference' | 'prefer-software';

async function pickHardware(codec: EncodeCodec, width: number, height: number, bitrate: number): Promise<Hw | null> {
  for (const hw of ['prefer-hardware', 'no-preference', 'prefer-software'] as Hw[]) {
    if (failedHw.has(`${codec}:${hw}`)) continue;
    if (await canEncodeVideo(codec, { width, height, bitrate, hardwareAcceleration: hw }).catch(() => false)) return hw;
  }
  return null;
}

async function ensureEncoders(plan: Plan) {
  if (plan.audioCodec === 'mp3' && !mp3Registered) {
    useShippedWorker('mp3-encoder');
    const { registerMp3Encoder } = await import('@mediabunny/mp3-encoder');
    registerMp3Encoder();
    mp3Registered = true;
  }
  if (plan.audioCodec === 'aac' && !aacRegistered && !(await canEncodeAudio('aac'))) {
    useShippedWorker('aac-encoder');
    const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
    registerAacEncoder();
    aacRegistered = true;
  }
}

function outputFormat(plan: Plan): MbOutputFormat {
  switch (plan.output) {
    case 'mp4':
    case 'mp4-original':
    case 'm4a':
      return new Mp4OutputFormat({ fastStart: false });
    case 'webm':
      return new WebMOutputFormat();
    case 'opus':
      return new OggOutputFormat();
    case 'mp3':
      return new Mp3OutputFormat();
    case 'wav':
      return new WavOutputFormat();
  }
}

function inputFor(file: RemoteFile): Input {
  return new Input({
    formats: ALL_FORMATS,
    source: new StreamSource({
      getSize: () => file.size,
      read: (start, end) => file.read(start, end),
      maxCacheSize: 32 * 1024 * 1024,
      prefetchProfile: 'network',
    }),
  });
}

interface Target {
  codec: EncodeCodec;
  width: number;
  height: number;
  fit: 'contain' | 'cover' | 'fill';
  fps?: number;
  bitrate: number;
  resize: boolean;
}

// Newer codecs need fewer bits for the same picture.
const CODEC_EFFICIENCY: Record<EncodeCodec, number> = { avc: 1, hevc: 0.65, vp9: 0.7, av1: 0.55 };

function target(plan: Plan, s: Settings): Target {
  const v = plan.video!;
  const sw = v.width ?? 1920;
  const sh = v.height ?? 1080;
  const e = plan.encode;
  const d = e ? encodeDims(v, e) : { width: sw, height: sh, fit: 'fill' as const };
  const fps = e && e.fps !== 'source' ? e.fps : undefined;
  const codec = plan.targetCodec;
  let bitrate: number;
  if (e && e.bitrate !== 'auto') bitrate = e.bitrate * 1e6;
  else {
    const outFps = fps ?? v.fps ?? 30;
    const bpp = { high: 0.08, 'very-high': 0.12, max: 0.18 }[s.transcodeQuality] ?? 0.12;
    const factor = { high: 1.5, 'very-high': 2, max: 3 }[s.transcodeQuality] ?? 2;
    // Scale the source bitrate by how many pixels per second the output has compared to the source.
    const ratio = Math.min(1, (d.width * d.height * outFps) / (sw * sh * (v.fps ?? 30)));
    bitrate = Math.max(d.width * d.height * outFps * bpp, v.bitrate * factor * ratio) * CODEC_EFFICIENCY[codec];
  }
  return { codec, ...d, fps, bitrate: Math.round(Math.min(500e6, Math.max(100e3, bitrate))), resize: d.width !== sw || d.height !== sh };
}

export async function processMedia(p: ProcessInput): Promise<Blob> {
  const { plan, settings: s } = p;
  await ensureEncoders(plan);

  const precise = !!p.trim && s.preciseTrim && plan.output === 'mp4';
  const reencodeVideo = !!plan.video && (plan.transcodeVideo || precise || !!plan.encode);
  const t = plan.video ? target(plan, s) : null;

  let hw: Hw = 'no-preference';
  if (reencodeVideo && t) {
    const srcCodec = plan.video!.vcodec === 'avc' ? 'avc' : plan.video!.vcodec === 'av1' ? 'av1' : 'vp9';
    const [dec, enc] = await Promise.all([canDecodeVideo(srcCodec), pickHardware(t.codec, t.width, t.height, t.bitrate)]);
    if (!dec) throw new AppError('CODEC_UNSUPPORTED', undefined, `cannot decode ${srcCodec}`);
    if (!enc)
      throw new AppError(
        'CODEC_UNSUPPORTED',
        t.codec === 'avc' ? undefined : `This browser can't encode ${ENCODE_CODEC_LABELS[t.codec]} at ${t.width}×${t.height}. Pick H.264 or a smaller size.`,
        `this browser has no ${ENCODE_CODEC_LABELS[t.codec]} encoder for ${t.width}x${t.height}`,
      );
    hw = enc;
    if (hw !== 'prefer-hardware') p.onNote(hw === 'prefer-software' ? 'Converting with the software encoder (slower).' : 'Hardware encoder unavailable, using the default encoder.');
  }

  const writer = new BlobWriter();
  const output = new Output({ format: outputFormat(plan), target: writer.target });
  const tags: Parameters<Output['setMetadataTags']>[0] = {
    title: p.tags.title,
    artist: p.tags.artist,
    comment: p.tags.comment,
  };
  if (p.tags.cover && (plan.output === 'mp3' || plan.output === 'm4a')) {
    tags.images = [{ data: p.tags.cover, mimeType: 'image/jpeg', kind: 'coverFront' }];
  }
  output.setMetadataTags(tags);

  const trim = p.trim ? { start: p.trim.start, end: p.trim.end } : undefined;
  const conversions: Conversion[] = [];
  const inputs: Input[] = [];

  try {
    if (plan.video && p.video) {
      const input = inputFor(p.video);
      inputs.push(input);
      const video: ConversionVideoOptions =
        reencodeVideo && t
          ? {
              codec: t.codec,
              quality: new Quality({ bitrate: t.bitrate, bitrateMode: 'variable' }),
              keyFrameInterval: s.keyframeInterval || 2,
              hardwareAcceleration: hw,
              forceTranscode: true,
              ...(t.resize ? { width: t.width, height: t.height, fit: t.fit } : {}),
              ...(t.fps ? { frameRate: t.fps } : {}),
            }
          : {};
      const conv = await Conversion.init({
        input,
        output,
        composable: true,
        showWarnings: false,
        video,
        audio: { discard: true },
        trim,
        ...(reencodeVideo ? { copy: false as const } : {}),
      });
      conversions.push(conv);
    }

    if (plan.audio && p.audio) {
      const input = inputFor(p.audio);
      inputs.push(input);
      const audio: ConversionAudioOptions = {};
      if (plan.audioCodec === 'pcm-s16') Object.assign(audio, { codec: 'pcm-s16', forceTranscode: true });
      else if (plan.audioCodec === 'mp3') Object.assign(audio, { codec: 'mp3', quality: new Quality({ bitrate: 320_000 }) });
      else if (plan.audioCodec === 'aac') Object.assign(audio, { codec: 'aac', quality: new Quality({ bitrate: 256_000 }) });
      else if (plan.audioCodec === 'opus') Object.assign(audio, { codec: 'opus', quality: new Quality({ bitrate: 192_000 }) });
      const conv = await Conversion.init({
        input,
        output,
        composable: true,
        showWarnings: false,
        video: { discard: true },
        audio,
        trim,
      });
      conversions.push(conv);
    }

    if (!conversions.length) throw new AppError('NO_FORMATS', undefined, 'nothing to process');
    for (const c of conversions) {
      if (!c.utilizedTracks.length) {
        const why = c.discardedTracks.map((d) => `${d.track.type}: ${d.reason}`).join(', ');
        throw new AppError(/codec|encod|decod/i.test(why) ? 'CODEC_UNSUPPORTED' : 'UNKNOWN', 'A stream could not be converted.', why);
      }
    }

    const abort = () => {
      for (const c of conversions) void c.cancel();
      void output.cancel();
    };
    p.signal.addEventListener('abort', abort, { once: true });

    const total = trim ? trim.end - trim.start : p.durationSec || 1;
    const progress = conversions.map(() => 0);
    conversions.forEach((c, i) => {
      c.onProgress = (frac) => {
        progress[i] = frac;
        p.onProgress(Math.min(...progress));
      };
    });

    await output.start();
    // Advance all inputs in lockstep so the muxer can interleave audio and video.
    const STEP = 2;
    let until = 0;
    while (conversions.some((c) => c.state !== 'done')) {
      if (p.signal.aborted) throw new AppError('CANCELED');
      until += STEP;
      const last = until > total + 30;
      await Promise.all(conversions.filter((c) => c.state !== 'done').map((c) => c.execute(last ? {} : { until })));
    }
    await output.finalize();
    p.signal.removeEventListener('abort', abort);
    p.onProgress(1);
    return writer.finish(await output.getMimeType().catch(() => 'application/octet-stream'));
  } catch (e) {
    if (output.state !== 'finalized' && output.state !== 'canceled') await output.cancel().catch(() => {});
    if (p.signal.aborted) throw new AppError('CANCELED');
    if (e instanceof AppError) throw e;
    const msg = (e as Error)?.message ?? String(e);
    if (/VideoEncoder|VideoDecoder|EncodingError|codec|encoder configuration/i.test(msg)) {
      if (reencodeVideo && t) failedHw.add(`${t.codec}:${hw}`);
      throw new AppError('ENCODER_FAILED', undefined, msg, true);
    }
    throw e;
  } finally {
    for (const i of inputs) i.dispose?.();
  }
}
