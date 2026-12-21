// test/boot-steps.test.mjs
// The two boot helpers of ui/server.mjs (src/core/boot-steps.mjs):
//   - runBootStep keeps one boot sweep's result in the summary and turns its failure into one log line, so the
//     next sweep still runs. A step that does its work synchronously finishes before the call returns: the
//     sweeps that must run before bootMaintenance's first await stay before it.
//   - startQuietly starts one background loop after listen; a throw or a rejection is one line, never a crash.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runBootStep, startQuietly } from '../src/core/boot-steps.mjs';

// Collects console.error lines for the duration of fn.
async function errors(fn) {
  const lines = [];
  const real = console.error;
  console.error = (...a) => { lines.push(a.join(' ')); };
  try { await fn(); } finally { console.error = real; }
  return lines;
}

test('runBootStep: a synchronous step is kept before the call returns, and the call returns no promise', async () => {
  const summary = { bench: null };
  let out;
  const lines = await errors(() => { out = runBootStep(summary, { key: 'bench', label: 'bench sweep', run: () => ({ removed: 2 }) }); });
  assert.equal(out, undefined);
  assert.deepEqual(summary.bench, { removed: 2 });
  assert.deepEqual(lines, []);
});

test('runBootStep: an async step is awaited, then kept', async () => {
  const summary = { repoLooks: null };
  const pending = runBootStep(summary, { key: 'repoLooks', label: 'repo-look sweep', run: async () => ({ removed: [], failed: [] }) });
  assert.equal(typeof pending?.then, 'function');
  assert.equal(summary.repoLooks, null, 'not before the step settles');
  await pending;
  assert.deepEqual(summary.repoLooks, { removed: [], failed: [] });
});

test('runBootStep: what report returns is kept; a report that only logs keeps the result', async () => {
  const summary = { bench: null, askWorktrees: null };
  await runBootStep(summary, { key: 'bench', label: 'bench sweep', run: async () => ['a', 'b'], report: (removed) => ({ removed: removed.length }) });
  assert.deepEqual(summary.bench, { removed: 2 });
  const seen = [];
  await runBootStep(summary, { key: 'askWorktrees', label: 'ask-worktree sweep', run: async () => ({ failed: 1 }), report: (r) => { seen.push(r); } });
  assert.deepEqual(seen, [{ failed: 1 }], 'report gets the result');
  assert.deepEqual(summary.askWorktrees, { failed: 1 });
});

test('runBootStep: a step with no key runs and keeps nothing', async () => {
  const summary = {};
  let ran = 0;
  await runBootStep(summary, { label: 'MCP registry reconcile', run: async () => { ran += 1; return 'x'; } });
  assert.equal(ran, 1);
  assert.deepEqual(summary, {});
});

test('runBootStep: a throw or a rejection is one error line naming the step; the fallback is kept, else the key is left', async () => {
  const summary = { bench: null, ask: null, legacy: 'untouched' };
  const lines = await errors(async () => {
    runBootStep(summary, { key: 'ask', label: 'ask sweep', run: () => { throw new Error('db is locked\nat x'); }, fallback: { interrupted: 0, emptyThreads: 0 } });
    await runBootStep(summary, { key: 'bench', label: 'bench sweep', run: async () => { throw new Error('EACCES'); }, fallback: { removed: 0 } });
    await runBootStep(summary, { key: 'legacy', label: 'legacy sweep', run: () => Promise.reject('plain text') });
  });
  assert.deepEqual(summary, { bench: { removed: 0 }, ask: { interrupted: 0, emptyThreads: 0 }, legacy: 'untouched' });
  assert.deepEqual(lines, [
    '[worca-ui] ask sweep failed: db is locked\nat x',
    '[worca-ui] bench sweep failed: EACCES',
    '[worca-ui] legacy sweep failed: plain text',
  ]);
});

test('runBootStep: a report that throws counts as the step failing', async () => {
  const summary = { repoLooks: null };
  const lines = await errors(() => runBootStep(summary, {
    key: 'repoLooks', label: 'repo-look sweep', run: async () => ({}), report: (r) => { throw new Error(`no removed in ${JSON.stringify(r)}`); }, fallback: 'fell back',
  }));
  assert.equal(summary.repoLooks, 'fell back');
  assert.deepEqual(lines, ['[worca-ui] repo-look sweep failed: no removed in {}']);
});

test('startQuietly: a throw or a rejection is one line on the given log; log null keeps it silent', async () => {
  const said = [];
  const log = (m) => said.push(m);
  assert.equal(startQuietly('PR watch', () => 'started', { log }), 'started', 'the starter\'s own answer comes back');
  assert.equal(startQuietly('scheduler', () => { throw new Error('boom\nstack'); }, { log }), undefined);
  await startQuietly('model bridge', () => Promise.reject(new Error('port taken')), { log });
  assert.equal(startQuietly('secrets probe', () => { throw new Error('hidden'); }, { log: null }), undefined);
  await startQuietly('secrets probe', async () => { throw new Error('hidden'); }, { log: null });
  assert.deepEqual(said, ['[worca-ui] scheduler: boom', '[worca-ui] model bridge: port taken']);
});

test('startQuietly: the default log is console.warn', () => {
  const said = [];
  const real = console.warn;
  console.warn = (m) => said.push(m);
  try { startQuietly('network watch', () => { throw new Error('no route'); }); } finally { console.warn = real; }
  assert.deepEqual(said, ['[worca-ui] network watch: no route']);
});
