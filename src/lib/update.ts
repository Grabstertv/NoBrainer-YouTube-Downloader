// Sideloaded extensions don't auto-update, so tell the user when GitHub has a newer release.
import { browser } from 'wxt/browser';

export const REPO_URL = 'https://github.com/Grabstertv/NoBrainer-YouTube-Downloader';
const API = 'https://api.github.com/repos/Grabstertv/NoBrainer-YouTube-Downloader/releases/latest';
const KEY = 'updateInfo';

export interface UpdateInfo {
  latest: string;
  url: string;
  checkedAt: number;
  available: boolean;
}

function newer(a: string, b: string): boolean {
  const pa = a.replace(/^v/, '').split('.').map(Number);
  const pb = b.replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

export async function checkForUpdate(force = false): Promise<void> {
  const prev = (await browser.storage.local.get(KEY))[KEY] as UpdateInfo | undefined;
  if (!force && prev && Date.now() - prev.checkedAt < 12 * 60 * 60_000) return;
  try {
    const res = await fetch(API, { credentials: 'omit', headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) return;
    const json = (await res.json()) as { tag_name?: string; html_url?: string };
    if (!json.tag_name) return;
    const current = browser.runtime.getManifest().version;
    const info: UpdateInfo = { latest: json.tag_name, url: json.html_url ?? `${REPO_URL}/releases/latest`, checkedAt: Date.now(), available: newer(json.tag_name, current) };
    await browser.storage.local.set({ [KEY]: info });
  } catch {
    /* offline: try next time */
  }
}

export async function getUpdateInfo(): Promise<UpdateInfo | null> {
  const info = (await browser.storage.local.get(KEY))[KEY] as UpdateInfo | undefined;
  if (!info?.available) return null;
  // Ignore stale info after the user updated.
  return newer(info.latest, browser.runtime.getManifest().version) ? info : null;
}
