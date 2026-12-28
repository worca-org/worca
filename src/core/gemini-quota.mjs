import { execCli } from './engines/exec-cli.mjs';
import { GEMINI_CLI, agyBinOf, isRetiredGeminiBin } from './engines/cli-specs.mjs';
import { toUsagePct, toResetMs, createUsagePoller } from './usage-limits.mjs';

let lastModel = null;

const WINDOW_KIND = Object.freeze({ '5h': 'session', weekly: 'week', daily: 'day' });

export function noteGeminiModel(model) {
  if (typeof model === 'string' && model) lastModel = model;
}

function groupWindows(group) {
  const byKind = new Map();
  for (const b of Array.isArray(group?.buckets) ? group.buckets : []) {
    if (!b || typeof b !== 'object') continue;
    const kind = WINDOW_KIND[String(b.window || '').toLowerCase()];
    if (!kind) continue;
    const pct = toUsagePct(b.remaining_fraction, 'fraction-left');
    const resetsAt = toResetMs(b.reset_time);
    if (pct === null || resetsAt === null) continue;
    if (!byKind.has(kind) || byKind.get(kind).pct < pct) byKind.set(kind, { kind, pct, resetsAt });
  }
  return byKind;
}

export function quotaReading(body, { model = lastModel, now = Date.now() } = {}) {
  const groups = (Array.isArray(body?.command?.data?.groups) ? body.command.data.groups : []).filter((g) => g && typeof g === 'object');
  if (!groups.length) return null;
  const preferredRe = typeof model === 'string' && model
    ? (/^(claude-|gpt-)/i.test(model) ? /claude|gpt/i : /gemini/i)
    : null;
  const byKind = new Map();
  for (const g of groups) {
    const preferred = !!(preferredRe && preferredRe.test(String(g.name || '')));
    for (const [kind, w] of groupWindows(g)) {
      const cur = byKind.get(kind);
      if (!cur || w.pct > cur.pct || (w.pct === cur.pct && preferred && !cur.preferred)) {
        byKind.set(kind, { ...w, preferred });
      }
    }
  }
  const windows = ['session', 'week', 'day']
    .filter((k) => byKind.has(k))
    .map((k) => { const { kind, pct, resetsAt } = byKind.get(k); return { kind, pct, resetsAt }; });
  return windows.length ? { observedAt: now, windows } : null;
}

export function fetchGeminiQuota({ env = process.env, bin = agyBinOf(env), now = Date.now(), timeoutMs = 15000, runCli = null } = {}) {
  const invoke = runCli || ((cb) => execCli(GEMINI_CLI, bin, ['usage', '--json'], { timeout: timeoutMs, env: { ...process.env, ...env } }, cb));
  if (!runCli && isRetiredGeminiBin(bin)) return Promise.resolve({ ok: false, why: 'retired-binary' });
  return new Promise((resolve) => {
    invoke((err, stdout) => {
      if (err) {
        if (/^(ENOENT|EACCES|EINVAL)$/.test(String(err.code))) { resolve({ ok: false, why: 'no-binary' }); return; }
        const msg = `${String(err.message || '')}\n${String(stdout || '')}`;
        if (/not (?:logged|signed) in|unauthenticated|agy login|please sign in/i.test(msg)) { resolve({ ok: false, why: 'no-sign-in' }); return; }
        resolve({ ok: false, why: 'cli-error' });
        return;
      }
      let body;
      try { body = JSON.parse(String(stdout || '').trim()); } catch { resolve({ ok: false, why: 'bad-response' }); return; }
      const reading = quotaReading(body, { now });
      resolve(reading ? { ok: true, reading } : { ok: false, why: 'bad-response' });
    });
  });
}

export function createGeminiQuotaPoller({ run = fetchGeminiQuota, ...opts } = {}) {
  return createUsagePoller({ engine: 'gemini', label: 'Antigravity quota', run, quiet: ['no-sign-in', 'no-binary'], ...opts });
}

export function _resetGeminiQuotaForTests() { lastModel = null; }
