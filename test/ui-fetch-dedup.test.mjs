import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dedupeFetch, dedupKey, installFetchDedup, DEDUP_PATHS } from '../ui/public/fetch-dedup.mjs';

const ORIGIN = 'http://127.0.0.1:4317';

function gatedFetch() {
  const calls = [];
  const waiting = [];
  const fn = (input, init) => {
    calls.push({ url: String(input), method: init?.method || 'GET' });
    return new Promise((resolve) => waiting.push(() => resolve(new Response(JSON.stringify({ n: calls.length }), { headers: { 'content-type': 'application/json' } }))));
  };
  return { fn, calls, release: (count = waiting.length) => { for (const answer of waiting.splice(0, count)) answer(); } };
}

test('concurrent GETs of one list share one request, and each caller reads its own body', async () => {
  const g = gatedFetch();
  const f = dedupeFetch(g.fn, { origin: ORIGIN });
  const ps = [f('/api/projects'), f('/api/projects'), f(`${ORIGIN}/api/projects`)];
  await Promise.resolve();
  g.release();
  const bodies = await Promise.all(ps.map(async (p) => (await p).json()));
  assert.equal(g.calls.length, 1);
  assert.deepEqual(bodies, [{ n: 1 }, { n: 1 }, { n: 1 }]);
  assert.equal(f.dedupStats().shared, 2);
});

test('a caller that reads its answer at once leaves a body for the one that joined it', async () => {
  const g = gatedFetch();
  const f = dedupeFetch(g.fn, { origin: ORIGIN });
  const read = async () => (await f('/api/projects')).json();
  const both = [read(), read()];
  await Promise.resolve(); g.release();
  assert.deepEqual(await Promise.all(both), [{ n: 1 }, { n: 1 }]);
});

test('a call that is aborted fails nobody else: one with its own signal is never shared', async () => {
  const f = dedupeFetch((input, init) => new Promise((resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    setImmediate(() => resolve(new Response('[]')));
  }), { origin: ORIGIN });
  const ctl = new AbortController();
  const calls = [f('/api/guardrails', { signal: ctl.signal }), f('/api/guardrails')];
  await Promise.resolve(); await Promise.resolve();
  ctl.abort();
  assert.deepEqual((await Promise.allSettled(calls)).map((c) => c.status), ['rejected', 'fulfilled']);
});

test('a GET asked after the answer arrived goes to the server (no cache)', async () => {
  const g = gatedFetch();
  const f = dedupeFetch(g.fn, { origin: ORIGIN });
  const a = f('/api/workflows'); await Promise.resolve(); g.release(); await (await a).json();
  const b = f('/api/workflows'); await Promise.resolve(); g.release(); await (await b).json();
  assert.equal(g.calls.length, 2);
});

test('the query is part of the key: two workspaces\' run defaults are two requests', async () => {
  const g = gatedFetch();
  const f = dedupeFetch(g.fn, { origin: ORIGIN });
  const ps = [f('/api/run-defaults?workspaceId=a'), f('/api/run-defaults?workspaceId=b'), f('/api/run-defaults?workspaceId=a')];
  await Promise.resolve(); g.release(); await Promise.all(ps);
  assert.deepEqual(g.calls.map((c) => c.url), ['/api/run-defaults?workspaceId=a', '/api/run-defaults?workspaceId=b']);
});

test('a write in between: the GET asked after it starts afresh instead of joining the older one', async () => {
  const g = gatedFetch();
  const f = dedupeFetch(g.fn, { origin: ORIGIN });
  const before = f('/api/projects');
  await Promise.resolve();
  const write = f('/api/projects', { method: 'POST', body: '{}' });
  const after = f('/api/projects');
  await Promise.resolve(); g.release();
  await Promise.all([before, write, after]);
  assert.deepEqual(g.calls.map((c) => `${c.method} ${c.url}`), ['GET /api/projects', 'POST /api/projects', 'GET /api/projects']);
});

test('only the listed paths, plain GETs, are shared', async () => {
  const g = gatedFetch();
  const f = dedupeFetch(g.fn, { origin: ORIGIN });
  const ctl = new AbortController();
  const ps = [
    f('/api/history'), f('/api/history'),
    f('/api/guardrails', { signal: ctl.signal }), f('/api/guardrails', { headers: { 'x-a': '1' } }),
    f('/api/projects', { cache: 'no-store' }),
    f('http://elsewhere.example/api/projects'), f('http://elsewhere.example/api/projects'),
  ];
  await Promise.resolve(); g.release(); await Promise.all(ps);
  assert.equal(g.calls.length, 7);
});

test('a double without clone() is not shared: the joiner asks on its own', async () => {
  const calls = [];
  const f = dedupeFetch(async (u) => { calls.push(u); await null; return { ok: true, json: async () => ({}) }; }, { origin: ORIGIN });
  const [a, b] = await Promise.all([f('/api/workspaces'), f('/api/workspaces')]);
  assert.equal(typeof a.json, 'function');
  assert.equal(typeof b.json, 'function');
  assert.equal(calls.length, 2);
});

test('dedupKey and installFetchDedup', () => {
  assert.equal(dedupKey('/api/projects?x=1', ORIGIN), '/api/projects?x=1');
  assert.equal(dedupKey('/api/projects/abc', ORIGIN), null);
  assert.equal(dedupKey(null, ORIGIN), null);
  assert.ok(DEDUP_PATHS.includes('/api/run-defaults'));
  const win = { fetch: async () => new Response('{}'), location: { origin: ORIGIN } };
  installFetchDedup(win);
  const once = win.fetch;
  assert.equal(typeof once.dedupStats, 'function');
  installFetchDedup(win);
  assert.equal(win.fetch, once, 'idempotent');
});

test('a GET asked while a write runs, and still unanswered, is not joined by a GET asked after the write settled', async () => {
  const g = gatedFetch();
  const f = dedupeFetch(g.fn, { origin: ORIGIN });
  const write = f('/api/projects', { method: 'POST', body: '{}' });
  await Promise.resolve(); await Promise.resolve();
  const during = f('/api/projects');
  await Promise.resolve(); await Promise.resolve();
  g.release(1); await write;
  await new Promise((r) => setTimeout(r, 0));
  const later = f('/api/projects');
  await Promise.resolve(); await Promise.resolve(); g.release();
  await Promise.all([during, later]);
  assert.deepEqual(g.calls.map((c) => `${c.method} ${c.url}`), ['POST /api/projects', 'GET /api/projects', 'GET /api/projects']);
});

test('dedupInvalidate (a server push that a list changed): the next GET asks afresh instead of joining', async () => {
  const g = gatedFetch();
  const f = dedupeFetch(g.fn, { origin: ORIGIN });
  const before = f('/api/workspaces');
  await Promise.resolve();
  f.dedupInvalidate();
  const after = f('/api/workspaces');
  await Promise.resolve(); g.release();
  await Promise.all([before, after]);
  assert.equal(g.calls.length, 2);
});
