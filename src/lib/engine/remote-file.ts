// A YouTube stream fetched in parallel byte-range blocks, with retries.
//
// Reliability features:
//  - Blocks of 8 MB (YouTube throttles large single requests), 4 in parallel.
//  - Per-block retries with exponential backoff + jitter.
//  - Resumes a block mid-way when a connection drops after partial data.
//  - Stall detection: aborts a request that delivers no data for 20 s.
//  - HTTP 403/410 → asks for a fresh URL (links expire / get revoked) and continues.
//  - HTTP 429 → long backoff.
//  - Offline → waits for the connection to come back instead of failing.
//  - Verifies every block's length so a truncated file is never saved.

import { AppError } from '../errors';
import { appendRange } from './innertube';

const BLOCK = 8 * 1024 * 1024;
const STALL_MS = 20_000;
const MAX_ATTEMPTS = 8;
const MAX_REFRESHES = 5;

export interface RemoteFileOptions {
  url: string;
  size: number;
  label: string; // "video" | "audio", used in notes
  refreshUrl: () => Promise<string>;
  signal: AbortSignal;
  onNote?: (msg: string) => void;
  concurrency?: number;
}

export class RemoteFile {
  readonly size: number;
  private url: string;
  private blocks: (Blob | undefined)[];
  private inflight = new Map<number, Promise<Blob>>();
  private partial = new Map<number, number>();
  private doneBytes = 0;
  private refreshes = 0;
  private refreshing: Promise<string> | null = null;
  private active = 0;
  private waiters: (() => void)[] = [];
  private readonly concurrency: number;

  constructor(private o: RemoteFileOptions) {
    this.url = o.url;
    this.size = o.size;
    // Array.from, not new Array(n): sparse arrays make map/every skip the empty slots.
    this.blocks = Array.from({ length: Math.ceil(o.size / BLOCK) }, () => undefined);
    this.concurrency = o.concurrency ?? 4;
  }

  get bytesDone(): number {
    let p = 0;
    for (const v of this.partial.values()) p += v;
    return this.doneBytes + p;
  }

  get complete(): boolean {
    return this.blocks.every((b) => b !== undefined);
  }

  /** Downloads every block. Resolves when the whole file is present. */
  async downloadAll(): Promise<void> {
    await Promise.all(this.blocks.map((_, i) => this.block(i)));
  }

  /** Reads [start, end) – downloading the needed blocks (plus read-ahead) on demand. */
  async read(start: number, end: number): Promise<Uint8Array> {
    const first = Math.floor(start / BLOCK);
    const last = Math.floor((end - 1) / BLOCK);
    for (let i = last + 1; i <= Math.min(last + 2, this.blocks.length - 1); i++) void this.block(i).catch(() => {});
    const parts: Blob[] = [];
    for (let i = first; i <= last; i++) {
      const b = await this.block(i);
      const bs = i * BLOCK;
      parts.push(b.slice(Math.max(0, start - bs), Math.min(b.size, end - bs)));
    }
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  }

  toBlob(type: string): Blob {
    if (!this.complete) throw new Error('RemoteFile incomplete');
    return new Blob(this.blocks as Blob[], { type });
  }

  // ------------------------------------------------------------------ internals

  private block(i: number): Promise<Blob> {
    const have = this.blocks[i];
    if (have) return Promise.resolve(have);
    let p = this.inflight.get(i);
    if (!p) {
      p = this.withSlot(() => this.fetchBlock(i)).then(
        (b) => {
          this.blocks[i] = b;
          this.inflight.delete(i);
          return b;
        },
        (e) => {
          this.inflight.delete(i);
          throw e;
        },
      );
      this.inflight.set(i, p);
    }
    return p;
  }

  private async withSlot<T>(fn: () => Promise<T>): Promise<T> {
    while (this.active >= this.concurrency) await new Promise<void>((r) => this.waiters.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiters.shift()?.();
    }
  }

