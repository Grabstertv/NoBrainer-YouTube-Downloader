// Talks to YouTube's InnerTube player API and normalizes the result.
//
// Strategy (mirrors what yt-dlp does in late 2026):
//  1. VISIONOS client: direct stream URLs for every quality up to 8K, no signature
//     solving and no PO token needed. Needs visitor data to avoid bot checks.
//  2. Same client with fresh visitor data (bot-check / 403 recovery).
//  3. IOS_PRODUCER client: H.264 + AAC only (<=1080p), also direct URLs.
// Each candidate client is verified by probing a real byte range before it is used.

import { AppError, playabilityError } from '../errors';
import { getClientPlan } from './remote-config';
import type { AudioCodecFamily, StreamFormat, VideoCodecFamily, VideoInfo } from '../types';

export interface ClientDef {
  name: string;
  /** shown to users in progress notes */
  label: string;
  id: number;
  context: Record<string, unknown>;
  /** true when this client only offers a subset of formats (used as a later fallback) */
  limited?: boolean;
}

export const CLIENTS: Record<string, ClientDef> = {
  visionos: {
    name: 'visionos',
    label: 'Main source',
    id: 101,
    context: {
      clientName: 'VISIONOS',
      clientVersion: '1.02',
      deviceMake: 'Apple',
      deviceModel: 'RealityDevice17,1',
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
      osName: 'visionOS',
      osVersion: '26.5.23O471',
    },
  },
  ios_producer: {
    name: 'ios_producer',
    label: 'Backup source (H.264 up to 1080p)',
    id: 92,
    limited: true,
    context: {
      clientName: 'IOS_PRODUCER',
      clientVersion: '0.147.945',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      userAgent: 'com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
    },
  },
};

const API = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';

// ---------------------------------------------------------------- visitor data

let visitorCache: { value: string; at: number } | null = null;

export async function getVisitorData(fresh = false): Promise<string | undefined> {
  if (!fresh && visitorCache && Date.now() - visitorCache.at < 30 * 60_000) return visitorCache.value;
  try {
    const res = await fetchWithTimeout('https://www.youtube.com/sw.js_data', { credentials: 'omit' }, 15_000);
    const text = await res.text();
    const json = JSON.parse(text.replace(/^\)\]\}'\s*/, ''));
    const value = json?.[0]?.[2]?.[0]?.[0]?.[13];
    if (typeof value === 'string' && value.length > 10) {
      visitorCache = { value, at: Date.now() };
      return value;
    }
  } catch {
    /* fall through */
  }
  // Fallback: scrape the home page config.
  try {
    const res = await fetchWithTimeout('https://www.youtube.com/', { credentials: 'omit' }, 15_000);
    const html = await res.text();
    const value = html.match(/"VISITOR_DATA":"([^"]+)"/)?.[1];
    if (value) {
      visitorCache = { value, at: Date.now() };
      return value;
    }
  } catch {
    /* ignore */
  }
  return undefined;
}

export function setVisitorData(value: string) {
  if (value) visitorCache = { value, at: Date.now() };
}

// ---------------------------------------------------------------- player call

export async function callPlayer(videoId: string, client: ClientDef, visitorData?: string): Promise<any> {
  const body = {
    context: {
      client: { ...client.context, hl: 'en', gl: 'US', ...(visitorData ? { visitorData } : {}) },
    },
    videoId,
    contentCheckOk: true,
    racyCheckOk: true,
  };
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Youtube-Client-Name': String(client.id),
    'X-Youtube-Client-Version': String(client.context.clientVersion),
  };
  if (visitorData) headers['X-Goog-Visitor-Id'] = visitorData;
  let res: Response;
  try {
    res = await fetchWithTimeout(API, { method: 'POST', headers, body: JSON.stringify(body), credentials: 'omit' }, 20_000);
  } catch (e) {
    throw new AppError(navigator.onLine === false ? 'OFFLINE' : 'NETWORK', undefined, String(e), true);
  }
  if (res.status === 429) throw new AppError('THROTTLED', undefined, 'player API 429', true);
  if (res.status === 403 || res.status === 401) throw new AppError('FORBIDDEN', undefined, `player API HTTP ${res.status}`, true);
  if (!res.ok) throw new AppError('NETWORK', undefined, `player API HTTP ${res.status}`, true);
  return res.json();
}

