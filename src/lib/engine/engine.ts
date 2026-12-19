// The download engine. Runs where Blob URLs and WebCodecs exist:
// the offscreen document on Chrome, the background page on Firefox.

import { AppError, toFriendly } from '../errors';
import { sanitizeFilename, sanitizeFolder } from '../format';
import { ENCODE_CODEC_LABELS, isAudioFormat } from '../settings';
import type { DownloadOptions, Job, Settings, VideoInfo, VideoSummary } from '../types';
import { extract, fetchWithTimeout } from './innertube';
import { processMedia } from './process';
import { RemoteFile } from './remote-file';
import { makePlan, summarize, type Plan } from './select';

export type JobPatch = Partial<Job> & { id: string };

export interface EngineHost {
  update(patch: JobPatch): void;
  /** Hands the finished file to the browser's downloads. Resolves with the download id. */
  save(jobId: string, blob: Blob, filename: string, saveAs: boolean): Promise<number | undefined>;
}

export interface StartRequest {
  id: string;
  videoId: string;
  options: DownloadOptions;
  settings: Settings;
}

const INFO_TTL = 90 * 60_000; // stream URLs live ~6 h; refresh well before

export class Engine {
  private cache = new Map<string, VideoInfo>();
  private running = new Map<string, AbortController>();

  constructor(private host: EngineHost) {}

  get activeCount() {
    return this.running.size;
  }

  async info(videoId: string, fresh = false, log?: (m: string) => void): Promise<VideoInfo> {
    const hit = this.cache.get(videoId);
    if (!fresh && hit && Date.now() - hit.fetchedAt < INFO_TTL) return hit;
    const info = await extract(videoId, { log });
    this.cache.set(videoId, info);
    return info;
  }

  async summary(videoId: string, settings: Settings): Promise<VideoSummary> {
    return summarize(await this.info(videoId), settings);
  }

  cancel(jobId: string) {
    this.running.get(jobId)?.abort();
  }

  async start(req: StartRequest): Promise<void> {
    const ctrl = new AbortController();
    this.running.set(req.id, ctrl);
    const notes: string[] = [];
    const note = (m: string) => {
      if (notes[notes.length - 1] === m) return;
      notes.push(m);
      if (notes.length > 12) notes.shift();
      this.host.update({ id: req.id, notes: [...notes] });
    };
    try {
      await this.run(req, ctrl.signal, note);
    } catch (e) {
      const err = toFriendly(e);
      if (err.code === 'CANCELED') this.host.update({ id: req.id, state: 'canceled', phase: 'Canceled', finishedAt: Date.now() });
      else this.host.update({ id: req.id, state: 'error', error: err, phase: err.title, finishedAt: Date.now() });
    } finally {
      this.running.delete(req.id);
    }
  }

