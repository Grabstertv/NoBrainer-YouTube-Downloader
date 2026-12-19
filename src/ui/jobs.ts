import { formatBytes, formatDuration } from '@/lib/format';
import { ask } from '@/lib/messages';
import type { FriendlyError, Job } from '@/lib/types';
import { h, svg } from './dom';
import { ICONS } from './icons';

export function errorCard(err: FriendlyError, actions: { label: string; icon?: string; onClick: () => void }[] = []): HTMLElement {
  return h(
    'div.nb-error',
    { role: 'alert' },
    h('div.nb-error-title', svg(ICONS.alert), err.title),
    h('p', err.message),
    err.hint && h('p.nb-hint', err.hint),
    err.detail && h('details', h('summary', 'Technical details'), h('pre', `${err.code}: ${err.detail}`)),
    actions.length > 0 &&
      h(
        'div.nb-error-actions',
        actions.map((a) => h('button.nb-small-btn', { type: 'button', onclick: a.onClick }, a.icon && svg(a.icon), a.label)),
      ),
  );
}

const ACTIVE = new Set(['queued', 'extracting', 'downloading', 'processing', 'saving']);

class JobRow {
  el: HTMLElement;
  private thumb = h('img.nb-job-thumb', { alt: '', loading: 'lazy' });
  private title = h('div.nb-job-title');
  private bar = h('div.nb-bar', h('i'));
  private metaL = h('span');
  private metaR = h('span');
  private meta = h('div.nb-job-meta', this.metaL, this.metaR);
  private notes = h('div.nb-job-notes');
  private err = h('div');
  private btns = h('div.nb-job-btns');
  private key = '';

  constructor(public job: Job) {
    this.el = h('div.nb-job', this.thumb, h('div.nb-job-main', this.title, this.bar, this.meta, this.notes, this.err), this.btns);
    this.update(job);
  }

  update(job: Job) {
    this.job = job;
    if (this.thumb.src !== job.thumbnail && job.thumbnail) this.thumb.src = job.thumbnail;
    this.title.textContent = job.title;
    this.title.title = job.title;
    const active = ACTIVE.has(job.state);
    this.el.classList.toggle('nb-done', job.state === 'done');
    this.bar.hidden = !active;
    (this.bar.firstElementChild as HTMLElement).style.width = `${Math.round(job.progress * 100)}%`;
    this.bar.classList.toggle('nb-indeterminate', job.state === 'queued' || job.state === 'extracting' || job.state === 'saving');

    let left = job.phase;
    let right = job.label;
    if (job.state === 'downloading' || (job.state === 'processing' && job.speed)) {
      const parts = [];
      if (job.speed) parts.push(`${formatBytes(job.speed)}/s`);
      if (job.eta != null) parts.push(`${formatDuration(job.eta)} left`);
      right = parts.join(' · ') || job.label;
    }
    if (job.state === 'done') {
      left = 'Saved';
      right = [job.label, formatBytes(job.bytesTotal)].filter(Boolean).join(' · ');
    }
    if (job.state === 'canceled') left = 'Canceled';
    if (job.state === 'error') left = '';
    this.metaL.textContent = left;
    this.metaR.textContent = right;
    this.meta.hidden = job.state === 'error';

    const lastNote = active ? job.notes[job.notes.length - 1] : '';
    this.notes.textContent = lastNote ?? '';
    this.notes.hidden = !lastNote;

    // Rebuild buttons / error only when the state changes (keeps <details> open).
    const key = `${job.state}|${job.error?.code ?? ''}`;
    if (key === this.key) return;
    this.key = key;
    this.err.replaceChildren();
    this.btns.replaceChildren();
    const btn = (icon: string, title: string, fn: () => void) =>
      h('button.nb-icon-btn', { type: 'button', title, 'aria-label': title, onclick: fn }, svg(icon));
    if (active) this.btns.append(btn(ICONS.close, 'Cancel', () => void ask({ type: 'cancel', jobId: job.id })));
    if (job.state === 'done') {
      this.btns.append(btn(ICONS.folder, 'Show in folder', () => void ask({ type: 'show', jobId: job.id })));
      this.btns.append(btn(ICONS.close, 'Remove from list', () => void ask({ type: 'clear', jobId: job.id })));
    }
    if (job.state === 'error' && job.error) {
      const actions = [];
      if (job.error.retryable) actions.push({ label: 'Retry', icon: ICONS.retry, onClick: () => void ask({ type: 'retry', jobId: job.id }) });
      this.err.append(errorCard(job.error, actions));
      this.btns.append(btn(ICONS.close, 'Dismiss', () => void ask({ type: 'clear', jobId: job.id })));
    }
    if (job.state === 'canceled') {
      this.btns.append(btn(ICONS.retry, 'Start again', () => void ask({ type: 'retry', jobId: job.id })));
      this.btns.append(btn(ICONS.close, 'Remove from list', () => void ask({ type: 'clear', jobId: job.id })));
    }
  }
}

/** Keyed, flicker-free job list. */
export class JobList {
  el = h('div.nb-jobs');
  private head = h('div.nb-jobs-head');
  private list = h('div', { style: 'display:grid;gap:12px' });
  private rows = new Map<string, JobRow>();

  constructor(private filter: (j: Job) => boolean = () => true, private heading = 'Downloads') {
    this.el.append(this.head, this.list);
    this.el.hidden = true;
  }

  render(jobs: Job[]) {
    const shown = jobs.filter(this.filter);
    this.el.hidden = shown.length === 0;
    const finished = shown.filter((j) => !ACTIVE.has(j.state)).length;
    this.head.replaceChildren(
      h('span', this.heading),
      finished > 1 ? h('button.nb-link', { type: 'button', onclick: () => void ask({ type: 'clear' }) }, 'Clear finished') : '',
    );
    const seen = new Set<string>();
    shown.forEach((job, i) => {
      seen.add(job.id);
      let row = this.rows.get(job.id);
      if (!row) {
        row = new JobRow(job);
        this.rows.set(job.id, row);
      } else row.update(job);
      if (this.list.children[i] !== row.el) this.list.insertBefore(row.el, this.list.children[i] ?? null);
    });
    for (const [id, row] of this.rows) {
      if (!seen.has(id)) {
        row.el.remove();
        this.rows.delete(id);
      }
    }
  }
}
