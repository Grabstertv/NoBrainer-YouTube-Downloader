// Adds the Download button to YouTube watch pages and Shorts, and hosts the
// in-page download panel. All UI lives in shadow roots so YouTube's CSS can't
// break it (and ours can't break YouTube).

import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { subscribeJobs } from '@/lib/messages';
import { getSettings, onSettingsChanged } from '@/lib/settings';
import type { Job, Settings } from '@/lib/types';
import { parseVideoId } from '@/lib/url';
import { svg } from '@/ui/dom';
import { ICONS } from '@/ui/icons';
import { Panel } from '@/ui/panel';
import { BUTTON_CSS, PANEL_CSS, POPOVER_CSS } from '@/ui/styles';

const ACTIVE = new Set(['queued', 'extracting', 'downloading', 'processing', 'saving']);
const PLAYER = '#movie_player, .html5-video-player, ytd-player, #shorts-player, ytd-reel-video-renderer, ytd-shorts-player-controls, .ytp-progress-bar-container';

export default defineContentScript({
  matches: ['*://www.youtube.com/*', '*://m.youtube.com/*'],
  runAt: 'document_idle',
  async main(ctx) {
    let settings: Settings = await getSettings();
    let jobs: Job[] = [];

    // ------------------------------------------------------------ helpers
    const currentVideoId = () => parseVideoId(location.href);
    const isShorts = () => location.pathname.startsWith('/shorts/');
    const isWatch = () => location.pathname === '/watch';
    const dark = () => document.documentElement.hasAttribute('dark');
    const videoEl = (): HTMLVideoElement | null =>
      (isShorts()
        ? document.querySelector<HTMLVideoElement>('ytd-reel-video-renderer[is-active] video, #shorts-player video')
        : document.querySelector<HTMLVideoElement>('#movie_player video.html5-main-video')) ?? document.querySelector('video');
    const pageTitle = () =>
      document.querySelector<HTMLElement>('ytd-watch-metadata h1')?.innerText?.trim() || document.title.replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, '');

    // ------------------------------------------------------------ buttons
    function makeButton(kind: 'pill' | 'short'): { host: HTMLElement; btn: HTMLButtonElement } {
      const host = document.createElement('span');
      host.className = `nobrainer-btn nobrainer-${kind}`;
      host.style.cssText = kind === 'pill' ? 'display:inline-flex;margin-left:8px;flex:none' : 'display:flex;justify-content:center;margin:0 0 16px';
      const root = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = BUTTON_CSS;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.title = 'Download with NoBrainer';
      btn.setAttribute('aria-label', 'Download this video');
      if (kind === 'pill') {
        const icon = document.createElement('span');
        icon.className = 'dot';
        icon.style.display = 'inline-flex';
        icon.append(svg(ICONS.download));
        btn.className = 'pill';
        btn.append(icon, 'Download');
      } else {
        const circle = document.createElement('span');
        circle.className = 'circle dot';
        circle.append(svg(ICONS.download));
        btn.className = 'short';
        btn.append(circle, 'Download');
      }
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggle(host, kind);
      });
      root.append(style, btn);
      return { host, btn };
    }

    const watch = makeButton('pill');
    const shorts = makeButton('short');

    function placeWatchButton() {
      if (!settings.showWatchButton || !isWatch()) return void watch.host.remove();
      const row = document.querySelector('ytd-watch-metadata #top-level-buttons-computed') ?? document.querySelector('#top-level-buttons-computed');
      if (!row) return;
      if (watch.host.parentElement !== row || row.lastElementChild !== watch.host) row.append(watch.host);
    }

    function placeShortsButton() {
      if (!settings.showShortsButton || !isShorts()) return void shorts.host.remove();
      const active = document.querySelector('ytd-reel-video-renderer[is-active]') ?? document;
      const bar = active.querySelector('reel-action-bar-view-model') ?? active.querySelector('#actions.ytd-reel-player-overlay-renderer') ?? active.querySelector('ytd-reel-player-overlay-renderer #actions');
      if (!bar) return;
      if (shorts.host.parentElement === bar) return;
      // Put it right after the Share button when we can find it, else near the end.
      const share = bar.querySelector('#share-button, [aria-label*="Share" i], share-button-view-model');
      let anchor: Element | null = share;
      while (anchor && anchor.parentElement !== bar) anchor = anchor.parentElement;
      if (anchor) anchor.after(shorts.host);
      else bar.append(shorts.host);
    }

    function updateBusy() {
      const id = currentVideoId();
      const busy = !!id && jobs.some((j) => j.videoId === id && ACTIVE.has(j.state));
      watch.btn.classList.toggle('busy', busy);
      shorts.btn.classList.toggle('busy', busy);
    }

    // ------------------------------------------------------------ popover
    let pop: {
      host: HTMLElement;
      wrap: HTMLElement;
      panel: Panel;
      anchor: HTMLElement;
      kind: 'pill' | 'short';
      /** set once the user drags the popover: it stays where they put it */
      moved?: { left: number; top: number };
    } | null = null;

    function toggle(anchor: HTMLElement, kind: 'pill' | 'short') {
      if (pop && pop.anchor === anchor) return close();
      close();
      const host = document.createElement('span');
      host.className = 'nobrainer-popover';
      const root = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = PANEL_CSS + POPOVER_CSS;
      const wrap = document.createElement('div');
      wrap.className = 'nb-pop nb-root';
      wrap.dataset.theme = dark() ? 'dark' : 'light';
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-label', 'Download video');
      const panel = new Panel({
        mode: 'page',
        videoId: currentVideoId(),
        titleHint: pageTitle(),
        getCurrentTime: async () => videoEl()?.currentTime ?? null,
        onClose: close,
      });
      wrap.append(panel.el);
      root.append(style, wrap);
      // Keep YouTube's keyboard shortcuts (space, k, f, …) from firing while typing in the panel.
      for (const ev of ['keydown', 'keyup', 'keypress'] as const) wrap.addEventListener(ev, (e) => e.stopPropagation());
      document.body.append(host);
      pop = { host, wrap, panel, anchor, kind };
      enableDrag(wrap);
      position();
    }

    // Drag the popover by its header, e.g. off the seek bar while picking clip points.
    function enableDrag(wrap: HTMLElement) {
      wrap.addEventListener('pointerdown', (e) => {
        const t = e.composedPath()[0] as Element | undefined;
        if (!pop || e.button !== 0 || !t?.closest?.('.nb-head') || t.closest('button, a, input, select')) return;
        e.preventDefault();
        const r = pop.host.getBoundingClientRect();
        const dx = e.clientX - r.left;
        const dy = e.clientY - r.top;
        const move = (m: PointerEvent) => {
          if (!pop) return;
          pop.moved = { left: m.clientX - dx, top: m.clientY - dy };
          position();
        };
        const up = () => {
          removeEventListener('pointermove', move, true);
          removeEventListener('pointerup', up, true);
        };
        addEventListener('pointermove', move, true);
        addEventListener('pointerup', up, true);
      });
    }

    function close() {
      if (!pop) return;
      pop.panel.destroy();
      pop.host.remove();
      pop = null;
    }

    // Placement avoids covering the player, so its seek bar stays usable while picking clip points.
    function position() {
      if (!pop) return;
      const r = pop.anchor.getBoundingClientRect();
      if (!r.width && !r.height) return close(); // anchor gone (navigation)
      const w = Math.min(360, innerWidth - 16);
      const maxH = Math.min(640, innerHeight - 24);
      const ph = Math.min(pop.wrap.scrollHeight || 420, maxH);
      let limit = maxH;
      let left: number;
      let top: number;
      if (pop.moved) {
        left = pop.moved.left;
        top = pop.moved.top;
      } else if (pop.kind === 'short') {
        // Beside the action bar, on the side away from the video when there's room.
        left = innerWidth - r.right - 20 >= w ? r.right + 12 : r.left - w - 12;
        top = r.top + r.height / 2 - ph / 2;
      } else {
        const player = document.querySelector('#movie_player')?.getBoundingClientRect();
        const below = innerHeight - r.bottom - 16;
        if (player && player.width && innerWidth - player.right - 20 >= w) {
          left = player.right + 12; // right of the player, over the recommendations
          top = r.bottom + 8;
        } else if (ph <= below || below >= 260) {
          left = r.right - w;
          top = r.bottom + 8;
          limit = Math.min(maxH, below);
        } else {
          left = r.right - w;
          top = r.top - ph - 8;
        }
      }
      left = Math.max(8, Math.min(left, innerWidth - w - 8));
      top = Math.max(8, Math.min(top, innerHeight - Math.min(ph, limit) - 8));
      pop.wrap.style.maxHeight = limit < maxH ? `${limit}px` : '';
      Object.assign(pop.host.style, { left: `${left}px`, top: `${top}px` });
    }

    const onDocDown = (e: Event) => {
      if (!pop) return;
      const path = e.composedPath();
      if (path.includes(pop.host) || path.includes(pop.anchor)) return;
      // Seeking (progress bar, clicking the video) must not close it: that's how clip points are picked.
      if (path.some((n) => n instanceof Element && n.matches(PLAYER))) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onKey, true);
    addEventListener('resize', position);
    addEventListener('scroll', position, true);

    // ------------------------------------------------------------ lifecycle
    let lastUrl = location.href;
    const tick = () => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        close();
      }
      placeWatchButton();
      placeShortsButton();
      updateBusy();
      const isDark = dark();
      watch.host.classList.toggle('dark', isDark);
      shorts.host.classList.toggle('dark', isDark);
      if (pop) {
        pop.wrap.dataset.theme = dark() ? 'dark' : 'light';
        position();
      }
    };
    tick();
    const interval = ctx.setInterval(tick, 800);
    const onNav = () => setTimeout(tick, 50);
    document.addEventListener('yt-navigate-finish', onNav);
    document.addEventListener('yt-page-data-updated', onNav);

    const stopSettings = onSettingsChanged((s) => {
      settings = s;
      tick();
    });
    const stopJobs = subscribeJobs((j) => {
      jobs = j;
      updateBusy();
    });

    // Popup asks for the playback position (clip "Now" buttons).
    const onMessage = (msg: unknown, _sender: unknown, sendResponse: (r: unknown) => void) => {
      if ((msg as { type?: string })?.type !== 'nb:currentTime') return false;
      sendResponse({ time: videoEl()?.currentTime ?? null });
      return false;
    };
    browser.runtime.onMessage.addListener(onMessage);

    ctx.onInvalidated(() => {
      clearInterval(interval);
      close();
      watch.host.remove();
      shorts.host.remove();
      stopSettings();
      stopJobs();
      document.removeEventListener('mousedown', onDocDown, true);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('yt-navigate-finish', onNav);
      document.removeEventListener('yt-page-data-updated', onNav);
      removeEventListener('resize', position);
      removeEventListener('scroll', position, true);
      browser.runtime.onMessage.removeListener(onMessage);
    });
  },
});
