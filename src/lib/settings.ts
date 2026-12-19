import { browser } from 'wxt/browser';
import type { DownloadOptions, OutputFormat, Preset, Settings } from './types';

export const DEFAULT_PRESETS: Preset[] = [
  { id: 'best-mp4', name: 'Best · MP4 (edit-ready)', format: 'mp4', quality: 'best' },
  { id: '1080-mp4', name: '1080p · MP4', format: 'mp4', quality: 1080 },
  { id: 'best-original', name: 'Best · Original codec', format: 'mp4-original', quality: 'best' },
  { id: 'audio-wav', name: 'Audio · WAV', format: 'wav', quality: 'best' },
  { id: 'audio-mp3', name: 'Audio · MP3', format: 'mp3', quality: 'best' },
];

export const DEFAULT_SETTINGS: Settings = {
  showWatchButton: true,
  showShortsButton: true,
  contextMenu: true,
  defaultPresetId: 'best-mp4',
  presets: DEFAULT_PRESETS,
  filenameTemplate: '{title}',
  subfolder: '',
  askWhereToSave: false,
  transcodeQuality: 'very-high',
  keyframeInterval: 2,
  preciseTrim: true,
  originalCodec: 'best',
  maxConcurrent: 2,
  notifyOnDone: true,
  notifyOnError: true,
  allowHdr: false,
};

const KEY = 'settings';

export async function getSettings(): Promise<Settings> {
  const raw = (await browser.storage.local.get(KEY))[KEY] as Partial<Settings> | undefined;
  const s = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
  if (!Array.isArray(s.presets) || s.presets.length === 0) s.presets = DEFAULT_PRESETS;
  if (!s.presets.some((p) => p.id === s.defaultPresetId)) s.defaultPresetId = s.presets[0].id;
  return s;
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await browser.storage.local.set({ [KEY]: next });
  return next;
}

export function onSettingsChanged(cb: (s: Settings) => void): () => void {
  const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area === 'local' && changes[KEY]) void getSettings().then(cb);
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

export const FORMAT_LABELS: Record<OutputFormat, string> = {
  mp4: 'MP4 · H.264 (edit-ready)',
  'mp4-original': 'MP4 · Original codec (no re-encode)',
  webm: 'WebM · VP9/AV1 + Opus',
  m4a: 'M4A · AAC audio',
  opus: 'Opus audio',
  mp3: 'MP3 audio',
  wav: 'WAV · uncompressed audio',
};

export const FORMAT_SHORT: Record<OutputFormat, string> = {
  mp4: 'MP4',
  'mp4-original': 'MP4 original',
  webm: 'WebM',
  m4a: 'M4A',
  opus: 'Opus',
  mp3: 'MP3',
  wav: 'WAV',
};

export function isAudioFormat(f: OutputFormat): boolean {
  return f === 'm4a' || f === 'opus' || f === 'mp3' || f === 'wav';
}

export function describeOptions(o: DownloadOptions): string {
  const q = isAudioFormat(o.format) ? '' : o.quality === 'best' ? 'Best' : `${o.quality}p`;
  const parts = [q, FORMAT_SHORT[o.format]].filter(Boolean);
  if (o.videoOnly && !isAudioFormat(o.format)) parts.push('no audio');
  if (o.trim) parts.push('clip');
  return parts.join(' · ');
}
