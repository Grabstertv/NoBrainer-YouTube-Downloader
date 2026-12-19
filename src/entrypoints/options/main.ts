import { browser } from 'wxt/browser';
import { DEFAULT_SETTINGS, describeOptions, FORMAT_LABELS, getSettings, isAudioFormat, saveSettings } from '@/lib/settings';
import type { OutputFormat, Preset, Settings } from '@/lib/types';
import { h, svg } from '@/ui/dom';
import { ICONS } from '@/ui/icons';
import { PANEL_CSS } from '@/ui/styles';
import { getUpdateInfo, REPO_URL } from '@/lib/update';

const CSS = /* css */ `
html, body { margin: 0; }
body { background: var(--nb-bg); }
main.nb-root { max-width: 720px; margin: 0 auto; padding: 36px 24px 80px; font-size: 14px; min-height: 100vh; }
.o-top { display: flex; align-items: center; gap: 12px; margin-bottom: 28px; }
.o-top img { width: 40px; height: 40px; }
.o-top h1 { font-size: 20px; margin: 0; letter-spacing: -0.2px; }
.o-top p { margin: 2px 0 0; color: var(--nb-muted); font-size: 13px; }
section { margin-top: 26px; }
section > h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.8px; color: var(--nb-muted); margin: 0 0 8px; font-weight: 600; }
.o-card { background: var(--nb-surface); border-radius: 12px; padding: 4px 16px; }
.o-item { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 12px 0; border-bottom: 1px solid var(--nb-border); }
.o-item:last-child { border-bottom: 0; }
.o-item .o-text { min-width: 0; }
.o-item .o-name { font-weight: 500; }
.o-item .o-desc { color: var(--nb-muted); font-size: 12.5px; margin-top: 2px; }
.o-item .nb-select, .o-item input[type=text] { width: 230px; flex: none; }
.o-item input[type=text] { background: var(--nb-bg); border: 1px solid var(--nb-border); border-radius: 8px; padding: 7px 10px; }
.o-switch { position: relative; width: 38px; height: 22px; flex: none; }
.o-switch input { opacity: 0; width: 100%; height: 100%; margin: 0; position: absolute; cursor: pointer; z-index: 1; }
.o-switch span { position: absolute; inset: 0; border-radius: 999px; background: var(--nb-surface-2); border: 1px solid var(--nb-border); transition: background .15s; }
.o-switch span::after { content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: var(--nb-muted); transition: transform .15s, background .15s; }
.o-switch input:checked + span { background: var(--nb-bar); border-color: var(--nb-bar); }
.o-switch input:checked + span::after { transform: translateX(16px); background: #fff; }
.o-switch input:focus-visible + span { outline: 2px solid var(--nb-focus); outline-offset: 2px; }
.o-preset { display: grid; grid-template-columns: 1fr auto; gap: 10px; align-items: center; padding: 10px 0; border-bottom: 1px solid var(--nb-border); }
.o-preset:last-child { border-bottom: 0; }
.o-preset input[type=text] { width: 100%; background: transparent; border: 1px solid transparent; border-radius: 6px; padding: 4px 6px; margin-left: -7px; font-weight: 500; }
.o-preset input[type=text]:hover, .o-preset input[type=text]:focus { border-color: var(--nb-border); background: var(--nb-bg); }
.o-preset .o-desc { color: var(--nb-muted); font-size: 12px; }
.o-preset .o-btns { display: flex; gap: 2px; align-items: center; }
.o-badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--nb-text); color: var(--nb-bg); margin-right: 6px; }
.o-add { display: grid; grid-template-columns: 1.2fr 1.4fr 1fr auto; gap: 8px; padding: 12px 0; align-items: center; }
.o-add input[type=text] { background: var(--nb-bg); border: 1px solid var(--nb-border); border-radius: 8px; padding: 7px 10px; min-width: 0; }
.o-foot { margin-top: 36px; display: flex; justify-content: space-between; align-items: center; color: var(--nb-muted); font-size: 12.5px; }
.o-foot a { color: inherit; }
.o-saved { position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%); background: var(--nb-text); color: var(--nb-bg); padding: 8px 14px; border-radius: 999px; font-size: 13px; font-weight: 500; opacity: 0; transition: opacity .2s; pointer-events: none; }
.o-saved.show { opacity: 1; }
code { font: 12px ui-monospace, Consolas, monospace; background: var(--nb-surface-2); padding: 1px 5px; border-radius: 4px; }
`;

const style = document.createElement('style');
style.textContent = PANEL_CSS + CSS;
document.head.append(style);
const app = document.getElementById('app')!;
const media = matchMedia('(prefers-color-scheme: light)');
const theme = () => {
  app.dataset.theme = media.matches ? 'light' : 'dark';
  document.body.className = 'nb-root';
  document.body.dataset.theme = app.dataset.theme;
};
theme();
media.addEventListener('change', theme);

const toast = h('div.o-saved', 'Saved');
document.body.append(toast);
let toastTimer: ReturnType<typeof setTimeout>;
async function save(patch: Partial<Settings>) {
  s = await saveSettings(patch);
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 1200);
}

