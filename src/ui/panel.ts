// The download panel: used in the toolbar popup and in the on-page popover.

import { formatBytes, formatDuration, formatTimecode, parseTimecode } from '@/lib/format';
import { ask, subscribeJobs } from '@/lib/messages';
import { getUpdateInfo } from '@/lib/update';
import { browser } from 'wxt/browser';
import {
  activeEncode,
  describeEncode,
  describeOptions,
  ENCODE_CODEC_LABELS,
  encodeCodecsFor,
  FORMAT_LABELS,
  getSettings,
  isAudioFormat,
  onSettingsChanged,
  presetOptions,
  saveSettings,
} from '@/lib/settings';
import type { DownloadOptions, EncodeCodec, EncodeOptions, FriendlyError, Job, OutputFormat, Preset, Settings, VideoSummary } from '@/lib/types';
import { h, svg } from './dom';
import { ICONS } from './icons';
import { errorCard, JobList } from './jobs';

export interface PanelOptions {
  mode: 'page' | 'popup';
  videoId: string | null;
  titleHint?: string;
  getCurrentTime?: () => Promise<number | null>;
  onClose?: () => void;
  /** Extra content shown when there is no video (popup: URL box). */
  emptyState?: () => HTMLElement;
}

const FORMATS: OutputFormat[] = ['mp4', 'mp4-original', 'webm', 'm4a', 'opus', 'mp3', 'wav'];

interface Sel {
  format: OutputFormat;
  quality: 'best' | number;
  audioTrackId?: string;
  videoOnly: boolean;
  clip: boolean;
  start: number;
  end: number;
  custom: boolean;
  enc: EncodeOptions;
}

const DEFAULT_ENC: EncodeOptions = { codec: 'avc', size: 'source', fps: 'source', bitrate: 'auto' };
const SIZES = [2160, 1440, 1080, 720, 540, 480, 360];
const FPS: [number, string][] = [
  [24000 / 1001, '23.976'],
  [24, '24'],
  [25, '25'],
  [30000 / 1001, '29.97'],
  [30, '30'],
  [50, '50'],
  [60000 / 1001, '59.94'],
  [60, '60'],
];

/** Compares encodes regardless of key order (storage hands objects back with sorted keys). */
function encodeKey(e: EncodeOptions | null): string {
  if (!e) return '';
  const size = typeof e.size === 'object' ? `${e.size.width}x${e.size.height}:${e.size.fit}` : String(e.size);
  return [e.codec, size, typeof e.fps === 'number' ? e.fps.toFixed(3) : e.fps, String(e.bitrate)].join('|');
}

// The dialog's choices for the last video, so closing it (clicking the seek bar, closing the
// toolbar popup) doesn't lose a half-set clip or custom encode.
const STATE_KEY = 'panelState';
const STATE_TTL = 12 * 3600_000;

// Which codecs this browser can encode, probed once with WebCodecs. null = can't tell.
const PROBE: Record<EncodeCodec, string> = { avc: 'avc1.640028', hevc: 'hvc1.1.6.L120.90', vp9: 'vp09.00.40.08', av1: 'av01.0.08M.08' };
let support: Promise<Partial<Record<EncodeCodec, boolean>>> | null = null;
function encodeSupport() {
  support ??= (async () => {
    const VE = (globalThis as { VideoEncoder?: typeof VideoEncoder }).VideoEncoder;
    if (!VE?.isConfigSupported) return {};
    const out: Partial<Record<EncodeCodec, boolean>> = {};
    await Promise.all(
      (Object.keys(PROBE) as EncodeCodec[]).map(async (c) => {
        out[c] = await VE.isConfigSupported({ codec: PROBE[c], width: 1920, height: 1080, bitrate: 8e6, framerate: 30 })
          .then((r) => !!r.supported)
          .catch(() => false);
      }),
    );
    return out;
  })();
  return support;
}

export class Panel {
  readonly el: HTMLElement;
  private body = h('div');
  private jobs: JobList;
  private settings!: Settings;
  private summary: VideoSummary | null = null;
  private error: FriendlyError | null = null;
  private sel: Sel = { format: 'mp4', quality: 'best', videoOnly: false, clip: false, start: 0, end: 0, custom: false, enc: { ...DEFAULT_ENC } };
  private ready = false;
  private persistTimer: ReturnType<typeof setTimeout> | undefined;
  private canEncode: Partial<Record<EncodeCodec, boolean>> = {};
  private videoId: string | null;
  private unsub: (() => void)[] = [];
  private loadToken = 0;
  private savingPreset = false;
  private lastJobs: Job[] = [];
  private flash = '';

