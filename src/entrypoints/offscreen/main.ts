// Chrome offscreen document: hosts the download engine.
import { browser } from 'wxt/browser';
import { Engine } from '@/lib/engine/engine';
import { toFriendly } from '@/lib/errors';
import type { OffscreenRequest } from '@/lib/messages';
import type { Settings } from '@/lib/types';

const engine = new Engine({
  update: (patch) => {
    browser.runtime.sendMessage({ target: 'background', type: 'update', patch }).catch(() => {});
  },
  save: async (jobId, blob, filename, saveAs) => {
    const url = URL.createObjectURL(blob);
    const res = (await browser.runtime.sendMessage({ target: 'background', type: 'save', jobId, url, filename, saveAs })) as
      | { ok: true; data: number }
      | { ok: false; error: { message: string; detail?: string } };
    if (!res?.ok) {
      URL.revokeObjectURL(url);
      throw new Error(res?.error?.detail ?? res?.error?.message ?? 'save failed');
    }
    return res.data;
  },
});

browser.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse: (r: unknown) => void) => {
  const msg = raw as OffscreenRequest;
  if (msg?.target !== 'offscreen') return false;
  const run = async () => {
    switch (msg.type) {
      case 'summary':
        return { ok: true, data: await (msg.fresh ? engine.info(msg.videoId, true).then(() => engine.summary(msg.videoId, msg.settings as Settings)) : engine.summary(msg.videoId, msg.settings as Settings)) };
      case 'start':
        void engine.start(msg.req as Parameters<Engine['start']>[0]);
        return { ok: true, data: null };
      case 'cancel':
        engine.cancel(msg.jobId);
        return { ok: true, data: null };
      case 'revoke':
        URL.revokeObjectURL(msg.url);
        return { ok: true, data: null };
      case 'ping':
        return { ok: true, data: engine.activeCount };
    }
  };
  run().then(sendResponse, (e) => sendResponse({ ok: false, error: toFriendly(e) }));
  return true;
});