  private async fetchBlock(i: number): Promise<Blob> {
    const start = i * BLOCK;
    const end = Math.min(this.size, start + BLOCK) - 1;
    const want = end - start + 1;
    const chunks: Uint8Array[] = [];
    let got = 0;
    let attempt = 0;

    while (got < want) {
      this.checkAbort();
      const from = start + got;
      let status = 0;
      try {
        const res = await this.request(appendRange(this.url, from, end));
        status = res.status;
        if (status === 200 || status === 206) {
          got += await this.readBody(res, chunks, want - got, i, got);
          if (got < want) throw new Error(`short read ${got}/${want}`);
          break;
        }
        await res.body?.cancel().catch(() => {});
      } catch (e) {
        if (this.o.signal.aborted) throw new AppError('CANCELED');
        if (e instanceof AppError) throw e;
        status = status || 0;
      }

      // ---- failure handling
      attempt++;
      if (status === 403 || status === 410) {
        await this.refresh(status);
        continue; // fresh URL: retry immediately, doesn't count against attempts
      }
      if (attempt >= MAX_ATTEMPTS) {
        if (status === 429) throw new AppError('THROTTLED', undefined, `block ${i}: HTTP 429`, true);
        if (got > 0 || status === 0) throw new AppError(navigator.onLine === false ? 'OFFLINE' : 'SIZE_MISMATCH', undefined, `block ${i}: ${got}/${want} bytes after ${attempt} attempts (last HTTP ${status})`, true);
        throw new AppError('NETWORK', undefined, `block ${i}: HTTP ${status} after ${attempt} attempts`, true);
      }
      if (navigator.onLine === false) {
        this.o.onNote?.('Connection lost. Waiting to reconnect…');
        await this.waitOnline();
        this.o.onNote?.('Back online. Resuming.');
        continue;
      }
      const base = status === 429 ? 5000 : 800;
      const delay = Math.min(30_000, base * 2 ** (attempt - 1)) * (0.75 + Math.random() * 0.5);
      if (attempt === 2 || status === 429)
        this.o.onNote?.(`Retrying ${this.o.label} part ${i + 1} (${status === 200 || status === 206 ? 'connection dropped' : status ? `HTTP ${status}` : 'network error'})`);
      await this.sleep(delay);
    }

    this.partial.delete(i);
    this.doneBytes += want;
    return new Blob(chunks as BlobPart[]);
  }

  private async request(url: string): Promise<Response> {
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    this.o.signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ctrl.abort(), STALL_MS);
    try {
      const res = await fetch(url, { credentials: 'omit', signal: ctrl.signal, cache: 'no-store' });
      clearTimeout(timer);
      // hand the controller to readBody via a property so it can extend the stall timer
      (res as any).__ctrl = ctrl;
      return res;
    } catch (e) {
      clearTimeout(timer);
      throw e;
    } finally {
      this.o.signal.removeEventListener('abort', onAbort);
    }
  }

  private async readBody(res: Response, chunks: Uint8Array[], limit: number, i: number, already: number): Promise<number> {
    const ctrl: AbortController = (res as any).__ctrl;
    const reader = res.body!.getReader();
    let n = 0;
    let timer = setTimeout(() => ctrl.abort(), STALL_MS);
    const onAbort = () => ctrl.abort();
    this.o.signal.addEventListener('abort', onAbort, { once: true });
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        clearTimeout(timer);
        timer = setTimeout(() => ctrl.abort(), STALL_MS);
        let v = value;
        if (n + v.byteLength > limit) v = v.subarray(0, limit - n); // server ignored the range: trim
        chunks.push(v);
        n += v.byteLength;
        this.partial.set(i, already + n);
        if (n >= limit) {
          await reader.cancel().catch(() => {});
          break;
        }
      }
    } catch {
      // connection dropped mid-body: keep what we got, caller resumes from there
    } finally {
      clearTimeout(timer);
      this.o.signal.removeEventListener('abort', onAbort);
    }
    return n;
  }

  private async refresh(status: number): Promise<void> {
    if (!this.refreshing) {
      if (++this.refreshes > MAX_REFRESHES)
        throw new AppError('FORBIDDEN', undefined, `${this.o.label}: HTTP ${status} persisted after ${MAX_REFRESHES} link refreshes`, true);
      this.o.onNote?.(`YouTube rejected the ${this.o.label} link (HTTP ${status}). Getting a fresh one…`);
      this.refreshing = this.o
        .refreshUrl()
        .then((u) => (this.url = u))
        .finally(() => {
          // allow the next refresh only after a short cool-down
          setTimeout(() => (this.refreshing = null), 1500);
        });
    }
    await this.refreshing;
  }

  private checkAbort() {
    if (this.o.signal.aborted) throw new AppError('CANCELED');
  }

  private sleep(ms: number) {
    return new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      this.o.signal.addEventListener(
        'abort',
        () => {
          clearTimeout(t);
          reject(new AppError('CANCELED'));
        },
        { once: true },
      );
    });
  }

  private waitOnline(): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(t);
        removeEventListener('online', done);
        resolve();
      };
      addEventListener('online', done);
      const t = setTimeout(() => {
        removeEventListener('online', done);
        reject(new AppError('OFFLINE'));
      }, 10 * 60_000);
      this.o.signal.addEventListener('abort', () => reject(new AppError('CANCELED')), { once: true });
    });
  }
}
