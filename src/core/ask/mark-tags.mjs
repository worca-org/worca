import { createHmac, randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { maskTagged } from './redact.mjs';

// Why: Under another name the chat could read this secret: deny-rules.mjs refuses the file by its name.
export const MARK_KEY_FILE = 'chat-marks.key';
const ownKeys = new Map();

function markKey() {
  const home = worcaHome();
  const file = join(home, MARK_KEY_FILE);
  const text = () => { try { return readFileSync(file, 'utf8').trim(); } catch { return null; } };
  const valid = (t) => (/^[0-9a-f]{64}$/.test(t ?? '') ? t : null);
  const kept = valid(text());
  if (kept) return kept;
  const made = ownKeys.get(home) ?? randomBytes(32).toString('hex');
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  let failed = null;
  try {
    mkdirSync(home, { recursive: true });
    writeFileSync(tmp, made, { mode: 0o600, flag: 'wx' });
    if (text() === null) { try { linkSync(tmp, file); } catch {} }
    const there = text();
    if (there !== null && !valid(there)) renameSync(tmp, file);
  } catch (err) { failed = err; }
  try { unlinkSync(tmp); } catch {}
  const now = valid(text());
  if (now) return now;
  if (!ownKeys.has(home)) {
    ownKeys.set(home, made);
    console.warn(`[worca] chat: no secret can be kept in ${file} (${failed?.message ?? 'it cannot be read'}); a masked value sent back may be refused`);
  }
  return made;
}

export const markTag = (raw) => createHmac('sha256', markKey()).update(raw).digest('hex').slice(0, 8);

export const redactTagged = (s) => maskTagged(s, markTag).text;
