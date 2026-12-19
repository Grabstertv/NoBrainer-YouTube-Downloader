// Fault-injection test for the chunked downloader: a local server that sends 403s,
// drops connections mid-body, stalls, returns 500/429, and ignores ranges once.
// Run: npm test
import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { RemoteFile } from '../src/lib/engine/remote-file';

const SIZE = 45 * 1024 * 1024 + 12345;
const BLOCK = 8 * 1024 * 1024;
const data = crypto.randomBytes(SIZE);
const seen = new Map<string, number>();
let token = 'v1';
const log: string[] = [];

const server = http.createServer((req, res) => {
  const u = new URL(req.url!, 'http://x');
  const [a, b] = (u.searchParams.get('range') ?? `0-${SIZE - 1}`).split('-').map(Number);
  const block = Math.floor(a / BLOCK);
  const key = String(block); // count requests per block (resumed requests included)
  if (u.searchParams.get('t') !== token) return res.writeHead(403).end(); // stale link (not counted)
  const n = (seen.get(key) ?? 0) + 1;
  seen.set(key, n);
  if (block === 1 && n === 1) {
    token = 'v2'; // link "expires": everything with v1 now 403s
    log.push('403+expire');
    return res.writeHead(403).end();
  }
  if (block === 2 && n === 1) {
    log.push('drop mid-body');
    res.writeHead(200, { 'Content-Length': b - a + 1 });
    res.write(data.subarray(a, a + 1_000_000));
    return setTimeout(() => res.destroy(), 50);
  }
  if (block === 3 && n <= 2) {
    log.push(`500 #${n}`);
    return res.writeHead(500).end();
  }
  if (block === 4 && n === 1) {
    log.push('stall');
    res.writeHead(200, { 'Content-Length': b - a + 1 });
    res.write(data.subarray(a, a + 1000));
    return; // never finishes -> stall detector must abort
  }
  if (block === 5 && n === 1) {
    log.push('ignore range (send whole file)');
    res.writeHead(200, { 'Content-Length': SIZE - a });
    return res.end(data.subarray(a));
  }
  if (block === 0 && n === 1) {
    log.push('429');
    return res.writeHead(429).end();
  }
  res.writeHead(200, { 'Content-Length': b - a + 1 });
  res.end(data.subarray(a, b + 1));
});

await new Promise<void>((r) => server.listen(0, r));
const port = (server.address() as AddressInfo).port;
const notes: string[] = [];
const ctrl = new AbortController();
const rf = new RemoteFile({
  url: `http://127.0.0.1:${port}/v?t=v1`,
  size: SIZE,
  label: 'video',
  signal: ctrl.signal,
  onNote: (m) => notes.push(m),
  refreshUrl: async () => `http://127.0.0.1:${port}/v?t=${token}`,
});
const t0 = Date.now();
await rf.downloadAll();
const blob = rf.toBlob('application/octet-stream');
const got = Buffer.from(await blob.arrayBuffer());
const ok = got.length === SIZE && crypto.createHash('sha256').update(got).digest('hex') === crypto.createHash('sha256').update(data).digest('hex');
// random reads must match too
const r1 = await rf.read(BLOCK - 10, BLOCK + 10);
const readOk = Buffer.from(r1).equals(data.subarray(BLOCK - 10, BLOCK + 10));
server.close();
console.log('injected:', log.join(', '));
console.log('notes:', notes);
console.log(`time ${((Date.now() - t0) / 1000).toFixed(1)}s, size ${got.length}/${SIZE}, hash ${ok ? 'OK' : 'MISMATCH'}, range read ${readOk ? 'OK' : 'BAD'}`);
process.exit(ok && readOk ? 0 : 1);
