import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { AppError, toFriendly } from '@/lib/errors';
import { JOBS_PORT, type OffscreenEvent, type Result, type UiRequest } from '@/lib/messages';
import { describeOptions, getSettings, onSettingsChanged } from '@/lib/settings';
import type { DownloadOptions, Job, Settings, VideoSummary } from '@/lib/types';
import { checkForUpdate } from '@/lib/update';
import { parseVideoId, YT_LINK_PATTERNS } from '@/lib/url';
import type { JobPatch, StartRequest } from '@/lib/engine/engine';

// ------------------------------------------------------------------ engine client
// Chrome: the engine lives in an offscreen document (service workers have no
// Blob URLs or WebCodecs). Firefox: the background page runs it directly.

interface EngineClient {
  summary(videoId: string, settings: Settings, fresh?: boolean): Promise<VideoSummary>;
  start(req: StartRequest): void;
  cancel(jobId: string): void;
  revoke(url: string): void;
}

function makeOffscreenClient(): EngineClient {
  let creating: Promise<void> | null = null;
  const ensure = async () => {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT' as chrome.runtime.ContextType] });
    if (contexts.length) return;
    creating ??= chrome.offscreen
      .createDocument({
        url: browser.runtime.getURL('/offscreen.html'),
        reasons: ['BLOBS' as chrome.offscreen.Reason, 'WORKERS' as chrome.offscreen.Reason],
        justification: 'Download, mux and convert YouTube streams into a file.',
      })
      .catch((e) => {
        if (!String(e).includes('Only a single offscreen')) throw e;
      })
      .finally(() => (creating = null));
    await creating;
  };
  const send = async <T>(msg: Record<string, unknown>): Promise<T> => {
    await ensure();
    const res = (await browser.runtime.sendMessage({ target: 'offscreen', ...msg })) as Result<T>;
    if (!res) throw new AppError('UNKNOWN', 'Engine did not respond');
    if (!res.ok) throw Object.assign(new Error(res.error.message), { friendly: res.error });
    return res.data;
  };
  return {
    summary: (videoId, settings, fresh) => send<VideoSummary>({ type: 'summary', videoId, settings, fresh }),
    start: (req) => void send({ type: 'start', req }).catch((e) => applyPatch({ id: req.id, state: 'error', error: toFriendly(e) })),
    cancel: (jobId) => void send({ type: 'cancel', jobId }).catch(() => {}),
    revoke: (url) => void send({ type: 'revoke', url }).catch(() => {}),
  };
}

async function makeLocalClient(): Promise<EngineClient> {
  const { Engine } = await import('@/lib/engine/engine');
  const engine = new Engine({
    update: (patch) => applyPatch(patch),
    save: async (_jobId, blob, filename, saveAs) => {
      const url = URL.createObjectURL(blob);
      return startDownload(url, filename, saveAs);
    },
  });
  return {
    summary: (videoId, settings, fresh) => (fresh ? engine.info(videoId, true).then(() => engine.summary(videoId, settings)) : engine.summary(videoId, settings)),
    start: (req) => void engine.start(req),
    cancel: (jobId) => engine.cancel(jobId),
    revoke: (url) => URL.revokeObjectURL(url),
  };
}

let clientPromise: Promise<EngineClient> | null = null;
const engine = () => (clientPromise ??= import.meta.env.FIREFOX ? makeLocalClient() : Promise.resolve(makeOffscreenClient()));

// ------------------------------------------------------------------ jobs

const jobs = new Map<string, Job>();
const startRequests = new Map<string, StartRequest>();
const blobUrls = new Map<number, string>(); // downloadId -> blob url
const ports = new Set<ReturnType<typeof browser.runtime.connect>>();
let settings: Settings;
let restored = false;

const ACTIVE: Job['state'][] = ['extracting', 'downloading', 'processing', 'saving'];

async function restore() {
  if (restored) return;
  restored = true;
  settings = await getSettings();
  try {
    const saved = (await browser.storage.session.get('jobs')).jobs as Job[] | undefined;
    for (const j of saved ?? []) {
      // A job that was running when the background restarted is lost on Chrome only if the
      // offscreen engine died too; mark it so the user can retry.
      if (ACTIVE.includes(j.state) || j.state === 'queued') {
        j.state = 'error';
        j.error = toFriendly(new AppError('UNKNOWN', 'The download was interrupted (browser or extension restarted).'));
        j.phase = 'Interrupted';
      }
      jobs.set(j.id, j);
    }
  } catch {
    /* storage.session unavailable */
  }
}

