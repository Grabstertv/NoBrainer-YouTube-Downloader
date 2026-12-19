// The download panel: used in the toolbar popup and in the on-page popover.

import { formatBytes, formatDuration, formatTimecode, parseTimecode } from '@/lib/format';
import { ask, subscribeJobs } from '@/lib/messages';
import { getUpdateInfo } from '@/lib/update';
import { describeOptions, FORMAT_LABELS, getSettings, isAudioFormat, onSettingsChanged, saveSettings } from '@/lib/settings';
import type { DownloadOptions, FriendlyError, Job, OutputFormat, Preset, Settings, VideoSummary } from '@/lib/types';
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
}

export class Panel {
  readonly el: HTMLElement;
  private body = h('div');
  private jobs: JobList;
  private settings!: Settings;
  private summary: VideoSummary | null = null;
  private error: FriendlyError | null = null;
  private sel: Sel = { format: 'mp4', quality: 'best', videoOnly: false, clip: false, start: 0, end: 0 };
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
    this.el.remove();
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
    return p.format === this.sel.format && (isAudioFormat(p.format) || p.quality === this.sel.quality) && !!p.videoOnly === this.sel.videoOnly;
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
      h('optgroup', { label: 'Video' }, FORMATS.filter((f) => !isAudioFormat(f)).map((f) => h('option', { value: f, selected: f === this.sel.format }, FORMAT_LABELS[f]))),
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

    const rows: (HTMLElement | false)[] = [
      h('div.nb-row', h('span.nb-label', 'Format'), formatSel),
      !audio && h('div.nb-row', h('span.nb-label', 'Quality'), qualitySel),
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
    checks.append(
      this.check('Clip a part', this.sel.clip, (v) => {
        this.sel.clip = v;
        this.render();
      }),
    );
    rows.push(checks);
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
      const input = h('input', { type: 'text', value: describeOptions(this.options()), 'aria-label': 'Preset name', maxlength: 40 });
      const save = async () => {
        const name = input.value.trim();
        if (!name) return;
        const opts = this.options();
        const preset: Preset = { id: `p-${Date.now().toString(36)}`, name, format: opts.format, quality: opts.quality, videoOnly: opts.videoOnly };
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
