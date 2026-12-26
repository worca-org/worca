import { lstatSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { readRegularTextSync } from '../regular-file.mjs';

export const RENAME_RETRY_DELAYS_MS = Object.freeze([10, 20, 40, 60, 80, 100, 150, 200, 200, 200]);
const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);
const _ov = { rename: null, sleep: null, warn: null };
export const _testing = {
  set({ rename = _ov.rename, sleep = _ov.sleep, warn = _ov.warn } = {}) { Object.assign(_ov, { rename, sleep, warn }); },
  reset() { Object.assign(_ov, { rename: null, sleep: null, warn: null }); logs.clear(); },
};
const renameFn = () => _ov.rename ?? renameSync;
const sleepFn = () => _ov.sleep ?? ((ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t && t.unref) t.unref(); }));
const warnFn = () => _ov.warn ?? ((t) => console.warn(t));

function combined(redactors) {
  const list = [...redactors];
  return { text: (s) => list.reduce((v, r) => r.text(v), s), deep: (v) => list.reduce((x, r) => r.deep(x), v) };
}

export function redactTryLogOnce(file, redactor) {
  if (typeof file !== 'string' || !file || !redactor) return 'unchanged';
  for (let attempt = 0; attempt < 3; attempt++) {
    let tmp = null;
    try {
      const st = lstatSync(file);
      if (!st.isFile()) return 'unchanged';
      const text = readRegularTextSync(file);
      const parts = text.split('\n');
      const torn = parts.pop();
      const lines = parts.map((l) => {
        if (!l.trim()) return l;
        try { return JSON.stringify(redactor.deep(JSON.parse(l))); } catch { return redactor.text(l); }
      });
      const next = [...lines, torn].join('\n');
      if (next === text) return 'unchanged';
      const now = lstatSync(file);
      // Why: A line that a connector appends after the read is lost when the rename replaces the file.
      // Why: A line written meanwhile would be lost with the rename, so a log that grew is read again.
      if (now.size !== st.size || now.mtimeMs !== st.mtimeMs) continue;
      tmp = `${file}.worca-${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
      writeFileSync(tmp, next, { encoding: 'utf8', flag: 'wx' });
      try { renameFn()(tmp, file); } catch (e) {
        try { rmSync(tmp, { force: true }); } catch {}
        return e && RETRYABLE.has(e.code) ? { retry: e.code } : 'failed';
      }
      return 'rewritten';
    } catch (e) {
      if (tmp) { try { rmSync(tmp, { force: true }); } catch {} }
      return e && e.code === 'ENOENT' ? 'unchanged' : 'failed';
    }
  }
  return 'failed';
}

export function redactTryLog(file, redactor) {
  return redactTryLogOnce(file, redactor) === 'rewritten';
}

export async function redactTryLogRetrying(file, redactor, { stop = null } = {}) {
  let r = redactTryLogOnce(file, redactor);
  for (const ms of RENAME_RETRY_DELAYS_MS) {
    if (!r || typeof r !== 'object') break;
    await sleepFn()(ms);
    if (stop && stop()) return 'stopped';
    r = redactTryLogOnce(file, redactor);
  }
  return r && typeof r === 'object' ? 'failed' : r;
}

const logs = new Map();
const keyOf = (file) => { const p = resolve(file); return process.platform === 'win32' ? p.toLowerCase() : p; };

async function settle(key) {
  const e = logs.get(key);
  if (!e || e.active > 0) return;
  if (!e.redactors.size) { if (!e.running) logs.delete(key); return; }
  if (e.running) { e.again = true; return; }
  let out;
  do {
    e.again = false;
    e.running = redactTryLogRetrying(e.file, combined(e.redactors), { stop: () => e.active > 0 });
    out = await e.running;
    e.running = null;
  } while (e.again && e.active === 0 && out !== 'failed');
  if (e.active > 0) return;
  if (out === 'failed') {
    if (!e.warned) {
      e.warned = true;
      warnFn()(`[worca] Worca could not redact the try log ${e.file}; what it shows of it is redacted from memory until Worca restarts`);
    }
    return;
  }
  logs.delete(key);
}

export function openTryLog(file, redactor) {
  if (typeof file !== 'string' || !file) return () => {};
  const key = keyOf(file);
  const e = logs.get(key) || { file, active: 0, redactors: new Set(), running: null, again: false, warned: false };
  e.active++;
  if (redactor) e.redactors.add(redactor);
  logs.set(key, e);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    e.active = Math.max(0, e.active - 1);
    if (e.active === 0) settle(key).catch(() => {});
  };
}

export function pendingTryLogRedactor(file) {
  if (typeof file !== 'string' || !file) return null;
  const e = logs.get(keyOf(file));
  return e && e.redactors.size ? combined(e.redactors) : null;
}
