// src/core/ask/mark-tags.mjs
// The read tools whose text comes back to be saved (read_memory, list_memory, get_script, list_mcp_servers) put a short
// tag in every mark: `***#1f3a9c20`, `<redacted#1f3a9c20>`. The tag is an HMAC of the hidden value with a secret of this
// install, so two alike lines can be told apart, a mark finds its value again wherever the chat moved the line to, and
// nobody can work the value out from the tag. mask-guard.mjs puts the values back.
import { createHmac, randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { maskTagged } from './redact.mjs';

/** The tags' secret, for this user's eyes only. The chat's own reads refuse it by name (deny-rules.mjs). */
export const MARK_KEY_FILE = 'chat-marks.key';
const ownKeys = new Map();   // worca home → a key for this process alone, where the file can be neither read nor made

/** This install's secret, made on first use. The chat's MCP child and the server both read it, so a mark one of them
 *  showed is known to the other. */
function markKey() {
  const home = worcaHome();
  const file = join(home, MARK_KEY_FILE);
  const text = () => { try { return readFileSync(file, 'utf8').trim(); } catch { return null; } };
  const valid = (t) => (/^[0-9a-f]{64}$/.test(t ?? '') ? t : null);
  const kept = valid(text());
  if (kept) return kept;
  const made = ownKeys.get(home) ?? randomBytes(32).toString('hex');
  // Written whole beside it, then put in place: a write cut short (a full disk) leaves no half key, which every process
  // would replace with one of its own.
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  let failed = null;
  try {
    mkdirSync(home, { recursive: true });
    writeFileSync(tmp, made, { mode: 0o600, flag: 'wx' });
    if (text() === null) { try { linkSync(tmp, file); } catch { /* a second process got here first, and its key counts */ } }
    const there = text();
    if (there !== null && !valid(there)) renameSync(tmp, file);   // a file that holds no key helps nobody
  } catch (err) { failed = err; }
  try { unlinkSync(tmp); } catch { /* it is the key now, or was never made */ }
  const now = valid(text());
  if (now) return now;
  if (!ownKeys.has(home)) {
    ownKeys.set(home, made);   // tags of another process are then unknown, and its marks are refused, never guessed
    console.warn(`[worca] chat: no secret can be kept in ${file} (${failed?.message ?? 'it cannot be read'}); a masked value sent back may be refused`);
  }
  return made;
}

/** The tag of one hidden value. */
export const markTag = (raw) => createHmac('sha256', markKey()).update(raw).digest('hex').slice(0, 8);

/** `s` as redactAskText shows it, with a tag in every mark. */
export const redactTagged = (s) => maskTagged(s, markTag).text;