let s: Settings;

const sw = (checked: boolean, on: (v: boolean) => void, label: string) =>
  h('label.o-switch', h('input', { type: 'checkbox', checked, 'aria-label': label, onchange: (e: Event) => on((e.target as HTMLInputElement).checked) }), h('span'));

const item = (name: string, desc: string | Node | null, control: Node) =>
  h('div.o-item', h('div.o-text', h('div.o-name', name), desc && h('div.o-desc', desc)), control);

function select<T extends string | number>(value: T, options: [T, string][], on: (v: T) => void, label: string) {
  return h(
    'select.nb-select',
    {
      'aria-label': label,
      onchange: (e: Event) => {
        const raw = (e.target as HTMLSelectElement).value;
        on((typeof value === 'number' ? Number(raw) : raw) as T);
      },
    },
    options.map(([v, l]) => h('option', { value: String(v), selected: v === value }, l)),
  );
}

const QUALITIES: ['best' | number, string][] = [
  ['best', 'Best available'],
  [2160, '2160p (4K)'],
  [1440, '1440p'],
  [1080, '1080p'],
  [720, '720p'],
  [480, '480p'],
  [360, '360p'],
];
const FORMATS = Object.entries(FORMAT_LABELS) as [OutputFormat, string][];

function presetsCard(): HTMLElement {
  const card = h('div.o-card');
  s.presets.forEach((p, i) => {
    const isDefault = p.id === s.defaultPresetId;
    const update = (patch: Partial<Preset>) => save({ presets: s.presets.map((x) => (x.id === p.id ? { ...x, ...patch } : x)) }).then(render);
    const move = (d: number) => {
      const list = [...s.presets];
      const [it] = list.splice(i, 1);
      list.splice(i + d, 0, it);
      void save({ presets: list }).then(render);
    };
    const btn = (icon: string | Element, title: string, fn: () => void, disabled = false) =>
      h('button.nb-icon-btn', { type: 'button', title, 'aria-label': title, onclick: fn, disabled, style: disabled ? 'opacity:.3' : '' }, typeof icon === 'string' ? svg(icon) : icon);
    const rotated = (deg: number) => {
      const el = svg(ICONS.chevron);
      el.setAttribute('style', `transform:rotate(${deg}deg)`);
      return el;
    };
    card.append(
      h(
        'div.o-preset',
        h(
          'div',
          h('input', { type: 'text', value: p.name, 'aria-label': 'Preset name', onchange: (e: Event) => void update({ name: (e.target as HTMLInputElement).value.trim() || p.name }) }),
          h('div.o-desc', describeOptions(p)),
        ),
        h(
          'div.o-btns',
          isDefault
            ? h('span.o-badge', 'Default')
            : h('button.nb-link', { type: 'button', onclick: () => void save({ defaultPresetId: p.id }).then(render), style: 'margin-right:8px' }, 'Make default'),
          btn(rotated(-90), 'Move up', () => move(-1), i === 0),
          btn(rotated(90), 'Move down', () => move(1), i === s.presets.length - 1),
          btn(ICONS.close, 'Delete preset', () => void save({ presets: s.presets.filter((x) => x.id !== p.id) }).then(render), s.presets.length <= 1),
        ),
      ),
    );
  });

  // add form
  const name = h('input', { type: 'text', placeholder: 'Name', 'aria-label': 'New preset name' });
  let fmt: OutputFormat = 'mp4';
  let q: 'best' | number = 'best';
  const qSel = select<'best' | number>(q, QUALITIES, (v) => (q = v), 'New preset quality');
  const fSel = select<OutputFormat>(fmt, FORMATS, (v) => {
    fmt = v;
    qSel.disabled = isAudioFormat(v);
  }, 'New preset format');
  card.append(
    h(
      'div.o-add',
      name,
      fSel,
      qSel,
      h(
        'button.nb-secondary',
        {
          type: 'button',
          style: 'height:34px',
          onclick: () => {
            const preset: Preset = { id: `p-${Date.now().toString(36)}`, name: name.value.trim() || describeOptions({ format: fmt, quality: q }), format: fmt, quality: isAudioFormat(fmt) ? 'best' : q };
            void save({ presets: [...s.presets, preset] }).then(render);
          },
        },
        'Add',
      ),
    ),
  );
  return card;
}

const updateLink = h('a', { target: '_blank', rel: 'noopener', hidden: true });
void getUpdateInfo().then((u) => {
  if (!u) return;
  updateLink.href = u.url;
  updateLink.textContent = `· Update available: ${u.latest}`;
  updateLink.hidden = false;
});

