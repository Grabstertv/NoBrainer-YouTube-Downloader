// Validates the shipped clients.json and that malformed configs are rejected.
import fs from 'node:fs';
import { parseConfig } from '../src/lib/engine/remote-config';

const shipped = parseConfig(JSON.parse(fs.readFileSync('clients.json', 'utf8')));
const bad = [
  null,
  { version: 2, attempts: [{ client: 'visionos' }] },
  { version: 1, attempts: [{ client: 'nope' }] },
  { version: 1, attempts: [{ client: 'x' }], clients: { x: { id: 1, label: 'x', context: { clientName: 'A', clientVersion: '1', evil: { a: 1 } } } } },
  { version: 1, attempts: [{ client: 'x' }], clients: { 'x;y': { id: 1, label: 'x', context: { clientName: 'A', clientVersion: '1' } } } },
];
const rejected = bad.every((b) => parseConfig(b) === null);
console.log(`clients.json: ${shipped ? `OK (${shipped.map((a) => a.client.name + (a.fresh ? '*' : '')).join(' → ')})` : 'INVALID'}; malformed rejected: ${rejected}`);
process.exit(shipped && rejected ? 0 : 1);
