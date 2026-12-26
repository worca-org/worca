import { openSync, readSync, closeSync } from 'node:fs';

export const FRONTMATTER_HEAD_BYTES = 8192;

export const FRONTMATTER_RE = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

// Why: Without the lookahead a long run of spaces takes quadratic time and blocks the server.
const KEY_LINE_RE = /^([A-Za-z][A-Za-z0-9_-]*)[ \t]*:[ \t]*(?![ \t])(.*)$/;
const BLOCK_SCALAR_RE = /^[>|][+-]?$/;

function scalar(raw) {
  const v = raw.trim();
  if (BLOCK_SCALAR_RE.test(v)) return '';
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1).trim();
  }
  return v;
}

export function parseFrontmatter(text) {
  if (typeof text !== 'string') return null;
  const m = FRONTMATTER_RE.exec(text);
  if (!m) return null;
  const fields = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = KEY_LINE_RE.exec(line);
    if (!kv || Object.hasOwn(fields, kv[1])) continue;
    fields[kv[1]] = scalar(kv[2]);
  }
  const tools = (fields.tools || '').split(',').map((s) => s.trim()).filter(Boolean);
  return { name: fields.name || '', description: fields.description || '', tools, model: fields.model || '', fields };
}

export function stripFrontmatter(text) {
  const s = typeof text === 'string' ? text : '';
  const m = FRONTMATTER_RE.exec(s);
  return m ? s.slice(m[0].length) : s;
}

export function readFrontmatterSync(path, maxBytes = FRONTMATTER_HEAD_BYTES) {
  let fd = null;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(maxBytes);
    const n = readSync(fd, buf, 0, maxBytes, 0);
    return parseFrontmatter(buf.subarray(0, n).toString('utf8'));
  } catch {
    return null;
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch {} }
  }
}
