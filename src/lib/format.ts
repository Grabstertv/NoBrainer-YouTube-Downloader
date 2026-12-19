export function formatBytes(n?: number): string {
  if (n == null || !isFinite(n)) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1000 && i < u.length - 1) {
    n /= 1000;
    i++;
  }
  return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
}

export function formatDuration(sec?: number): string {
  if (sec == null || !isFinite(sec)) return '';
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/** 83.25 -> "1:23.25" ; used by the trim inputs */
export function formatTimecode(sec: number): string {
  sec = Math.max(0, sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec - h * 3600 - m * 60;
  const ss = (Math.round(s * 100) / 100).toFixed(2).padStart(5, '0').replace(/\.00$/, '');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Parses "1:23", "01:02:03.5", "83", "83.25" into seconds. Returns NaN on garbage. */
export function parseTimecode(text: string): number {
  const t = text.trim();
  if (!t) return NaN;
  if (!/^[\d:.]+$/.test(t)) return NaN;
  const parts = t.split(':').map(Number);
  if (parts.some((p) => isNaN(p)) || parts.length > 3) return NaN;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

export function sanitizeFilename(name: string): string {
  return (
    name
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/[<>:"/\\|?*]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[.\s]+|[.\s]+$/g, '')
      .slice(0, 150) || 'video'
  );
}

export function sanitizeFolder(path: string): string {
  return path
    .split(/[\\/]+/)
    .filter((p) => p.trim() && !/^\.+$/.test(p.trim()))
    .map((p) => sanitizeFilename(p))
    .join('/');
}