// ---------------------------------------------------------------- parsing

function vcodecOf(codecs: string): VideoCodecFamily {
  if (/^avc1|^avc3/.test(codecs)) return 'avc';
  if (/^vp0?9/.test(codecs)) return 'vp9';
  if (/^av01/.test(codecs)) return 'av1';
  if (/^hev1|^hvc1/.test(codecs)) return 'hevc';
  return 'other';
}

function acodecOf(codecs: string): AudioCodecFamily {
  if (/^mp4a/.test(codecs)) return 'aac';
  if (/^opus/.test(codecs)) return 'opus';
  if (/^ac-3/.test(codecs)) return 'ac3';
  if (/^ec-3/.test(codecs)) return 'eac3';
  return 'other';
}

export function parseFormat(f: any, muxed = false): StreamFormat | null {
  if (!f?.url || !f.mimeType) return null; // ciphered / SABR-only formats are skipped
  if (f.drmFamilies) return null;
  const m = String(f.mimeType).match(/^(\w+)\/(\w+);\s*codecs="([^"]+)"/);
  if (!m) return null;
  const [, type, sub, codecs] = m;
  const container = sub === 'mp4' ? 'mp4' : sub === 'webm' ? 'webm' : 'other';
  const firstCodec = codecs.split(',')[0].trim();
  const transfer = String(f.colorInfo?.transferCharacteristics ?? '');
  const xtags = String(f.xtags ?? '');
  const base: StreamFormat = {
    itag: f.itag,
    url: f.url,
    mime: `${type}/${sub}`,
    container,
    codecs,
    kind: muxed ? 'muxed' : type === 'audio' ? 'audio' : 'video',
    bitrate: Number(f.bitrate) || 0,
    size: f.contentLength ? Number(f.contentLength) : undefined,
    lastModified: f.lastModified,
  };
  if (type === 'video') {
    base.vcodec = vcodecOf(firstCodec);
    base.width = f.width;
    base.height = f.height;
    base.fps = f.fps;
    base.hdr = /2084|B67|HLG/i.test(transfer);
  }
  if (type === 'audio' || muxed) {
    base.acodec = acodecOf(muxed ? codecs.split(',')[1]?.trim() ?? '' : firstCodec);
    base.audioChannels = f.audioChannels;
    base.audioSampleRate = f.audioSampleRate ? Number(f.audioSampleRate) : undefined;
    base.isDrc = !!f.isDrc || /drc/i.test(xtags);
    if (f.audioTrack) {
      base.audioTrackId = f.audioTrack.id;
      base.audioTrackName = f.audioTrack.displayName;
      base.audioIsDefault = !!f.audioTrack.audioIsDefault;
    }
  }
  return base;
}

export function parsePlayer(videoId: string, j: any, client: string): VideoInfo {
  const err = playabilityError(j?.playabilityStatus);
  const vd = j?.videoDetails ?? {};
  if (err) throw err;
  if (vd.isLive) throw new AppError('LIVE');
  if (vd.isUpcoming) throw new AppError('UPCOMING');
  const sd = j?.streamingData ?? {};
  const raw: any[] = sd.adaptiveFormats ?? [];
  if (raw.length && raw.every((f) => f.drmFamilies)) throw new AppError('DRM');
  const formats: StreamFormat[] = [];
  for (const f of raw) {
    const p = parseFormat(f);
    if (p) formats.push(p);
  }
  for (const f of sd.formats ?? []) {
    const p = parseFormat(f, true);
    if (p) formats.push(p);
  }
  const thumbs: any[] = vd.thumbnail?.thumbnails ?? [];
  const thumbnail = thumbs.length ? thumbs[thumbs.length - 1].url : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  return {
    id: videoId,
    title: vd.title ?? videoId,
    author: vd.author ?? '',
    durationSec: Number(vd.lengthSeconds) || 0,
    thumbnail,
    isLive: !!vd.isLive,
    isShort: false,
    formats,
    hlsManifestUrl: sd.hlsManifestUrl,
    client,
    fetchedAt: Date.now(),
  };
}

