/** Extracts an 11-char YouTube video id from any common URL shape. */
export function parseVideoId(input: string | undefined | null): string | null {
  if (!input) return null;
  const s = input.trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\.|^m\.|^music\./, '');
  if (host === 'youtu.be') return valid(u.pathname.slice(1, 12));
  if (!/(^|\.)youtube(-nocookie)?\.com$/.test(host)) return null;
  const v = u.searchParams.get('v');
  if (v) return valid(v);
  const m = u.pathname.match(/^\/(?:shorts|embed|live|v|e)\/([\w-]{11})/);
  return m ? m[1] : null;
}

function valid(id: string): string | null {
  return /^[\w-]{11}$/.test(id) ? id : null;
}

export function isShortsUrl(url: string | undefined): boolean {
  return !!url && /youtube\.com\/shorts\//.test(url);
}

export const YT_LINK_PATTERNS = [
  '*://*.youtube.com/watch*',
  '*://*.youtube.com/shorts/*',
  '*://*.youtube.com/live/*',
  '*://*.youtube.com/embed/*',
  '*://youtu.be/*',
  '*://*.youtube-nocookie.com/embed/*',
];