  private async run(req: StartRequest, signal: AbortSignal, note: (m: string) => void) {
    const { id, videoId, options, settings } = req;
    const up = (patch: Omit<JobPatch, 'id'>) => this.host.update({ id, ...patch });
    const files = new Map<string, RemoteFile>(); // reused across attempts: finished parts are kept
    const excluded: string[] = [];
    const MAX_ATTEMPTS = 3;

    for (let attempt = 1; ; attempt++) {
      up({ state: 'extracting', phase: attempt > 1 ? `Attempt ${attempt}: finding streams…` : 'Finding streams…', attempts: attempt, progress: 0 });
      try {
        const info = attempt === 1 ? await this.info(videoId, false, note) : await this.freshInfo(videoId, excluded, note);
        const plan = makePlan(info, options, settings);
        up({ title: info.title, thumbnail: info.thumbnail, label: plan.label });
        await this.execute(req, info, plan, files, signal, note, up);
        return;
      } catch (e) {
        if (signal.aborted) throw new AppError('CANCELED');
        const fe = toFriendly(e);
        if (!fe.retryable || attempt >= MAX_ATTEMPTS || fe.code === 'CODEC_UNSUPPORTED' || fe.code === 'OUT_OF_MEMORY') throw e;
        const info = this.cache.get(videoId);
        if (info && (fe.code === 'FORBIDDEN' || fe.code === 'NO_FORMATS')) excluded.push(info.client);
        note(`${fe.title}. Trying again${excluded.length ? ' with a different source' : ''}…`);
        this.cache.delete(videoId);
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
  }

  private async freshInfo(videoId: string, exclude: string[], log: (m: string) => void): Promise<VideoInfo> {
    const info = await extract(videoId, { exclude, freshVisitor: true, log });
    this.cache.set(videoId, info);
    return info;
  }

  private async execute(
    req: StartRequest,
    info: VideoInfo,
    plan: Plan,
    files: Map<string, RemoteFile>,
    signal: AbortSignal,
    note: (m: string) => void,
    up: (p: Omit<JobPatch, 'id'>) => void,
  ) {
    const { options, settings } = req;
    const trim = options.trim && options.trim.end > options.trim.start ? options.trim : null;

    const fileFor = (kind: 'video' | 'audio'): RemoteFile | undefined => {
      const f = plan[kind];
      if (!f) return undefined;
      if (!f.size) throw new AppError('NO_FORMATS', undefined, `${kind} stream has no size`, true);
      const key = `${f.itag}:${f.size}:${f.lastModified ?? ''}`;
      let rf = files.get(key);
      if (!rf) {
        rf = new RemoteFile({
          url: f.url,
          size: f.size,
          label: kind,
          signal,
          onNote: note,
          concurrency: kind === 'video' ? 4 : 2,
          refreshUrl: async () => {
            const fresh = await this.freshInfo(info.id, [], () => {});
            const same = fresh.formats.find((x) => x.itag === f.itag && x.size === f.size);
            if (!same) throw new AppError('EXPIRED', undefined, `itag ${f.itag} not offered anymore`, true);
            return same.url;
          },
        });
        files.set(key, rf);
      }
      return rf;
    };

    const video = fileFor('video');
    const audio = fileFor('audio');
    const parts = [video, audio].filter(Boolean) as RemoteFile[];
    const totalBytes = parts.reduce((a, f) => a + f.size, 0);

    // Progress ticker
    let processFrac = 0;
    let phase: 'downloading' | 'processing' = 'downloading';
    let lastBytes = parts.reduce((a, f) => a + f.bytesDone, 0);
    let lastT = performance.now();
    let speed = 0;
    const converting = plan.transcodeVideo || !!plan.encode || (!!trim && settings.preciseTrim && plan.output === 'mp4');
    const codecName = ENCODE_CODEC_LABELS[plan.targetCodec];
    const encodingAudio = plan.audioCodec === 'mp3' || plan.audioCodec === 'pcm-s16' || plan.audioCodec === 'aac';
    const tick = () => {
      const done = parts.reduce((a, f) => a + f.bytesDone, 0);
      const now = performance.now();
      const dt = (now - lastT) / 1000;
      if (dt > 0.2) {
        const inst = Math.max(0, (done - lastBytes) / dt);
        speed = speed ? speed * 0.7 + inst * 0.3 : inst;
        lastBytes = done;
        lastT = now;
      }
      const dl = trim ? processFrac : totalBytes ? done / totalBytes : 0;
      const w = converting ? 0.5 : encodingAudio ? 0.25 : 0.1;
      const overall = trim ? processFrac : (1 - w) * dl + w * processFrac;
      const dlDone = !trim && done >= totalBytes;
      let text: string;
      if (trim) text = converting ? `Cutting & converting clip ${Math.round(processFrac * 100)}%` : `Cutting clip ${Math.round(processFrac * 100)}%`;
      else if (!dlDone) text = `Downloading ${Math.round(dl * 100)}%` + (converting && processFrac > 0 ? ` · converting ${Math.round(processFrac * 100)}%` : '');
      else text = converting ? `Converting to ${codecName} ${Math.round(processFrac * 100)}%` : encodingAudio ? `Encoding audio ${Math.round(processFrac * 100)}%` : `Finishing ${Math.round(processFrac * 100)}%`;
      const eta = !dlDone && speed > 1000 && !trim ? (totalBytes - done) / speed : undefined;
      up({
        state: dlDone || trim ? 'processing' : phase,
        progress: Math.min(0.99, overall),
        phase: text,
        speed: dlDone ? undefined : speed,
        eta,
        bytesDone: done,
        bytesTotal: totalBytes,
      });
    };
    up({ state: 'downloading', phase: 'Starting download…', bytesTotal: totalBytes });
    const ticker = setInterval(tick, 500);
    // Processing gets its own signal so a failed download stops it (downloads keep the job
    // signal: their finished parts are reused by the next attempt).
    const attempt = new AbortController();
    const onJobAbort = () => attempt.abort();
    signal.addEventListener('abort', onJobAbort, { once: true });

    try {
      // Full downloads: fetch everything in parallel while the muxer consumes it in order.
      const downloads = trim ? Promise.resolve() : Promise.all(parts.map((p) => p.downloadAll()));
      downloads.catch(() => {}); // surfaced below

      const cover = isAudioFormat(plan.output) ? await fetchCover(info.id) : undefined;
      const processing = processMedia({
        plan,
        video,
        audio,
        trim,
        durationSec: info.durationSec,
        settings,
        signal: attempt.signal,
        tags: { title: info.title, artist: info.author, comment: `https://www.youtube.com/watch?v=${info.id}`, cover },
        onProgress: (f) => {
          processFrac = f;
          phase = 'processing';
        },
        onNote: note,
      });
      // If a download fails, the processing is waiting on it: surface the download error first.
      const [, blob] = await Promise.all([downloads, processing]);
      clearInterval(ticker);

      const filename = buildFilename(settings, info, plan, options);
      up({ state: 'saving', phase: 'Saving…', progress: 0.995, speed: undefined, eta: undefined });
      let downloadId: number | undefined;
      try {
        downloadId = await this.host.save(req.id, blob, filename, settings.askWhereToSave);
      } catch (e) {
        throw new AppError('SAVE_FAILED', undefined, String((e as Error)?.message ?? e), true);
      }
      up({ state: 'done', phase: 'Saved', progress: 1, filename, downloadId, finishedAt: Date.now(), bytesTotal: blob.size });
    } catch (e) {
      attempt.abort();
      throw e;
    } finally {
      clearInterval(ticker);
      signal.removeEventListener('abort', onJobAbort);
    }
  }
}

async function fetchCover(videoId: string): Promise<Uint8Array | undefined> {
  for (const name of ['maxresdefault', 'hqdefault']) {
    try {
      const res = await fetchWithTimeout(`https://i.ytimg.com/vi/${videoId}/${name}.jpg`, { credentials: 'omit' }, 10_000);
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
    } catch {
      /* try next */
    }
  }
  return undefined;
}

export function buildFilename(s: Settings, info: VideoInfo, plan: Plan, o: DownloadOptions): string {
  const q = plan.video ? `${Math.min(plan.video.width ?? 0, plan.video.height ?? 0) || plan.video.height}p` : plan.ext.toUpperCase();
  const date = new Date().toISOString().slice(0, 10);
  let name = (s.filenameTemplate || '{title}')
    .replace(/\{title\}/g, info.title)
    .replace(/\{author\}|\{channel\}/g, info.author)
    .replace(/\{id\}/g, info.id)
    .replace(/\{quality\}/g, q)
    .replace(/\{date\}/g, date);
  if (o.trim) name += ` (clip ${fmtClip(o.trim.start)}-${fmtClip(o.trim.end)})`;
  const folder = sanitizeFolder(s.subfolder || '');
  const file = `${sanitizeFilename(name)}.${plan.ext}`;
  return folder ? `${folder}/${file}` : file;
}

function fmtClip(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}m${String(s).padStart(2, '0')}s`;
}
