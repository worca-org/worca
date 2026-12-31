import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { AGY_CHAT_MIN_VERSION as MIN_AGY_VERSION } from '../../../src/core/engines/gemini.mjs';

function which(bin) {
  const r = spawnSync('/bin/sh', ['-c', `command -v ${bin}`], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

export function agyVersionAtLeast(actual, min = MIN_AGY_VERSION) {
  const a = /(\d+)\.(\d+)\.(\d+)/.exec(String(actual || ''));
  const b = /(\d+)\.(\d+)\.(\d+)/.exec(min);
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) {
    if (Number(a[i]) !== Number(b[i])) return Number(a[i]) > Number(b[i]);
  }
  return true;
}

export default {
  engine: 'gemini',
  binEnv: 'WORCA_AGY_BIN',
  realBin: () => process.env.LIVE_AGY_REAL || which('agy'),
  realHome: () => process.env.LIVE_REAL_HOME || homedir(),
  models: {
    cheap: 'gemini-4-hydrogen-low',
    mid: 'gemini-4-hydrogen-low',
    top: 'gemini-4-hydrogen-low',
    matrix: ['gemini-4-hydrogen-low'],
  },
  expectInitModel: () => /.*/,

  preflight() {
    const bin = this.realBin();
    if (!bin) return { ok: false, reason: 'agy not on PATH' };
    const env = { ...process.env, HOME: this.realHome() };
    const v = spawnSync(bin, ['--version'], { encoding: 'utf8', env });
    const version = `${v.stdout || ''}${v.stderr || ''}`.trim();
    if (v.status !== 0) return { ok: false, reason: `agy --version: ${version}`.slice(0, 300) };
    if (!agyVersionAtLeast(version)) return { ok: false, reason: `agy ${version} is older than ${MIN_AGY_VERSION}` };
    const m = spawnSync(bin, ['models'], { encoding: 'utf8', env, timeout: 30000 });
    if (m.status !== 0) return { ok: false, reason: `agy models (signed in?): ${(m.stdout || '') + (m.stderr || '')}`.slice(0, 300) };
    return { ok: true, version, auth: 'agy models listed', bin };
  },

  parseWire(text) {
    const w = { lines: 0, bad: 0, inits: [], sessionIds: [], results: [], tools: [], subagentSpawns: 0, hookEvents: [], apiRetries: 0, rateLimits: [], childInits: 0 };
    let failed = null; let usage = null;
    for (const line of String(text || '').split('\n')) {
      if (!line.trim()) continue;
      w.lines++;
      let e;
      try { e = JSON.parse(line); } catch { w.bad++; continue; }
      if (e.event === 'init') {
        const cid = e.conversation_id || e.init?.conversation_id || null;
        if (cid) w.sessionIds.push(cid);
        w.inits.push({ model: e.init?.model || null, sessionId: cid, parent: null, toolCount: Array.isArray(e.init?.tools) ? e.init.tools.length : null });
      } else if (e.event === 'step_update' && e.step_update?.step_type === 'tool') {
        const su = e.step_update;
        const info = su.tool || su.tool_call || su;
        const name = info.name || info.tool_name || su.name;
        if (name) w.tools.push({ name, input: info.params || info.input || info.args || {}, parent: null, done: su.status === 'done' || su.status === 'completed' });
      } else if (e.event === 'error') failed = e;
      else if (e.event === 'result') { usage = e.usage || e.result?.usage || usage; if (e.error || e.result?.error) failed = e; }
    }
    w.result = { subtype: failed ? 'error' : 'success', isError: !!failed, costUsd: null, usage, text: failed ? JSON.stringify(failed).slice(0, 400) : null };
    w.results = [w.result];
    w.mainInit = w.inits[0] || null;
    return w;
  },

  isProbe(rec) { const a = rec.args; return a[0] === '--version' || a[0] === 'models' || a[0] === 'login' || a[0] === '--help' || a.length === 0; },
  callSite(rec) {
    if (this.isProbe(rec)) return `probe:${rec.args.slice(0, 2).join(' ')}`;
    const p = rec.stdin || rec.args[rec.args.length - 1] || '';
    return `agy | ${(String(p).split('\n').find((l) => l.trim()) || '').trim().replace(/\d+/g, 'N').slice(0, 60)}`;
  },
  argvShape(rec, mask) { return rec.args.map((x) => (x.length > 200 ? `<TEXT ${x.length}ch>` : mask(x))); },
};