let persistTimer: ReturnType<typeof setTimeout> | undefined;
let broadcastTimer: ReturnType<typeof setTimeout> | undefined;

function changed() {
  clearTimeout(broadcastTimer);
  broadcastTimer = setTimeout(broadcast, 120);
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    const list = [...jobs.values()].slice(-30);
    browser.storage.session?.set({ jobs: list }).catch(() => {});
  }, 1000);
}

function jobList(): Job[] {
  return [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
}

function broadcast() {
  const msg = { type: 'jobs', jobs: jobList() };
  for (const p of ports) {
    try {
      p.postMessage(msg);
    } catch {
      ports.delete(p);
    }
  }
  updateBadge();
}

function updateBadge() {
  const list = [...jobs.values()];
  const active = list.filter((j) => ACTIVE.includes(j.state) || j.state === 'queued');
  const failed = list.some((j) => j.state === 'error' && !j.error?.code.startsWith('CANCEL') && Date.now() - (j.finishedAt ?? 0) < 10 * 60_000);
  const action = browser.action ?? (browser as any).browserAction;
  if (active.length) {
    const running = active.filter((j) => j.state !== 'queued');
    const pct = running.length === 1 ? `${Math.floor(running[0].progress * 100)}%` : String(active.length);
    action.setBadgeText({ text: pct });
    action.setBadgeBackgroundColor({ color: '#2b7fff' });
  } else if (failed) {
    action.setBadgeText({ text: '!' });
    action.setBadgeBackgroundColor({ color: '#e5484d' });
  } else action.setBadgeText({ text: '' });
}

function applyPatch(patch: JobPatch) {
  const job = jobs.get(patch.id);
  if (!job) return;
  const prev = job.state;
  Object.assign(job, patch);
  changed();
  if (prev !== job.state && (job.state === 'done' || job.state === 'error' || job.state === 'canceled')) {
    onFinished(job);
    pump();
  }
}

function onFinished(job: Job) {
  if (job.state === 'done' && settings.notifyOnDone) notify(job.id, 'Download complete', `${job.title}\n${job.label}`);
  if (job.state === 'error' && settings.notifyOnError && job.error)
    notify(job.id, job.error.title, `${job.title}\n${job.error.message}`);
}

function notify(id: string, title: string, message: string) {
  browser.notifications
    .create(`job:${id}`, { type: 'basic', iconUrl: browser.runtime.getURL('/icon/128.png'), title, message })
    .catch(() => {});
}

async function pump() {
  const running = [...jobs.values()].filter((j) => ACTIVE.includes(j.state)).length;
  let slots = Math.max(1, settings.maxConcurrent) - running;
  const queued = [...jobs.values()].filter((j) => j.state === 'queued').sort((a, b) => a.createdAt - b.createdAt);
  for (const job of queued) {
    if (slots-- <= 0) break;
    const req = startRequests.get(job.id);
    if (!req) continue;
    job.state = 'extracting';
    job.phase = 'Starting…';
    changed();
    (await engine()).start({ ...req, settings });
  }
}

async function enqueue(videoId: string, options: DownloadOptions, title?: string): Promise<Job> {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const job: Job = {
    id,
    videoId,
    title: title || videoId,
    thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    options,
    label: describeOptions(options),
    state: 'queued',
    progress: 0,
    phase: 'Queued',
    attempts: 0,
    notes: [],
    createdAt: Date.now(),
  };
  jobs.set(id, job);
  startRequests.set(id, { id, videoId, options, settings });
  // keep the list short: drop old finished jobs
  const finished = jobList().filter((j) => !ACTIVE.includes(j.state) && j.state !== 'queued');
  for (const old of finished.slice(25)) {
    jobs.delete(old.id);
    startRequests.delete(old.id);
  }
  changed();
  void pump();
  return job;
}

// ------------------------------------------------------------------ saving

async function startDownload(url: string, filename: string, saveAs: boolean): Promise<number> {
  const id = await browser.downloads.download({ url, filename, saveAs, conflictAction: 'uniquify' });
  if (id === undefined) throw new Error(browser.runtime.lastError?.message ?? 'Download was blocked');
  blobUrls.set(id, url);
  return id;
}

function releaseDownload(downloadId: number) {
  const url = blobUrls.get(downloadId);
  if (!url) return;
  blobUrls.delete(downloadId);
  // Small delay: Chrome may still be reading the blob when it reports completion.
  setTimeout(() => void engine().then((c) => c.revoke(url)), 10_000);
}

// ------------------------------------------------------------------ context menu

// Serialized: onInstalled and startup can both rebuild at once (duplicate-id errors).
let menuChain: Promise<void> = Promise.resolve();
function buildMenus(): Promise<void> {
  menuChain = menuChain.then(rebuildMenus).catch((e) => console.warn('NoBrainer: menu build failed', e));
  return menuChain;
}

async function rebuildMenus() {
  await browser.contextMenus.removeAll();
  if (!settings.contextMenu) return;
  const contexts = ['link', 'page', 'video'] as const;
  const targetUrlPatterns = YT_LINK_PATTERNS;
  const documentUrlPatterns = YT_LINK_PATTERNS;
  const def = settings.presets.find((p) => p.id === settings.defaultPresetId) ?? settings.presets[0];
  browser.contextMenus.create({ id: 'nb-root-link', title: 'Download with NoBrainer', contexts: ['link'], targetUrlPatterns });
  browser.contextMenus.create({ id: 'nb-root-page', title: 'Download this video with NoBrainer', contexts: ['page', 'video'], documentUrlPatterns });
  for (const root of ['nb-root-link', 'nb-root-page']) {
    browser.contextMenus.create({ id: `${root}|default`, parentId: root, title: `${def.name} (default)`, contexts: [...contexts] });
    browser.contextMenus.create({ id: `${root}|sep`, parentId: root, type: 'separator', contexts: [...contexts] });
    for (const p of settings.presets) {
      if (p.id === def.id) continue;
      browser.contextMenus.create({ id: `${root}|${p.id}`, parentId: root, title: p.name, contexts: [...contexts] });
    }
  }
}

// ------------------------------------------------------------------ request headers
// YouTube rejects InnerTube calls carrying a chrome-extension:// / moz-extension:// Origin.
// Rewrite Origin/Referer, but only for the extension's own requests (no tab).

async function setupHeaderRules() {
  const dnr = (browser as any).declarativeNetRequest;
  if (!dnr?.updateSessionRules) return;
  const headers = [
    { header: 'origin', operation: 'set', value: 'https://www.youtube.com' },
    { header: 'referer', operation: 'set', value: 'https://www.youtube.com/' },
  ];
  const rules = ['||youtube.com/', '||googlevideo.com/', '||i.ytimg.com/'].map((urlFilter, i) => ({
    id: 100 + i,
    priority: 1,
    action: { type: 'modifyHeaders', requestHeaders: headers },
    condition: { urlFilter, tabIds: [-1], resourceTypes: ['xmlhttprequest', 'other', 'media'] },
  }));
  try {
    await dnr.updateSessionRules({ removeRuleIds: rules.map((r) => r.id), addRules: rules });
  } catch (e) {
    console.warn('NoBrainer: could not install header rules', e);
  }
}

// ------------------------------------------------------------------ main

export default defineBackground({
  persistent: { firefox: true },
  main() {
    void setupHeaderRules();
    void checkForUpdate();
    void restore().then(() => {
      void buildMenus();
      updateBadge();
    });
    onSettingsChanged((s) => {
      settings = s;
      void buildMenus();
      void pump();
    });

    browser.runtime.onInstalled.addListener(() => void restore().then(buildMenus));

    browser.runtime.onConnect.addListener((port) => {
      if (port.name !== JOBS_PORT) return;
      ports.add(port);
      port.onDisconnect.addListener(() => ports.delete(port));
      void restore().then(() => port.postMessage({ type: 'jobs', jobs: jobList() }));
    });

    browser.runtime.onMessage.addListener((raw: unknown, sender, sendResponse: (r: unknown) => void) => {
      const msg = raw as (UiRequest | OffscreenEvent) & { target?: string };
      if (!msg || typeof msg !== 'object' || msg.target === 'offscreen') return false; // not for us
      const work = msg.target === 'background' ? handleEngineEvent(msg as OffscreenEvent) : UI_TYPES.has((msg as UiRequest).type) ? handleUi(msg as UiRequest, sender) : null;
      if (!work) return false;
      work.then(sendResponse, (e) => sendResponse({ ok: false, error: toFriendly(e) }));
      return true; // async response
    });

    browser.downloads.onChanged.addListener((delta) => {
      if (delta.state?.current === 'complete' || delta.state?.current === 'interrupted') releaseDownload(delta.id);
      if (delta.state?.current === 'interrupted') {
        const job = [...jobs.values()].find((j) => j.downloadId === delta.id);
        if (job && delta.error?.current !== 'USER_CANCELED')
          applyPatch({ id: job.id, state: 'error', error: toFriendly(new AppError('SAVE_FAILED', undefined, delta.error?.current)) });
      }
    });

    browser.contextMenus.onClicked.addListener(async (info, tab) => {
      const id = String(info.menuItemId);
      if (!id.startsWith('nb-root')) return;
      await restore();
      const [root, presetKey] = id.split('|');
      const url = root === 'nb-root-link' ? info.linkUrl : info.srcUrl && parseVideoId(info.srcUrl) ? info.srcUrl : info.pageUrl ?? tab?.url;
      const videoId = parseVideoId(url);
      if (!videoId) return notify('menu', 'Not a YouTube video', "That link doesn't point to a YouTube video.");
      const preset = settings.presets.find((p) => p.id === (presetKey === 'default' ? settings.defaultPresetId : presetKey)) ?? settings.presets[0];
      const title = root === 'nb-root-page' ? tab?.title?.replace(/ - YouTube$/, '') : undefined;
      await enqueue(videoId, { format: preset.format, quality: preset.quality, videoOnly: preset.videoOnly }, title);
    });

    browser.commands?.onCommand.addListener(async (command) => {
      if (command !== 'download-current') return;
      await restore();
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      const videoId = parseVideoId(tab?.url);
      if (!videoId) return notify('cmd', 'No video here', 'Open a YouTube video or Short first.');
      const preset = settings.presets.find((p) => p.id === settings.defaultPresetId) ?? settings.presets[0];
      await enqueue(videoId, { format: preset.format, quality: preset.quality, videoOnly: preset.videoOnly }, tab?.title?.replace(/ - YouTube$/, ''));
    });

    browser.notifications.onClicked.addListener((nid) => {
      const job = jobs.get(nid.replace(/^job:/, ''));
      if (job?.downloadId != null && job.state === 'done') void browser.downloads.show(job.downloadId);
      browser.notifications.clear(nid).catch(() => {});
    });
  },
});

const UI_TYPES = new Set<string>(['summary', 'download', 'cancel', 'retry', 'clear', 'show', 'getJobs', 'openOptions']);

async function handleEngineEvent(msg: OffscreenEvent): Promise<unknown> {
  await restore();
  if (msg.type === 'update') {
    applyPatch(msg.patch);
    return { ok: true };
  }
  if (msg.type === 'save') {
    try {
      const downloadId = await startDownload(msg.url, msg.filename, msg.saveAs);
      return { ok: true, data: downloadId };
    } catch (e) {
      return { ok: false, error: toFriendly(new AppError('SAVE_FAILED', undefined, String((e as Error)?.message ?? e))) };
    }
  }
  return undefined;
}

async function handleUi(msg: UiRequest, _sender: unknown): Promise<Result<unknown> | undefined> {
  await restore();
  try {
    switch (msg?.type) {
      case 'summary': {
        const data = await (await engine()).summary(msg.videoId, settings, msg.fresh);
        return { ok: true, data };
      }
      case 'download': {
        const job = await enqueue(msg.videoId, msg.options, msg.title);
        return { ok: true, data: job.id };
      }
      case 'cancel': {
        const job = jobs.get(msg.jobId);
        if (job?.state === 'queued') applyPatch({ id: job.id, state: 'canceled', phase: 'Canceled' });
        else (await engine()).cancel(msg.jobId);
        return { ok: true, data: null };
      }
      case 'retry': {
        const job = jobs.get(msg.jobId);
        if (!job) return { ok: true, data: null };
        jobs.delete(job.id);
        const next = await enqueue(job.videoId, job.options, job.title);
        return { ok: true, data: next.id };
      }
      case 'clear': {
        for (const j of [...jobs.values()]) {
          if (msg.jobId ? j.id === msg.jobId : !ACTIVE.includes(j.state) && j.state !== 'queued') {
            jobs.delete(j.id);
            startRequests.delete(j.id);
          }
        }
        changed();
        return { ok: true, data: null };
      }
      case 'show': {
        const job = jobs.get(msg.jobId);
        if (job?.downloadId != null) await browser.downloads.show(job.downloadId);
        return { ok: true, data: null };
      }
      case 'getJobs':
        return { ok: true, data: jobList() };
      case 'openOptions':
        await browser.runtime.openOptionsPage();
        return { ok: true, data: null };
      default:
        return undefined;
    }
  } catch (e) {
    const friendly = (e as { friendly?: ReturnType<typeof toFriendly> }).friendly ?? toFriendly(e);
    return { ok: false, error: friendly };
  }
}
