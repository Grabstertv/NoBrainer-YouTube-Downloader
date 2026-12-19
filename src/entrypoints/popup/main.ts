import { browser } from 'wxt/browser';
import { parseVideoId } from '@/lib/url';
import { h } from '@/ui/dom';
import { Panel } from '@/ui/panel';
import { PANEL_CSS } from '@/ui/styles';

const style = document.createElement('style');
style.textContent = PANEL_CSS;
document.head.append(style);

const app = document.getElementById('app')!;
const media = matchMedia('(prefers-color-scheme: light)');
const setTheme = () => (app.dataset.theme = media.matches ? 'light' : 'dark');
setTheme();
media.addEventListener('change', setTheme);
document.body.style.background = 'var(--nb-bg)';
document.documentElement.classList.add('nb-root');
document.documentElement.dataset.theme = app.dataset.theme;

async function main() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const videoId = parseVideoId(tab?.url);
  const onYouTube = !!tab?.url && /^https?:\/\/(www\.|m\.)?youtube\.com\//.test(tab.url);

  let panel: Panel;
  const emptyState = () => {
    const input = h('input.nb-time', { type: 'url', placeholder: 'Paste a YouTube link…', 'aria-label': 'YouTube link', style: 'padding:9px 10px' });
    const msg = h('div.nb-info', { style: 'margin-top:6px' });
    const go = () => {
      const id = parseVideoId(input.value);
      if (!id) {
        msg.textContent = "That doesn't look like a YouTube video link.";
        input.setAttribute('aria-invalid', 'true');
        return;
      }
      panel.setVideo(id);
    };
    input.addEventListener('keydown', (e) => e.key === 'Enter' && go());
    input.addEventListener('paste', () => setTimeout(go, 0));
    queueMicrotask(() => input.focus());
    return h(
      'div',
      { style: 'margin-top:12px' },
      h('div', { style: 'display:flex;gap:6px' }, input, h('button.nb-secondary', { type: 'button', onclick: go }, 'Go')),
      msg,
    );
  };

  panel = new Panel({
    mode: 'popup',
    videoId,
    titleHint: tab?.title?.replace(/ - YouTube$/, ''),
    emptyState,
    getCurrentTime:
      onYouTube && tab?.id != null
        ? async () => {
            try {
              const r = (await browser.tabs.sendMessage(tab.id!, { type: 'nb:currentTime' })) as { time: number | null } | undefined;
              return r?.time ?? null;
            } catch {
              return null;
            }
          }
        : undefined,
  });
  app.append(panel.el);
}

void main();
