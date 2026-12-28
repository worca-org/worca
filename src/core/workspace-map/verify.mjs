import { stat } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';

import { LIMITS } from '../../shared/workspace-map/limits.mjs';
import { redactLines, redactSecrets } from '../../shared/workspace-map/redact.mjs';
import { resolveInside, readAbsText } from './files.mjs';

export function createFileCache({ maxEntries = 256 } = {}) {
  const cache = new Map();
  return {
    lines(absPath, root = null) {
      const key = `${root ?? ''}\0${absPath}`;
      if (cache.has(key)) {
        const hit = cache.get(key);
        cache.delete(key);
        cache.set(key, hit);
        return hit;
      }
      const p = readAbsText(absPath, { root }).then((text) => (text === null ? null : redactLines(text.split(/\r?\n/))));
      cache.set(key, p);
      if (cache.size > maxEntries) cache.delete(cache.keys().next().value);
      return p;
    },
  };
}

const squash = (s) => String(s).replace(/\s+/g, ' ').trim();

function findLine(lines, needle, from, to, fold) {
  const n = fold ? needle.toLowerCase() : needle;
  for (let i = from; i <= to; i += 1) {
    const hay = squash(lines[i - 1] ?? '');
    if ((fold ? hay.toLowerCase() : hay).includes(n)) return i;
  }
  return 0;
}

const REDACTED_FIELDS = Object.freeze(['key', 'match', 'detail', 'target', 'label']);

export async function verifyFact(memberDir, fact, { cache } = {}) {
  const c = cache || createFileCache();
  const abs = resolveInside(memberDir, fact?.file);
  if (!abs) return { ok: false, reason: 'bad path' };
  if (!Number.isInteger(fact.line) || fact.line < 1) return { ok: false, reason: 'bad line' };
  const needle = typeof fact.match === 'string' ? squash(redactSecrets(fact.match)) : '';
  if (!needle || !needle.replace(/\*{3}/g, '').trim()) return { ok: false, reason: 'empty match' };
  const lines = await c.lines(abs, memberDir);
  if (!lines) {
    const exists = await stat(abs).then(() => true, () => false);
    return { ok: false, reason: exists ? 'unreadable' : 'missing file' };
  }
  const W = LIMITS.EVIDENCE_WINDOW;
  let hit = 0;
  for (let d = 0; d <= W && !hit; d += 1) {
    for (const i of d === 0 ? [fact.line] : [fact.line - d, fact.line + d]) {
      if (i >= 1 && i <= lines.length && findLine(lines, needle, i, i, false)) { hit = i; break; }
    }
  }
  if (!hit) hit = findLine(lines, needle, 1, lines.length, false);
  if (!hit) hit = findLine(lines, needle, 1, lines.length, true);
  if (!hit) return { ok: false, reason: 'match not found' };
  const file = relative(resolve(memberDir), abs).split(sep).join('/');
  const out = { ...fact, file, line: hit, lineCorrected: hit !== fact.line };
  for (const k of REDACTED_FIELDS) if (typeof out[k] === 'string') out[k] = redactSecrets(out[k]);
  return { ok: true, fact: out };
}
