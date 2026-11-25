/** Local owner-only bootstrap mailbox. Only hashes are persisted; never accepts MCP credentials. */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { writePrivateFile } from './credentials.ts';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
export const BOOTSTRAP_TTL_MS = 90_000;
const endpointFile = (dir: string) => join(dir, 'browser-endpoint.json');
const ticketFile = (dir: string) => join(dir, 'browser-ticket.json');

export function registerBrowserEndpoint(dir: string, origin: string): string {
  const instance = randomBytes(32).toString('hex');
  writePrivateFile(endpointFile(dir), JSON.stringify({ origin, instance }));
  return instance;
}

/** New issuance supersedes the previous outstanding link. No long-lived secret is read. */
export function issueBrowserLink(dir: string, now = Date.now()): string {
  const endpoint = JSON.parse(readFileSync(endpointFile(dir), 'utf8'));
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]*$/.test(endpoint.origin) || !/^[a-f0-9]{64}$/.test(endpoint.instance)) {
    throw new Error('没有有效的本地浏览器服务端点');
  }
  const token = randomBytes(32).toString('hex');
  writePrivateFile(ticketFile(dir), JSON.stringify({ digest: hash(token), instance: endpoint.instance, expires: now + BOOTSTRAP_TTL_MS }));
  return `${endpoint.origin}/auth/bootstrap?token=${token}`;
}

/** Synchronous verify + unlink has no yield: concurrent HTTP requests can consume only once. */
export function consumeBrowserToken(dir: string, instance: string, token: string, now = Date.now()): boolean {
  if (!/^[a-f0-9]{64}$/.test(token)) return false;
  try {
    const record = JSON.parse(readFileSync(ticketFile(dir), 'utf8'));
    if (record.instance !== instance || record.digest !== hash(token) || !Number.isFinite(record.expires) || now >= record.expires || record.expires > now + BOOTSTRAP_TTL_MS) return false;
    unlinkSync(ticketFile(dir));
    return true;
  } catch { return false; }
}
