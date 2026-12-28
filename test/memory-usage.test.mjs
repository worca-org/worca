import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { GLOBAL_SCOPE, projectScope } from '../src/core/memory-store.mjs';
import { createUsageTally, drainMemoryLoads, memoryLoadLogPath, MEMORY_LOADS_DIR, MEMORY_LOADS_FILE, noteBytesIndex } from '../src/core/memory-usage.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const HOOK = fileURLToPath(new URL('../src/core/memory-usage-hook.mjs', import.meta.url));
const DIRS = [
  { scope: GLOBAL_SCOPE, rel: 'global' },
  { scope: projectScope('demo-00000001'), rel: 'project' },
];

function runHook(log, event) {
  const r = spawnSync(process.execPath, [HOOK, log], { input: JSON.stringify(event), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout, '', 'the hook prints nothing');
}
const load = (cwd, rel, trigger, extra = {}) => ({
  session_id: 's-1', transcript_path: '/secret/transcript.jsonl', cwd, hook_event_name: 'InstructionsLoaded',
  file_path: join(cwd, '.claude', 'rules', 'worca', ...rel.split('/')), memory_type: 'Project', load_reason: 'path_glob_match',
  globs: ['src/billing'], trigger_file_path: trigger, ...extra,
});
const SHA = 'ab'.repeat(32);
const BYTES = () => noteBytesIndex({ files: [{ path: 'project/billing.md', bytes: 120, sha256: SHA }, { path: 'global/style.md', bytes: 40, sha256: SHA }] });
const hookLine = (f, extra = {}) => JSON.stringify({ f, r: 'path_glob_match', t: 'src/billing/a.js', a: null, s: false, ...extra });
const retainOpts = (over = {}) => ({ bytes: BYTES(), bytesFrom: 'frozen-set', executions: new Map(), drain: 'execution', hook: true, execEnv: 'local', ...over });
async function pipeWith(name, lines) {
  const pipe = tmpDir('worca-usage-keep-');
  await mkdir(join(pipe, MEMORY_LOADS_DIR), { recursive: true });
  if (name) await writeFile(join(pipe, MEMORY_LOADS_DIR, name), lines.map((l) => `${l}\n`).join(''));
  return pipe;
}
const keptRows = async (pipe) => (await readFile(join(pipe, MEMORY_LOADS_FILE), 'utf8')).split('\n').filter(Boolean)
  .flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
const loadsOf = (rows) => rows.filter((r) => r.type === 'load');
const drainsOf = (rows) => rows.filter((r) => r.type === 'drain');

test('U1: retention never changes the tally: the same hook file gives deep-equal events with and without retain', async () => {
  const lines = [hookLine('project/billing.md'), 'not json', hookLine('project/billing.md', { t: 'src/billing/b.js' }), hookLine('global/style.md', { t: null }), '{"f":"project/b.md","r":"session_start"}'];
  const a = await pipeWith('e1.jsonl', lines);
  const b = await pipeWith('e1.jsonl', lines);
  const ta = createUsageTally(); const tb = createUsageTally();
  await drainMemoryLoads(a, 'e1', DIRS, ta);
  await drainMemoryLoads(b, 'e1', DIRS, tb, { retain: retainOpts({ execution: { executionId: 'e1', nodeId: 'n1', role: 'implementer' } }) });
  assert.deepEqual(tb.events(), ta.events());
  assert.deepEqual(ta.events(), [
    { file: 'demo-00000001', note: 'project:billing', signal: 'hit', trigger: 'src/billing/a.js' },
    { file: 'global', note: 'global:style', signal: 'hit' },
  ]);
  assert.equal(existsSync(join(a, MEMORY_LOADS_FILE)), false, 'no retain, no file');
  assert.equal(loadsOf(await keptRows(b)).length, 3);
  for (const p of [a, b]) { assert.deepEqual(await readdir(join(p, MEMORY_LOADS_DIR)), []); await rm(p, { recursive: true, force: true }); }
});

test('U4 + U12: one execution\'s drain keeps one load row per raw event and one drain row, removes the hook file, tallies one hit per note; no private field', async () => {
  const cwd = tmpDir('worca-usage-cwd-');
  const pipe = await pipeWith(null, []);
  const log = memoryLoadLogPath(pipe, 'n_impl#1');
  runHook(log, load(cwd, 'project/billing.md', join(cwd, 'src', 'billing', 'a.js')));
  runHook(log, load(cwd, 'project/billing.md', join(cwd, 'src', 'billing', 'b.js'), { agent_id: 'a1', agent_type: 'Explore' }));
  runHook(log, load(cwd, 'global/style.md', '/elsewhere/x.js'));
  const tally = createUsageTally(); const appended = [];
  const res = await drainMemoryLoads(pipe, 'n_impl#1', DIRS, tally, { retain: retainOpts({
    execution: { executionId: 'n_impl#1', nodeId: 'n_impl', role: 'implementer' }, onAppended: (a) => appended.push(a) }) });
  const rows = await keptRows(pipe);
  const loads = loadsOf(rows);
  assert.deepEqual(loads.map((r) => r.n), [0, 1, 2]);
  assert.equal(new Set(loads.map((r) => r.claim)).size, 1);
  assert.deepEqual(loads.map((r) => [r.path, r.trigger, r.thread, r.agentType, r.bytes, r.executionId, r.execFile, r.role, r.late]), [
    ['project/billing.md', 'src/billing/a.js', 'main', null, 120, 'n_impl#1', 'n_impl_1', 'implementer', false],
    ['project/billing.md', 'src/billing/b.js', 'sub-agent', 'Explore', 120, 'n_impl#1', 'n_impl_1', 'implementer', false],
    ['global/style.md', null, 'main', null, 40, 'n_impl#1', 'n_impl_1', 'implementer', false],
  ]);
  const [d] = drainsOf(rows);
  assert.equal(drainsOf(rows).length, 1);
  assert.deepEqual({ ...d, drainedAt: 'T' }, {
    v: 1, type: 'drain', claim: loads[0].claim, drain: 'execution', executionId: 'n_impl#1', execFile: 'n_impl_1', nodeId: 'n_impl', role: 'implementer',
    hook: true, hookFile: 'claimed', execEnv: 'local', lines: 3, retained: 3, duplicates: 0, overCap: 0,
    refused: { oversize: 0, malformed: 0, reason: 0, unsafePath: 0 }, truncatedBytes: 0, bytesUnknown: 0, drainedAt: 'T',
  });
  assert.deepEqual([res.claims, res.lines, res.retained, res.retainError, res.full], [1, 3, 3, null, false]);
  assert.deepEqual(appended, [{ created: true }]);
  assert.deepEqual(await readdir(join(pipe, MEMORY_LOADS_DIR)), [], 'the hook file and its claim are gone, so is the lock');
  assert.deepEqual(tally.events().map((e) => e.note), ['project:billing', 'global:style'], 'one hit per note');
  const text = JSON.stringify(rows.map(({ claim, sha256, ...r }) => r));
  for (const s of [cwd, '/secret/', 's-1', 'a1', 'Round half even', '/elsewhere']) assert.ok(!text.includes(s), s);
  await drainMemoryLoads(pipe, 'n_rev#1', DIRS, createUsageTally(), { retain: retainOpts({ execution: { executionId: 'n_rev#1', nodeId: 'n_rev', role: 'reviewer' } }) });
  await drainMemoryLoads(pipe, 'n_x#1', DIRS, createUsageTally(), { retain: retainOpts({ hook: false, execution: { executionId: 'n_x#1', nodeId: 'n_x', role: null } }) });
  const after = drainsOf(await keptRows(pipe));
  assert.deepEqual(after.slice(1).map((r) => [r.claim, r.hookFile, r.executionId, r.hook, r.lines]), [[null, 'absent', 'n_rev#1', true, 0]]);
  await rm(pipe, { recursive: true, force: true }); await rm(cwd, { recursive: true, force: true });
});

test('U16: a hook file over the read cap still tallies every line past it; only the kept rows are capped', async () => {
  const notes = ['project/billing.md', 'project/billing.md', 'project/n2.md', 'project/n3.md', 'project/n4.md', 'project/n5.md'];
  const lines = notes.map((n, i) => hookLine(n, { t: `src/f${i}.js` }));
  const tallyOf = async (opts) => {
    const pipe = await pipeWith('e1.jsonl', lines);
    const tally = createUsageTally();
    const res = await drainMemoryLoads(pipe, 'e1', DIRS, tally, opts(pipe));
    const rows = opts.retained ? await keptRows(pipe) : null;
    await rm(pipe, { recursive: true, force: true });
    return { hits: tally.events().map((e) => e.note).sort(), res, rows };
  };
  const capped = await tallyOf(() => ({ hookFileMax: lines[0].length * 2 + 10, retain: retainOpts({ execution: { executionId: 'e1', nodeId: 'n1', role: 'x' } }) }));
  const whole = await tallyOf(() => ({}));
  assert.ok(capped.res.truncatedBytes > 0);
  assert.equal(capped.res.lines, 2, 'rows come from the capped prefix only');
  assert.deepEqual(capped.hits, whole.hits, 'the cap never changes the tally');
  assert.equal(whole.hits.length, 5);
  const plain = await tallyOf(() => ({ hookFileMax: lines[0].length * 2 + 10 }));
  assert.deepEqual(plain.hits, whole.hits);
});
