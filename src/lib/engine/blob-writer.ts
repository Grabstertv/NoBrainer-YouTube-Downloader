// Collects a muxer's positioned writes into a Blob without holding the whole
// file in JS memory: contiguous data is periodically sealed into Blob parts
// (which browsers may page to disk), and the rare writes into already-sealed
// regions (MP4 header fix-ups) are recorded as patches applied at the end.

import { StreamTarget, type StreamTargetChunk } from 'mediabunny';

const SEAL_AT = 32 * 1024 * 1024;

export class BlobWriter {
  private sealed: Blob[] = [];
  private sealedSize = 0;
  private pending: Uint8Array[] = [];
  private pendingSize = 0;
  private patches: { pos: number; data: Uint8Array }[] = [];

  readonly target = new StreamTarget(
    new WritableStream<StreamTargetChunk>({
      write: (chunk) => this.write(chunk.position, chunk.data),
    }),
    { chunked: true, chunkSize: 4 * 1024 * 1024 },
  );

  get size() {
    return this.sealedSize + this.pendingSize;
  }

  private write(pos: number, data: Uint8Array) {
    const end = this.size;
    if (pos > end) {
      this.append(new Uint8Array(pos - end));
      this.append(data.slice());
      return;
    }
    if (pos === end) {
      this.append(data.slice());
      return;
    }
    // Overwrite inside existing data, possibly extending past the end.
    const overlap = Math.min(data.byteLength, end - pos);
    this.overwrite(pos, data.subarray(0, overlap));
    if (overlap < data.byteLength) this.append(data.slice(overlap));
  }

  private append(data: Uint8Array) {
    this.pending.push(data);
    this.pendingSize += data.byteLength;
    if (this.pendingSize >= SEAL_AT) this.seal();
  }

  private seal() {
    if (!this.pendingSize) return;
    this.sealed.push(new Blob(this.pending as BlobPart[]));
    this.sealedSize += this.pendingSize;
    this.pending = [];
    this.pendingSize = 0;
  }

  private overwrite(pos: number, data: Uint8Array) {
    // Part in the sealed region → patch; part in pending → write in place.
    const sealedPart = Math.max(0, Math.min(data.byteLength, this.sealedSize - pos));
    if (sealedPart > 0) this.patches.push({ pos, data: data.slice(0, sealedPart) });
    let offset = this.sealedSize;
    let src = sealedPart;
    for (const buf of this.pending) {
      if (src >= data.byteLength) break;
      const bufEnd = offset + buf.byteLength;
      const at = pos + src;
      if (at < bufEnd && at >= offset) {
        const n = Math.min(bufEnd - at, data.byteLength - src);
        buf.set(data.subarray(src, src + n), at - offset);
        src += n;
      }
      offset = bufEnd;
    }
  }

  finish(type: string): Blob {
    this.seal();
    let blob = new Blob(this.sealed, { type });
    for (const { pos, data } of this.patches) {
      blob = new Blob([blob.slice(0, pos), data as BlobPart, blob.slice(pos + data.byteLength)], { type });
    }
    this.sealed = [];
    this.patches = [];
    return blob;
  }
}