function render() {
  const version = browser.runtime.getManifest().version;
  const isFirefox = import.meta.env.FIREFOX;
  app.replaceChildren(
    h(
      'div.o-top',
      h('img', { src: '/icon/128.png', alt: '' }),
      h('div', h('h1', 'NoBrainer YouTube Downloader'), h('p', 'Settings save automatically.')),
    ),

    h(
      'section',
      h('h2', 'Buttons'),
      h(
        'div.o-card',
        item('Download button on videos', 'Next to Like / Share under the player.', sw(s.showWatchButton, (v) => void save({ showWatchButton: v }), 'Download button on videos')),
        item('Download button on Shorts', 'In the action bar on the right.', sw(s.showShortsButton, (v) => void save({ showShortsButton: v }), 'Download button on Shorts')),
        item('Right-click menu', 'On YouTube links and pages: "Download with NoBrainer".', sw(s.contextMenu, (v) => void save({ contextMenu: v }), 'Right-click menu')),
        item(
          'Keyboard shortcut',
          h('span', 'Downloads the current video with your default preset. ', h('code', 'Alt+Shift+D')),
          isFirefox
            ? h('span', { class: 'o-desc' }, 'Change in about:addons')
            : h('button.nb-secondary', { type: 'button', style: 'height:32px', onclick: () => void browser.tabs.create({ url: 'chrome://extensions/shortcuts' }) }, 'Change'),
        ),
      ),
    ),

    h('section', h('h2', 'Quick presets'), presetsCard()),

    h(
      'section',
      h('h2', 'Saving'),
      h(
        'div.o-card',
        item(
          'File name',
          h('span', 'Use ', h('code', '{title}'), ' ', h('code', '{author}'), ' ', h('code', '{quality}'), ' ', h('code', '{id}'), ' ', h('code', '{date}')),
          h('input', { type: 'text', value: s.filenameTemplate, 'aria-label': 'File name template', onchange: (e: Event) => void save({ filenameTemplate: (e.target as HTMLInputElement).value || '{title}' }) }),
        ),
        item(
          'Subfolder',
          'Inside your Downloads folder. Leave empty for none.',
          h('input', { type: 'text', value: s.subfolder, placeholder: 'e.g. YouTube', 'aria-label': 'Subfolder', onchange: (e: Event) => void save({ subfolder: (e.target as HTMLInputElement).value.trim() }) }),
        ),
        item('Ask where to save', 'Show the Save As dialog for every download.', sw(s.askWhereToSave, (v) => void save({ askWhereToSave: v }), 'Ask where to save')),
      ),
    ),

    h(
      'section',
      h('h2', 'Quality & conversion'),
      h(
        'div.o-card',
        item(
          'Conversion quality',
          'Used when MP4 · H.264 needs converting (above 1080p YouTube only has VP9/AV1). Higher = bigger files.',
          select(s.transcodeQuality, [['high', 'High'], ['very-high', 'Very high (recommended)'], ['max', 'Maximum']], (v) => void save({ transcodeQuality: v }), 'Conversion quality'),
        ),
        item(
          'Keyframe interval',
          'For converted files. Shorter = smoother scrubbing in editors.',
          select(s.keyframeInterval, [[1, 'Every 1 s'], [2, 'Every 2 s (recommended)'], [5, 'Every 5 s (smaller)']], (v) => void save({ keyframeInterval: v }), 'Keyframe interval'),
        ),
        item('Frame-accurate clips', 'Re-encode MP4 clips so they start exactly where you set. Off = instant cut at the nearest keyframe.', sw(s.preciseTrim, (v) => void save({ preciseTrim: v }), 'Frame-accurate clips')),
        item(
          '"Original codec" prefers',
          'Which codec to keep when several exist at the same quality.',
          select(s.originalCodec, [['best', 'Best (AV1 → VP9 → H.264)'], ['vp9', 'VP9'], ['av1', 'AV1'], ['avc', 'H.264 when available']], (v) => void save({ originalCodec: v }), 'Original codec preference'),
        ),
        item('Allow HDR', 'Pick HDR streams for Original/WebM downloads. MP4 · H.264 always uses SDR.', sw(s.allowHdr, (v) => void save({ allowHdr: v }), 'Allow HDR')),
      ),
    ),

    h(
      'section',
      h('h2', 'Downloads'),
      h(
        'div.o-card',
        item('Simultaneous downloads', 'Others wait in a queue.', select(s.maxConcurrent, [[1, '1'], [2, '2'], [3, '3'], [4, '4']], (v) => void save({ maxConcurrent: v }), 'Simultaneous downloads')),
        item('Notify when done', null, sw(s.notifyOnDone, (v) => void save({ notifyOnDone: v }), 'Notify when done')),
        item('Notify on errors', null, sw(s.notifyOnError, (v) => void save({ notifyOnError: v }), 'Notify on errors')),
      ),
    ),

    h(
      'div.o-foot',
      h('span', `Version ${version} · `, h('a', { href: REPO_URL, target: '_blank', rel: 'noopener' }, 'GitHub'), ' ', updateLink),
      h(
        'button.nb-link',
        {
          type: 'button',
          onclick: async () => {
            if (!confirm('Reset all settings and presets to defaults?')) return;
            await save({ ...DEFAULT_SETTINGS });
            render();
          },
        },
        'Reset to defaults',
      ),
    ),
  );
}

void getSettings().then((loaded) => {
  s = loaded;
  render();
});
