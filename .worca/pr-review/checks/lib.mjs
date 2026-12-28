import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchChrome, connect } from '../../../plugins/pr-review/ci/evidence/cdp.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const plain = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n);

export function readEnv() {
  const base = process.env.PR_REVIEW_BASE_URL;
  const out = process.env.PR_REVIEW_CHECKS_OUT;
  const chrome = process.env.CHROME_BIN;
  if (!base || !out) {
    console.error('PR_REVIEW_BASE_URL and PR_REVIEW_CHECKS_OUT are required');
    process.exit(2);
  }
  return { base, out, chrome, compare: process.env.PR_REVIEW_COMPARE_URL || null };
}

export function results(out) {
  const list = [];
  const add = (status) => (id, name, detail) => {
    list.push({ id, kind: 'functional', name, status, ...(detail ? { detail: plain(detail, 400) } : {}) });
  };
  return { list, pass: add('pass'), fail: add('fail'), warn: add('warn'), write: () => writeFileSync(out, JSON.stringify(list)) };
}

export function writeThenClean(r, ...cleanups) {
  try { r.write(); } catch (e) { console.error(`the result was not written: ${e.message}`); }
  for (const cleanup of cleanups) {
    try { cleanup(); } catch (e) { console.error(`cleanup failed: ${e.message}`); }
  }
}

export async function api(base, method, path, body) {
  try {
    const res = await fetch(new URL(path, base), {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json };
  } catch {
    return { status: 0, json: null };
  }
}

export async function waitFor(fn, ms = 20000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    let v = null;
    try { v = await fn(); } catch {}
    if (v) return v;
    await sleep(250);
  }
  return null;
}

export async function addProject(base, dir, label) {
  const suffix = randomBytes(4).toString('hex');
  const path = join(dir, `project-${suffix}`);
  mkdirSync(path, { recursive: true });
  execFileSync('git', ['init', '-q', path]);
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: path });
  const added = await api(base, 'POST', '/api/projects', { name: `${label}-${suffix}`, path });
  return { path, added };
}

export async function finishRun(base, projectDir, prompt) {
  const started = await api(base, 'POST', '/api/run', { projectDir, prompt });
  const runId = started.json?.runId;
  if (!runId) return { error: `the run was refused (status ${started.status})` };
  const live = async () => (await api(base, 'GET', `/api/ask/runs/${runId}`)).json;
  const asked = await waitFor(async () => (await live())?.live?.asking, 30000);
  if (!asked) return { runId, error: 'the run never reached its question' };
  const answered = await api(base, 'POST', '/api/answer', { runId, id: asked.id, payload: {} });
  if (answered.status !== 200) return { runId, error: `the answer was refused (status ${answered.status})` };
  const state = await waitFor(async () => {
    const d = (await live())?.state;
    return d && ['done', 'failed', 'stopped'].includes(d.status) ? d : null;
  }, 60000);
  return { runId, state, error: state ? null : 'the run did not finish' };
}

export function shapeOf(value, depth = 4) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return depth === 0 ? 'array' : value.length ? [shapeOf(value[0], depth - 1)] : [];
  if (typeof value === 'object') {
    if (depth === 0) return 'object';
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, shapeOf(value[k], depth - 1)]));
  }
  return typeof value;
}

export async function settledRead(read, { gap = 1000, tries = 8 } = {}) {
  let last = await read();
  for (let i = 0; i < tries; i += 1) {
    await new Promise((res) => setTimeout(res, gap));
    const next = await read();
    if (next.status === last.status && JSON.stringify(shapeOf(next.json)) === JSON.stringify(shapeOf(last.json))) return next;
    last = next;
  }
  return last;
}

function flatten(shape, path, leaves, empty) {
  if (Array.isArray(shape)) {
    leaves.set(path, 'array');
    if (shape.length === 0) empty.add(`${path}[]`);
    else flatten(shape[0], `${path}[]`, leaves, empty);
  } else if (shape !== null && typeof shape === 'object') {
    leaves.set(path, 'object');
    for (const [k, v] of Object.entries(shape)) flatten(v, `${path}.${k}`, leaves, empty);
  } else leaves.set(path, shape);
}

export function shapeDiff(a, b) {
  const la = new Map();
  const lb = new Map();
  const empty = new Set();
  flatten(a, '', la, empty);
  flatten(b, '', lb, empty);
  const skipped = (p) => [...empty].some((e) => p.startsWith(e));
  const underNull = (leaves, p) => [...leaves].some(([q, t]) => t === 'null' && p.startsWith(`${q}.`));
  const removed = [];
  const added = [];
  const changed = [];
  for (const [p, t] of la) {
    if (skipped(p)) continue;
    if (!lb.has(p)) { if (!underNull(lb, p)) removed.push(p); }
    else if (lb.get(p) !== t && t !== 'null' && lb.get(p) !== 'null') changed.push(p);
  }
  for (const p of lb.keys()) if (!la.has(p) && !skipped(p) && !underNull(la, p)) added.push(p);
  return { removed, added, changed };
}

export async function openBrowser(chromeBin, tmp) {
  const chrome = await launchChrome({ chrome: chromeBin, userDataDir: join(tmp, 'chrome') });
  let session = null;
  let send;
  try {
    session = await connect(chrome.wsUrl);
    const { targetId } = await session.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await session.send('Target.attachToTarget', { targetId, flatten: true });
    send = (method, params = {}) => session.send(method, params, sessionId);
    await send('Page.enable');
    await send('Runtime.enable');
  } catch (e) {
    try { session?.close(); } catch {}
    try { chrome.close(); } catch {}
    throw e;
  }
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.value;
  const ready = async () => { await sleep(300); await waitFor(async () => (await evaluate('document.readyState')) === 'complete', 15000); };
  return {
    evaluate,
    async goto(url) { await send('Page.navigate', { url }); await ready(); },
    async reload() { await send('Page.reload'); await ready(); },
    text: async () => String((await evaluate('document.body ? document.body.innerText : ""')) ?? ''),
    async has(needle, ms = 15000) { return Boolean(await waitFor(async () => (await this.text()).includes(needle), ms)); },
    close() {
      try { session.close(); } catch {}
      try { chrome.close(); } catch {}
    },
  };
}