// ---------------------------------------------------------------- verification

/** Fetches the first bytes of a stream URL; returns the HTTP status (0 = network error). */
export async function probeUrl(url: string): Promise<number> {
  try {
    const res = await fetchWithTimeout(appendRange(url, 0, 1023), { credentials: 'omit' }, 15_000);
    await res.arrayBuffer().catch(() => undefined);
    return res.status;
  } catch {
    return 0;
  }
}

export function appendRange(url: string, start: number, end: number): string {
  const u = new URL(url);
  u.searchParams.set('range', `${start}-${end}`);
  return u.toString();
}

// ---------------------------------------------------------------- main entry

export interface ExtractOptions {
  /** client names to skip (e.g. ones that already failed for this job) */
  exclude?: string[];
  /** force fresh visitor data */
  freshVisitor?: boolean;
  log?: (msg: string) => void;
}

/**
 * Returns playable video info, trying clients in order until one yields
 * formats whose URLs actually respond.
 */
export async function extract(videoId: string, opts: ExtractOptions = {}): Promise<VideoInfo> {
  const log = opts.log ?? (() => {});
  const plan = await getClientPlan();
  const attempts = plan
    .map((a, i) => ({ client: a.client, fresh: a.fresh || (i === 0 && !!opts.freshVisitor) }))
    .filter((a) => !opts.exclude?.includes(a.client.name));

  let lastError: unknown = new AppError('NO_FORMATS');
  let hardError: AppError | null = null;

  for (const { client, fresh } of attempts) {
    try {
      const visitor = await getVisitorData(fresh);
      const json = await callPlayer(videoId, client, visitor);
      const info = parsePlayer(videoId, json, client.name);
      const sample =
        info.formats.find((f) => f.kind === 'video' && (f.height ?? 0) >= 720) ?? info.formats.find((f) => f.kind !== 'muxed');
      if (!sample) {
        lastError = new AppError('NO_FORMATS', undefined, `${client.name}: no direct-URL formats`, true);
        log(`${client.label}: no usable streams, trying the next source…`);
        continue;
      }
      const status = await probeUrl(sample.url);
      if (status === 200 || status === 206) return info;
      log(`${client.label}: YouTube refused the stream (HTTP ${status}), trying the next source…`);
      lastError = new AppError(status === 429 ? 'THROTTLED' : status === 0 ? 'NETWORK' : 'FORBIDDEN', undefined, `${client.name} probe HTTP ${status}`, true);
    } catch (e) {
      if (e instanceof AppError && !e.retryable && e.code !== 'NO_FORMATS') {
        // Video-level problems (private, removed, live...) won't be fixed by other clients,
        // except age-gate which some clients bypass. Remember and keep trying others.
        hardError ??= e;
        if (e.code !== 'AGE_RESTRICTED' && e.code !== 'UNAVAILABLE') throw e;
      }
      log(`${client.label}: ${e instanceof AppError ? friendlyCode(e.code) : 'request failed'}, trying the next source…`);
      lastError = e;
    }
  }
  throw hardError ?? lastError;
}

function friendlyCode(code: string): string {
  return (
    { BOT_CHECK: 'bot check', FORBIDDEN: 'access refused', THROTTLED: 'rate-limited', NETWORK: 'connection problem', NO_FORMATS: 'no usable streams', AGE_RESTRICTED: 'age-restricted', UNAVAILABLE: 'unavailable' } as Record<string, string>
  )[code] ?? code.toLowerCase();
}

// ---------------------------------------------------------------- utils

export async function fetchWithTimeout(input: string, init: RequestInit = {}, ms = 30_000, outer?: AbortSignal): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new DOMException('timeout', 'TimeoutError')), ms);
  const onOuter = () => ctrl.abort(outer?.reason);
  outer?.addEventListener('abort', onOuter, { once: true });
  try {
    return await fetch(input, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onOuter);
  }
}
