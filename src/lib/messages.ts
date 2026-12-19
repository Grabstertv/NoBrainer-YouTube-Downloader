import { browser } from 'wxt/browser';
import type { DownloadOptions, FriendlyError, Job, VideoSummary } from './types';

/** Messages from UI (popup, page, options) to the background. */
export type UiRequest =
  | { type: 'summary'; videoId: string; fresh?: boolean }
  | { type: 'download'; videoId: string; options: DownloadOptions; title?: string }
  | { type: 'cancel'; jobId: string }
  | { type: 'retry'; jobId: string }
  | { type: 'clear'; jobId?: string }
  | { type: 'show'; jobId: string }
  | { type: 'getJobs' }
  | { type: 'openOptions' };

export type Result<T> = { ok: true; data: T } | { ok: false; error: FriendlyError };

export async function ask<T>(msg: UiRequest): Promise<Result<T>> {
  try {
    const res = (await browser.runtime.sendMessage(msg)) as Result<T> | undefined;
    if (!res) throw new Error('No response from background');
    return res;
  } catch (e) {
    return {
      ok: false,
      error: {
        code: 'UNKNOWN',
        title: 'Extension not responding',
        message: 'The extension background did not answer.',
        hint: 'Reload the page. If you just updated the extension, refresh this tab.',
        retryable: true,
        detail: String((e as Error)?.message ?? e),
      },
    };
  }
}

export const JOBS_PORT = 'nobrainer-jobs';
export type JobsPortMessage = { type: 'jobs'; jobs: Job[] };

/** Subscribes to live job updates. Reconnects if the background restarts. */
export function subscribeJobs(cb: (jobs: Job[]) => void): () => void {
  let port: ReturnType<typeof browser.runtime.connect> | null = null;
  let stopped = false;
  const connect = () => {
    if (stopped) return;
    try {
      port = browser.runtime.connect({ name: JOBS_PORT });
    } catch {
      return; // extension context invalidated (updated/reloaded)
    }
    port.onMessage.addListener((m: unknown) => {
      const msg = m as JobsPortMessage;
      if (msg?.type === 'jobs') cb(msg.jobs);
    });
    port.onDisconnect.addListener(() => {
      port = null;
      if (!stopped) setTimeout(connect, 1000);
    });
  };
  connect();
  return () => {
    stopped = true;
    port?.disconnect();
  };
}

/** Messages exchanged between background and offscreen engine (Chrome). */
export type OffscreenRequest =
  | { target: 'offscreen'; type: 'summary'; videoId: string; fresh?: boolean; settings: unknown }
  | { target: 'offscreen'; type: 'start'; req: unknown }
  | { target: 'offscreen'; type: 'cancel'; jobId: string }
  | { target: 'offscreen'; type: 'revoke'; url: string }
  | { target: 'offscreen'; type: 'ping' };

export type OffscreenEvent =
  | { target: 'background'; type: 'update'; patch: Partial<Job> & { id: string } }
  | { target: 'background'; type: 'save'; jobId: string; url: string; filename: string; saveAs: boolean };

export type { VideoSummary };