  constructor(private o: PanelOptions) {
    this.videoId = o.videoId;
    this.jobs = new JobList(o.mode === 'page' ? (j) => j.videoId === this.videoId : () => true, o.mode === 'page' ? 'This video' : 'Downloads');
    this.el = h('div.nb-panel', this.body, this.jobs.el);
    if (o.mode === 'popup')
      void getUpdateInfo().then((u) => {
        if (u) this.el.append(h('a.nb-update', { href: u.url, target: '_blank', rel: 'noopener' }, `Update available: ${u.latest}. Get it on GitHub →`));
      });
    void this.init();
  }

  private async init() {
    this.settings = await getSettings();
    this.applyPreset(this.defaultPreset());
    await this.restore();
    this.ready = true;
    void encodeSupport().then((c) => {
      this.canEncode = c;
      if (this.sel.custom) this.render();
    });
    this.unsub.push(
      onSettingsChanged((s) => {
        this.settings = s;
        this.render();
      }),
      subscribeJobs((jobs) => {
        this.lastJobs = jobs;
        this.jobs.render(jobs);
      }),
    );
    void this.load();
  }

  destroy() {
    this.unsub.forEach((u) => u());
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.writeState();
    }
    this.el.remove();
  }

  private async restore() {
    if (!this.videoId) return;
    const st = ((await browser.storage.local.get(STATE_KEY).catch(() => ({}))) as Record<string, unknown>)[STATE_KEY] as { videoId?: string; at?: number; sel?: Partial<Sel> } | undefined;
    if (!st?.sel || st.videoId !== this.videoId || Date.now() - (st.at ?? 0) > STATE_TTL) return;
    const { audioTrackId, ...rest } = st.sel;
    Object.assign(this.sel, rest, { enc: { ...DEFAULT_ENC, ...st.sel.enc } });
    if (audioTrackId) this.sel.audioTrackId = audioTrackId;
  }

  private persist() {
    if (!this.ready || !this.videoId) return;
    clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => this.writeState(), 250);
  }

  private writeState() {
    this.persistTimer = undefined;
    if (!this.videoId) return;
    void browser.storage.local.set({ [STATE_KEY]: { videoId: this.videoId, at: Date.now(), sel: this.sel } }).catch(() => {});
  }

  setVideo(videoId: string | null, titleHint?: string) {
    if (videoId === this.videoId) return;
    this.videoId = videoId;
    this.o.titleHint = titleHint;
    this.summary = null;
    this.error = null;
    this.sel.clip = false;
    this.jobs.render(this.lastJobs);
    void this.load();
  }

  private defaultPreset(): Preset {
    return this.settings.presets.find((p) => p.id === this.settings.defaultPresetId) ?? this.settings.presets[0];
  }

  private applyPreset(p: Preset) {
    this.sel.format = p.format;
    this.sel.quality = p.quality;
    this.sel.videoOnly = !!p.videoOnly;
    this.sel.custom = !!p.encode && encodeCodecsFor(p.format).length > 0;
    if (p.encode) this.sel.enc = structuredClone(p.encode);
  }

  /** Custom encode is on and the format allows it. */
  private customActive(): boolean {
    return this.sel.custom && encodeCodecsFor(this.sel.format).length > 0;
  }

  private async load(fresh = false) {
    const token = ++this.loadToken;
    this.render();
    if (!this.videoId) return;
    const res = await ask<VideoSummary>({ type: 'summary', videoId: this.videoId, fresh });
    if (token !== this.loadToken) return;
    if (res.ok) {
      this.summary = res.data;
      this.error = null;
      if (!this.sel.end || this.sel.end > res.data.durationSec) this.sel.end = res.data.durationSec;
    } else {
      this.error = res.error;
    }
    this.render();
  }

  // ---------------------------------------------------------------- render

  private render() {
    if (!this.settings) return;
    this.persist();
    const kids: (HTMLElement | false)[] = [];
    if (!this.videoId) {
      kids.push(this.header(null));
      kids.push(this.o.emptyState?.() ?? h('div.nb-empty', 'Open a YouTube video or Short to download it.'));
      this.body.replaceChildren(...kids.filter(Boolean as unknown as (x: unknown) => x is HTMLElement));
      return;
    }
    kids.push(this.header(this.summary));
    if (this.error) {
      kids.push(
        h(
          'div',
          { style: 'margin-top:12px' },
          errorCard(this.error, this.error.retryable ? [{ label: 'Try again', icon: ICONS.retry, onClick: () => void this.load(true) }] : []),
        ),
      );
    } else if (!this.summary) {
      kids.push(h('div.nb-loading', h('div.nb-skel'), h('div.nb-skel'), h('div.nb-skel', { style: 'height:40px' })));
    } else {
      kids.push(this.presetChips(), this.form());
    }
    this.body.replaceChildren(...(kids.filter(Boolean) as HTMLElement[]));
  }

  private header(s: VideoSummary | null): HTMLElement {
    const thumb = this.videoId ? h('img.nb-thumb', { src: s?.thumbnail ?? `https://i.ytimg.com/vi/${this.videoId}/mqdefault.jpg`, alt: '' }) : null;
    const title = s?.title ?? this.o.titleHint ?? (this.videoId ? 'Loading…' : 'NoBrainer Downloader');
    const sub = s ? [s.author, formatDuration(s.durationSec)].filter(Boolean).join(' · ') : this.videoId ? '' : 'YouTube downloads, no extra software';
    return h(
      'div.nb-head',
      thumb,
      h('div.nb-titles', h('div.nb-title', { title }, title), sub && h('div.nb-sub', sub)),
      h('button.nb-icon-btn', { type: 'button', title: 'Settings', 'aria-label': 'Settings', onclick: () => void ask({ type: 'openOptions' }) }, svg(ICONS.gear)),
      this.o.onClose && h('button.nb-icon-btn', { type: 'button', title: 'Close', 'aria-label': 'Close', onclick: () => this.o.onClose?.() }, svg(ICONS.close)),
    );
  }

  private matchesPreset(p: Preset): boolean {
    const mine = activeEncode(this.options());
    const theirs = activeEncode(presetOptions(p));
    if (encodeKey(mine) !== encodeKey(theirs)) return false;
    return p.format === this.sel.format && (isAudioFormat(p.format) || !!mine || p.quality === this.sel.quality) && !!p.videoOnly === this.sel.videoOnly;
  }

  private presetChips(): HTMLElement {
    return h(
      'div.nb-presets',
      { role: 'toolbar', 'aria-label': 'Quick presets' },
      this.settings.presets.map((p) =>
        h(
          'button.nb-chip',
          {
            type: 'button',
            'aria-pressed': String(this.matchesPreset(p)),
            title: describeOptions(p),
            onclick: () => {
              this.applyPreset(p);
              this.render();
            },
          },
          p.name,
        ),
      ),
    );
  }

  private form(): HTMLElement {
    const s = this.summary!;
    const audio = isAudioFormat(this.sel.format);

    const formatSel = h(
      'select.nb-select',
      {
        'aria-label': 'Format',
        onchange: (e: Event) => {
          this.sel.format = (e.target as HTMLSelectElement).value as OutputFormat;
          this.render();
        },
      },
      h(
        'optgroup',
        { label: 'Video' },
        FORMATS.filter((f) => !isAudioFormat(f)).map((f) =>
          h('option', { value: f, selected: f === this.sel.format }, this.customActive() && f === 'mp4' ? 'MP4 · custom encode' : this.customActive() && f === 'webm' ? 'WebM · custom encode' : FORMAT_LABELS[f]),
        ),
      ),
      h('optgroup', { label: 'Audio only' }, FORMATS.filter(isAudioFormat).map((f) => h('option', { value: f, selected: f === this.sel.format }, FORMAT_LABELS[f]))),
    );

    // One entry per height (highest fps wins), sizes depend on the chosen format.
    const heights = new Map<number, (typeof s.qualities)[number]>();
    for (const q of s.qualities) if (!heights.has(q.height)) heights.set(q.height, q);
    const shownQuality = this.effectiveQuality();
    const qualitySel = h(
      'select.nb-select',
      {
        'aria-label': 'Quality',
        onchange: (e: Event) => {
          const v = (e.target as HTMLSelectElement).value;
          this.sel.quality = v === 'best' ? 'best' : Number(v);
          this.render();
        },
      },
      h('option', { value: 'best', selected: shownQuality === 'best' }, `Best available (${s.qualities[0]?.label ?? '?'})`),
      [...heights.values()].map((q) => {
        const size = this.sel.format === 'mp4' ? q.sizeMp4 : q.sizeOriginal;
        const conv = this.sel.format === 'mp4' && q.needsTranscodeForMp4 ? ' · converts' : '';
        return h('option', { value: q.height, selected: shownQuality === q.height }, `${q.label}${size ? ` · ${formatBytes(this.sel.videoOnly ? size - (s.audioSize ?? 0) : size)}` : ''}${conv}`);
      }),
    );

    const custom = this.customActive();
    const rows: (HTMLElement | false)[] = [
      h('div.nb-row', h('span.nb-label', 'Format'), formatSel),
      !audio && !custom && h('div.nb-row', h('span.nb-label', 'Quality'), qualitySel),
    ];
    if (s.audioTracks.length > 1 && !(this.sel.videoOnly && !audio)) {
      rows.push(
        h(
          'div.nb-row',
          h('span.nb-label', 'Audio'),
          h(
            'select.nb-select',
            {
              'aria-label': 'Audio language',
              onchange: (e: Event) => {
                this.sel.audioTrackId = (e.target as HTMLSelectElement).value || undefined;
              },
            },
            s.audioTracks.map((t) => h('option', { value: t.id, selected: this.sel.audioTrackId ? t.id === this.sel.audioTrackId : t.isDefault }, t.name + (t.isDefault && !/original/i.test(t.name) ? ' (original)' : ''))),
          ),
        ),
      );
    }

    const checks = h('div.nb-checks');
    if (!audio)
      checks.append(
        this.check('No audio', this.sel.videoOnly, (v) => {
          this.sel.videoOnly = v;
          this.render();
        }),
      );
    if (encodeCodecsFor(this.sel.format).length)
      checks.append(
        this.check('Custom encode', this.sel.custom, (v) => {
          this.sel.custom = v;
          this.render();
        }),
      );
    checks.append(
      this.check('Clip a part', this.sel.clip, (v) => {
        this.sel.clip = v;
        this.render();
      }),
    );
    rows.push(checks);
    if (custom) rows.push(this.customBox());
    if (this.sel.clip) rows.push(this.clipBox());
    rows.push(h('div.nb-info', this.infoLine()));
    rows.push(this.actions());
    return h('div.nb-form', rows.filter(Boolean) as HTMLElement[]);
  }

  private effectiveQuality(): 'best' | number {
    const q = this.sel.quality;
    if (q === 'best' || !this.summary) return 'best';
    const hs = [...new Set(this.summary.qualities.map((x) => x.height))].sort((a, b) => b - a);
    if (hs[0] !== undefined && q >= hs[0]) return 'best';
    return hs.find((x) => x <= q) ?? hs[hs.length - 1] ?? 'best';
  }

  private check(label: string, checked: boolean, on: (v: boolean) => void): HTMLElement {
    return h('label.nb-check', h('input', { type: 'checkbox', checked, onchange: (e: Event) => on((e.target as HTMLInputElement).checked) }), label);
  }

  private customBox(): HTMLElement {
    const e = this.sel.enc;
    const codecs = encodeCodecsFor(this.sel.format);
    if (!codecs.includes(e.codec)) e.codec = codecs[0];
    const changed = () => this.render();
    const num = (label: string, value: number | '', on: (v: number | null) => void, o: { min: number; max: number; step?: string; placeholder?: string }) =>
      h('input.nb-time', {
        type: 'number',
        min: o.min,
        max: o.max,
        step: o.step ?? '1',
        value: value === '' ? '' : String(value),
        placeholder: o.placeholder ?? '',
        'aria-label': label,
        onchange: (ev: Event) => {
          const el = ev.target as HTMLInputElement;
          const v = el.value.trim() === '' ? null : Number(el.value);
          const ok = v === null || (isFinite(v) && v >= o.min && v <= o.max);
          el.setAttribute('aria-invalid', String(!ok));
          if (ok) on(v);
        },
      });
    const select = (label: string, options: [string, string, boolean?][], selected: string, on: (v: string) => void) =>
      h(
        'select.nb-select',
        { 'aria-label': label, onchange: (ev: Event) => on((ev.target as HTMLSelectElement).value) },
        options.map(([v, t, disabled]) => h('option', { value: v, selected: v === selected, disabled: !!disabled && v !== selected }, t)),
      );

    const codecSel = select(
      'Video codec',
      codecs.map((c) => [c, ENCODE_CODEC_LABELS[c] + (c === 'avc' ? ' (works everywhere)' : '') + (this.canEncode[c] === false ? ' · not supported here' : ''), this.canEncode[c] === false]),
      e.codec,
      (v) => ((e.codec = v as EncodeCodec), changed()),
    );

    const sizeKey = e.size === 'source' ? 'source' : typeof e.size === 'number' ? (SIZES.includes(e.size) && !this.customHeight ? String(e.size) : 'short') : 'box';
    const sizeSel = select(
      'Resolution',
      [['source', 'Same as source'], ...SIZES.map((x): [string, string] => [String(x), `${x}p`]), ['short', 'Custom height…'], ['box', 'Custom width × height…']],
      sizeKey,
      (v) => {
        const cur = typeof e.size === 'number' ? e.size : 1080;
        if (v === 'source') e.size = 'source';
        else if (v === 'short') e.size = cur;
        else if (v === 'box') e.size = typeof e.size === 'object' ? e.size : { width: 1920, height: 1080, fit: 'contain' };
        else e.size = Number(v);
        this.customHeight = v === 'short';
        changed();
      },
    );
    const rows: HTMLElement[] = [h('div.nb-row', h('span.nb-label', 'Codec'), codecSel), h('div.nb-row', h('span.nb-label', 'Size'), sizeSel)];
    if (sizeKey === 'short' && typeof e.size === 'number')
      rows.push(
        h(
          'div.nb-row',
          h('span'),
          h(
            'div.nb-inline',
            num('Height (short side) in pixels', e.size, (v) => v && ((e.size = Math.round(v)), changed()), { min: 16, max: 4320 }),
            h('span.nb-unit', 'p (short side, keeps shape)'),
          ),
        ),
      );
    if (typeof e.size === 'object') {
      const box = e.size;
      rows.push(
        h(
          'div.nb-row',
          h('span'),
          h(
            'div.nb-inline',
            num('Width in pixels', box.width, (v) => v && ((box.width = Math.round(v)), changed()), { min: 16, max: 7680 }),
            h('span.nb-unit', '×'),
            num('Height in pixels', box.height, (v) => v && ((box.height = Math.round(v)), changed()), { min: 16, max: 7680 }),
          ),
        ),
        h(
          'div.nb-row',
          h('span.nb-label', 'Fit'),
          select(
            'How the picture fits the size',
            [
              ['contain', 'Fit inside (black bars)'],
              ['cover', 'Fill and crop'],
              ['fill', 'Stretch'],
            ],
            box.fit,
            (v) => ((box.fit = v as typeof box.fit), changed()),
          ),
        ),
      );
    }

    const fpsMatch = e.fps === 'source' ? 'source' : this.customFps ? 'custom' : FPS.find(([v]) => Math.abs(v - (e.fps as number)) < 0.001)?.[1] ?? 'custom';
    rows.push(
      h(
        'div.nb-row',
        h('span.nb-label', 'Frame rate'),
        select(
          'Frame rate',
          [['source', 'Same as source'], ...FPS.map(([, t]): [string, string] => [t, `${t} fps`]), ['custom', 'Custom…']],
          fpsMatch,
          (v) => {
            if (v === 'source') e.fps = 'source';
            else if (v === 'custom') e.fps = typeof e.fps === 'number' ? e.fps : 30;
            else e.fps = FPS.find(([, t]) => t === v)![0];
            this.customFps = v === 'custom';
            changed();
          },
        ),
      ),
    );
    if (typeof e.fps === 'number' && (fpsMatch === 'custom' || this.customFps))
      rows.push(
        h(
          'div.nb-row',
          h('span'),
          h('div.nb-inline', num('Custom frame rate', +e.fps.toFixed(3), (v) => v && ((e.fps = v), changed()), { min: 1, max: 240, step: 'any' }), h('span.nb-unit', 'fps')),
        ),
      );
    rows.push(
      h(
        'div.nb-row',
        h('span.nb-label', 'Bitrate'),
        h(
          'div.nb-inline',
          num('Video bitrate in Mbps, empty for automatic', e.bitrate === 'auto' ? '' : e.bitrate, (v) => ((e.bitrate = v ?? 'auto'), changed()), {
            min: 0.1,
            max: 500,
            step: 'any',
            placeholder: 'Auto',
          }),
          h('span.nb-unit', 'Mbps · empty = auto'),
        ),
      ),
    );
    rows.push(h('div.nb-clip-note', 'Always re-encodes. Downloads the smallest source that covers the size, so nothing is upscaled unless you ask for it.'));
    return h('div.nb-clip.nb-custom', rows);
  }

  private customFps = false;
  private customHeight = false;

  private clipBox(): HTMLElement {
    const dur = this.summary?.durationSec ?? 0;
    const mk = (which: 'start' | 'end') => {
      const input = h('input.nb-time', {
        type: 'text',
        inputmode: 'decimal',
        value: formatTimecode(this.sel[which]),
        'aria-label': which === 'start' ? 'Clip start' : 'Clip end',
        placeholder: 'm:ss',
        onchange: (e: Event) => {
          const el = e.target as HTMLInputElement;
          const v = parseTimecode(el.value);
          const ok = isFinite(v) && v >= 0 && v <= dur + 0.5;
          el.setAttribute('aria-invalid', String(!ok));
          if (ok) {
            this.sel[which] = Math.min(v, dur);
            this.refreshInfo();
          }
        },
      });
      const now = this.o.getCurrentTime
        ? h(
            'button.nb-small-btn',
            {
              type: 'button',
              title: 'Use the current playback position',
              onclick: async () => {
                const t = await this.o.getCurrentTime!();
                if (t == null) return;
                this.sel[which] = Math.min(t, dur);
                input.value = formatTimecode(this.sel[which]);
                input.setAttribute('aria-invalid', 'false');
                this.refreshInfo();
              },
            },
            svg(ICONS.pin),
            'Now',
          )
        : h('span');
      return h('div.nb-clip-row', h('span.nb-label', which === 'start' ? 'From' : 'To'), input, now);
    };
    const precise = this.settings.preciseTrim && this.sel.format === 'mp4';
    return h(
      'div.nb-clip',
      mk('start'),
      mk('end'),
      h(
        'div.nb-clip-note',
        isAudioFormat(this.sel.format)
          ? 'Only the selected part is downloaded.'
          : precise
            ? 'Frame-accurate cut (the clip is re-encoded). Only the selected part is downloaded.'
            : 'Cuts at the nearest keyframe (no re-encode), may start slightly early.',
      ),
    );
  }

  private infoEl: HTMLElement | null = null;
  private refreshInfo() {
    this.persist();
    const el = this.body.querySelector('.nb-info');
    if (el) el.replaceChildren(...this.infoLine());
  }

  private infoLine(): (Node | string)[] {
    const s = this.summary!;
    const f = this.sel.format;
    const out: (Node | string)[] = [];
    if (this.flash) return [h('b', this.flash)];
    if (this.sel.clip) {
      const len = this.sel.end - this.sel.start;
      if (len <= 0) return [h('span.nb-warn', 'Clip end must be after the start.')];
      out.push(`Clip ${formatTimecode(this.sel.start)} → ${formatTimecode(this.sel.end)} (${formatDuration(len)}). `);
    }
    const enc = activeEncode(this.options());
    if (enc) {
      out.push(h('b', `Custom: ${describeEncode(enc)}${this.sel.videoOnly ? '' : f === 'webm' ? ' + Opus' : ' + AAC'}`), ` · re-encoded`);
      if (enc.codec !== 'avc' && f === 'mp4') out.push('. Older editors may need H.264.');
      return out;
    }
    if (isAudioFormat(f)) {
      const note = { m4a: 'Original AAC, no re-encode.', opus: 'Original Opus, no re-encode.', mp3: 'Encoded to 320 kbps MP3.', wav: '16-bit PCM, ready for any editor.' }[f as 'm4a'];
      out.push(note);
      return out;
    }
    const eq = this.effectiveQuality();
    const q = eq === 'best' ? s.qualities[0] : s.qualities.find((x) => x.height === eq);
    if (!q) return out;
    const size = f === 'mp4' ? q.sizeMp4 : q.sizeOriginal;
    const sizeTxt = size && !this.sel.clip ? ` · ~${formatBytes(this.sel.videoOnly ? size - (s.audioSize ?? 0) : size)}` : '';
    if (f === 'mp4') {
      if (q.needsTranscodeForMp4) out.push(h('span.nb-warn', `${q.label}: YouTube has no H.264 here. Converts ${q.mp4Codec} → H.264 at full quality (slower).`), sizeTxt ? ` Source${sizeTxt}` : '');
      else out.push(h('b', `${q.label} H.264${this.sel.videoOnly ? '' : ' + AAC'}`), ` · no conversion${sizeTxt}`);
    } else if (f === 'mp4-original') {
      out.push(h('b', `${q.label} ${q.origCodec}${this.sel.videoOnly ? '' : ' + AAC'}`), ` in MP4 · untouched${sizeTxt}`);
      if (q.origCodec !== 'H.264') out.push('. Some editors need H.264, use MP4 · H.264 for those.');
    } else if (f === 'webm') {
      out.push(h('b', `${q.label} VP9/AV1${this.sel.videoOnly ? '' : ' + Opus'}`), ` · untouched${sizeTxt}`);
    }
    return out;
  }

  private actions(): HTMLElement {
    const invalid = this.sel.clip && this.sel.end - this.sel.start <= 0;
    if (this.savingPreset) {
      const input = h('input', { type: 'text', value: describeOptions({ ...this.options(), trim: null }), 'aria-label': 'Preset name', maxlength: 60 });
      const save = async () => {
        const name = input.value.trim();
        if (!name) return;
        const opts = this.options();
        const preset: Preset = { id: `p-${Date.now().toString(36)}`, name, format: opts.format, quality: opts.quality, videoOnly: opts.videoOnly };
        if (opts.encode) preset.encode = structuredClone(opts.encode);
        await saveSettings({ presets: [...this.settings.presets, preset] });
        this.savingPreset = false;
        this.render();
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') void save();
        if (e.key === 'Escape') {
          this.savingPreset = false;
          this.render();
        }
      });
      queueMicrotask(() => input.select());
      return h(
        'div.nb-save-preset',
        input,
        h('button.nb-secondary', { type: 'button', onclick: save }, 'Save'),
        h('button.nb-secondary', { type: 'button', onclick: () => ((this.savingPreset = false), this.render()) }, 'Cancel'),
      );
    }
    const isPreset = this.settings.presets.some((p) => this.matchesPreset(p));
    return h(
      'div.nb-actions',
      h('button.nb-primary', { type: 'button', disabled: invalid, onclick: () => void this.download() }, svg(ICONS.download), this.sel.clip ? 'Download clip' : 'Download'),
      !isPreset &&
        h(
          'button.nb-secondary',
          { type: 'button', title: 'Save these settings as a quick preset', onclick: () => ((this.savingPreset = true), this.render()) },
          svg(ICONS.star),
          'Save',
        ),
    );
  }

  private options(): DownloadOptions {
    const audio = isAudioFormat(this.sel.format);
    return {
      format: this.sel.format,
      quality: audio ? 'best' : this.sel.quality,
      videoOnly: !audio && this.sel.videoOnly,
      audioTrackId: this.sel.audioTrackId,
      trim: this.sel.clip ? { start: this.sel.start, end: this.sel.end } : null,
      encode: this.customActive() ? activeEncode({ format: this.sel.format, quality: 'best', encode: this.sel.enc }) : null,
    };
  }

  private async download() {
    if (!this.videoId) return;
    const res = await ask<string>({ type: 'download', videoId: this.videoId, options: this.options(), title: this.summary?.title });
    if (!res.ok) {
      this.error = res.error;
      this.render();
      return;
    }
    this.flash = 'Added. Progress shows below.';
    this.refreshInfo();
    setTimeout(() => {
      this.flash = '';
      this.refreshInfo();
    }, 2500);
  }
}
