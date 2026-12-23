// test/gate-audit-actor.test.mjs — 6.3: a loop gate's audit line names who chose, not always "the user",
// and 2.1: a gate answer is exactly {decision: 'another' | 'continue'}.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { createOrchestrator, gateAnswer } from '../src/core/orchestrator.mjs';
import { gitDir } from './helpers/git-dir.mjs';

useTempHome(after);

test('the gate chooser: Away mode, a named person, the --yes run, else the user', () => {
  const orch = createOrchestrator({ projectDir: gitDir('gate-actor'), workflowId: 'wf_default', prompt: 'x', claude: { mock: true } });
  orch._answeredBy.set('gate-a', 'night-mode');
  orch._answeredBy.set('gate-b', 'ana');
  assert.equal(orch._gateChooser('gate-a'), 'Away mode');
  assert.equal(orch._gateChooser('gate-b'), 'ana');
  assert.equal(orch._gateChooser('gate-c'), 'the user');
  const yes = createOrchestrator({ projectDir: gitDir('gate-actor-yes'), workflowId: 'wf_default', prompt: 'x', claude: { mock: true }, auto: true });
  assert.equal(yes._gateChooser('gate-c'), 'the unattended run (--yes)');
});

test('gateAnswer accepts exactly another/continue; anything else leaves the question open', () => {
  assert.deepEqual(gateAnswer({ decision: 'another' }), { decision: 'another' });
  assert.deepEqual(gateAnswer({ decision: 'continue', extra: 1 }), { decision: 'continue' });
  for (const bad of [{}, null, 'continue', { decision: 'Another' }, { decision: 'yes' }, { answer: { decision: 'continue' } }]) {
    assert.equal(gateAnswer(bad), null, JSON.stringify(bad));
  }
});

test('3.6: three state writes failing in a row pause the run instead of running on with a frozen position', async () => {
  const orch = createOrchestrator({ projectDir: gitDir('persist-fail'), workflowId: 'wf_default', prompt: 'x', claude: { mock: true } });
  orch.pipeline = { id: 'p-x', dir: gitDir('persist-fail-dir') };
  orch.state.id = 'p-x';
  orch.state.status = 'running';
  let paused = null;
  orch._pauseFor = (reason, err, o) => { paused = { reason, detail: o?.detail }; return true; };
  orch._persistWrite = async () => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); };
  assert.equal(await orch._persist(), false);
  assert.equal(await orch._persist(), false);
  assert.equal(paused, null, 'one or two failures are tolerated');
  assert.equal(await orch._persist(), false);
  assert.equal(paused?.reason, 'error');
  assert.match(paused.detail, /could not save its state 3 times in a row.*ENOSPC/);
  // A write that works again resets the count.
  orch._persistWrite = async () => {};
  paused = null;
  assert.equal(await orch._persist(), true);
  orch._persistWrite = async () => { throw new Error('busy'); };
  await orch._persist();
  assert.equal(paused, null);
});

// Callers fire _persist() without a catch, so its own failure handling must not throw either.
test('a pause that throws while handling failed state writes still lets _persist() resolve', async () => {
  const orch = createOrchestrator({ projectDir: gitDir('persist-pause-throws'), workflowId: 'wf_default', prompt: 'x', claude: { mock: true } });
  orch.pipeline = { id: 'p-y', dir: gitDir('persist-pause-throws-dir') };
  orch.state.id = 'p-y';
  orch.state.status = 'running';
  orch._pauseFor = () => { throw new Error('pause blew up'); };
  orch._persistWrite = async () => { throw new Error('ENOSPC: no space left on device'); };
  for (let i = 0; i < 3; i++) assert.equal(await orch._persist(), false, `write ${i + 1}`);
  orch._log = () => { throw new Error('log blew up'); };
  orch._persistFailures = 0;
  assert.equal(await orch._persist(), false, 'a log that throws on the first failure');
});

// appendAudit and _persist never reject, so a `.catch(() => {})` after one only hides where real swallows are.
// Calls span lines, so the scan walks each call's parentheses (skipping strings and templates) to find its end.
function skipQuoted(src, i) {
  const q = src[i];
  for (i++; i < src.length; i++) {
    if (src[i] === '\\') { i++; continue; }
    if (src[i] === q) return i + 1;
  }
  return i;
}
function skipTemplate(src, i) {
  for (i++; i < src.length; i++) {
    if (src[i] === '\\') { i++; continue; }
    if (src[i] === '`') return i + 1;
    if (src[i] === '$' && src[i + 1] === '{') i = skipCode(src, i + 2, '}') - 1;
  }
  return i;
}
/** The index just past the bracket that closes the code starting at i, at depth 0. */
function skipCode(src, i, close) {
  let depth = 0;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"') { i = skipQuoted(src, i) - 1; continue; }
    if (c === '`') { i = skipTemplate(src, i) - 1; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) {
        if (c !== close) throw new Error(`unbalanced ${c} at ${i}`);
        return i + 1;
      }
      depth--;
    }
  }
  throw new Error('a call never closes');
}
const NOOP_TAIL = /^\s*\.catch\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/;
function noopTails(src) {
  const hits = [];
  for (const m of src.matchAll(/(?<![\w$])(?:appendAudit|(?:this|host)\._persist)\(/g)) {
    const lineStart = src.lastIndexOf('\n', m.index) + 1;
    const before = src.slice(lineStart, m.index);
    if (before.includes('//') || /^\s*\/?\*/.test(before)) continue;   // a call named in a comment
    const end = skipCode(src, m.index + m[0].length, ')');
    if (NOOP_TAIL.test(src.slice(end, end + 200))) hits.push(src.slice(0, m.index).split('\n').length);
  }
  return hits;
}

test('no `.catch(() => {})` follows an appendAudit( call, this._persist() or host._persist() in src or ui', () => {
  const sample = [
    'await appendAudit(this.pipeline.dir, `x ${a.map((b) => `(${b})`).join(\')\')}`).catch(() => {});',
    'appendAudit(dir,',
    "  'a (paren', { actor: by }).catch(() => {});",
    'await appendAudit(dir, line);',
    '// appendAudit(dir, x).catch(() => {});',
    'this._persist().catch(() => {});',
    'appendAuditById(id, x);',
    'host._persist().catch(() => {});',
  ].join('\n');
  assert.deepEqual(noopTails(sample), [1, 2, 6, 8], 'the scan finds one-line and multi-line tails, and only those');
  const root = join(import.meta.dirname, '..');
  const hits = [];
  for (const top of ['src', 'ui']) {
    for (const rel of readdirSync(join(root, top), { recursive: true })) {
      if (!/\.(mjs|js|cjs)$/.test(rel) || rel.split(/[\\/]/).includes('node_modules')) continue;
      const file = join(top, rel);
      const src = readFileSync(join(root, file), 'utf8');
      if (!/appendAudit\(|_persist\(/.test(src)) continue;
      for (const line of noopTails(src)) hits.push(`${file}:${line}`);
    }
  }
  assert.deepEqual(hits, [], `${hits.length} dead tails:\n${hits.join('\n')}`);
});
