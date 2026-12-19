// Optional client list published in the GitHub repo (clients.json).
// When YouTube breaks a client, the list can be fixed there and every install
// picks it up within a few hours, without an extension update. It is plain,
// strictly validated data (client names and context strings), never code.
// If it is missing or invalid, the built-in list is used.

import { CLIENTS, type ClientDef } from './innertube';

export const REMOTE_CONFIG_URL = 'https://raw.githubusercontent.com/Grabstertv/NoBrainer-YouTube-Downloader/main/clients.json';
const TTL = 6 * 60 * 60_000;

export interface ClientAttempt {
  client: ClientDef;
  fresh: boolean;
}

// A function, not a constant: innertube.ts and this file import each other.
const builtIn = (): ClientAttempt[] => [
  { client: CLIENTS.visionos, fresh: false },
  { client: CLIENTS.visionos, fresh: true },
  { client: CLIENTS.ios_producer, fresh: false },
];

let cache: { plan: ClientAttempt[]; at: number } | null = null;
let inflight: Promise<ClientAttempt[]> | null = null;

export async function getClientPlan(): Promise<ClientAttempt[]> {
  if (cache && Date.now() - cache.at < TTL) return cache.plan;
  inflight ??= load().finally(() => (inflight = null));
  return inflight;
}

async function load(): Promise<ClientAttempt[]> {
  let plan = builtIn();
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch(REMOTE_CONFIG_URL, { credentials: 'omit', cache: 'no-cache', signal: ctrl.signal });
    clearTimeout(t);
    if (res.ok) plan = parseConfig(await res.json()) ?? plan;
  } catch {
    /* offline or not published: built-in list */
  }
  cache = { plan, at: Date.now() };
  return plan;
}

const NAME = /^[a-z0-9_]{1,32}$/;

/** Validates the remote JSON. Returns null when anything looks off. */
export function parseConfig(json: unknown): ClientAttempt[] | null {
  if (!json || typeof json !== 'object') return null;
  const { version, clients, attempts } = json as Record<string, unknown>;
  if (version !== 1 || !Array.isArray(attempts) || attempts.length === 0 || attempts.length > 10) return null;
  const defs: Record<string, ClientDef> = { ...CLIENTS };
  if (clients !== undefined) {
    if (!clients || typeof clients !== 'object') return null;
    for (const [name, raw] of Object.entries(clients as Record<string, unknown>)) {
      const d = raw as Record<string, unknown>;
      if (!NAME.test(name) || !d || typeof d !== 'object') return null;
      if (typeof d.id !== 'number' || !Number.isInteger(d.id) || d.id < 1 || d.id > 1000) return null;
      if (typeof d.label !== 'string' || d.label.length > 60) return null;
      if (!d.context || typeof d.context !== 'object') return null;
      const context: Record<string, string | number> = {};
      for (const [k, v] of Object.entries(d.context as Record<string, unknown>)) {
        if (!/^[a-zA-Z]{1,32}$/.test(k)) return null;
        if (typeof v === 'string' && v.length <= 300) context[k] = v;
        else if (typeof v === 'number' && Number.isFinite(v)) context[k] = v;
        else return null;
      }
      if (typeof context.clientName !== 'string' || typeof context.clientVersion !== 'string') return null;
      defs[name] = { name, label: d.label, id: d.id, context, limited: d.limited === true };
    }
  }
  const out: ClientAttempt[] = [];
  for (const a of attempts) {
    const { client, fresh } = (a ?? {}) as Record<string, unknown>;
    if (typeof client !== 'string' || !defs[client]) return null;
    out.push({ client: defs[client], fresh: fresh === true });
  }
  return out;
}
