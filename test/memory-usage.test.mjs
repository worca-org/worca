import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { rmSync, existsSync, realpathSync } from 'node:fs';
import { join, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { seedQuickFix } from './helpers/engines.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { runAgentExecution } from '../src/core/graph/executor.mjs';
import { memoryWriteKey } from '../src/core/run-memory.mjs';
import { memoryRoot, writeMemory, GLOBAL_SCOPE, projectScope } from '../src/core/memory-store.mjs';
import { projectKey } from '../src/core/store.mjs';
import { buildSettingsPayload, buildClaudeArgs } from '../src/core/engines/claude.mjs';
import { _runOptsForTests as runOpts } from '../src/core/phases.mjs';
import {
  memoryUsageRoot, memoryUsageHookEntry, noteOfMemoryRel, noteOfReadMemory, createUsageTally, drainMemoryLoads,
  recordMemoryUsage, memoryLoadLogPath, MEMORY_LOADS_DIR, MEMORY_LOADS_FILE, MEMORY_LOADS_KIND, MEMORY_LOADS_SUMMARY_RESERVE,
  MEMORY_LOAD_LINE_MAX, noteBytesIndex, parseMemoryLoadLine, appendMemoryLoadRows,
} from '../src/core/memory-usage.mjs';
import { RESPELLED, respelledTmpDir, tmpDir } from './helpers/tmp.mjs';
import { frozenManifest } from '../src/core/memory-sync.mjs';
import fs, { appendFileSync, mkdirSync, symlinkSync, writeFileSync, readFileSync, lstatSync, statSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { RunHarness } from '../src/core/run-harness.mjs';
import { listArtifacts, listRunArtifacts, resolveIndexedArtifactForRow, findPipelineRowById, readPipelineForResume } from '../src/core/artifacts.mjs';

useTempHome(after);
let sandboxHome; const prevEnv = {};
const HERMETIC_ROOT = tmpDir('worca-usage-proot-');
before(async () => {
  sandboxHome = tmpDir('worca-usage-home-');
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_PROJECTS_ROOT', 'WORCA_RUN_ROOT']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome; process.env.USERPROFILE = sandboxHome;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  process.env.WORCA_PROJECTS_ROOT = HERMETIC_ROOT;
  delete process.env.WORCA_RUN_ROOT;
  await seedQuickFix();
});
after(async () => {
  for (const k of Object.keys(prevEnv)) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(sandboxHome, { recursive: true, force: true });
  rmSync(HERMETIC_ROOT, { recursive: true, force: true });
});

const HOOK = fileURLToPath(new URL('../src/core/memory-usage-hook.mjs', import.meta.url));
const CAPS = { hardBytesPerFile: 32768 };
const NOW = '2026-10-24T10:00:00.000Z';
const SCOPED = '---\nname: billing\ndescription: Billing rules\npaths: src/billing/**\n---\nRound half even.\n';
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
function feedRead(orch, ctx, file, id) {
  const attr = { nodeId: ctx.nodeId, executionId: ctx.executionId, cycle: ctx.ordinal };
  orch._onAgentEvent('implementer', { type: 'assistant', text: '', raw: { type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: file } }] } } }, attr);
}
const usageOf = async (file) => JSON.parse(await readFile(file === 'global' ? join(memoryUsageRoot(), 'global.json') : join(memoryUsageRoot(), 'projects', `${file}.json`), 'utf8'));

test('settings payload: the InstructionsLoaded hook joins worca\'s ONE --settings payload only when asked, path_glob_match only, beside the host guard', () => {
  assert.equal(buildSettingsPayload(null), null, 'no log ⇒ nothing to carry');
  const s = buildSettingsPayload(null, { memoryLoadLog: '/run/memory-loads/e1.jsonl' });
  assert.deepEqual(Object.keys(s.settings.hooks), ['InstructionsLoaded']);
  const [entry] = s.settings.hooks.InstructionsLoaded;
  assert.equal(entry.matcher, 'path_glob_match');
  assert.match(entry.hooks[0].command, /memory-usage-hook\.mjs" "\/run\/memory-loads\/e1\.jsonl"$/);
  assert.equal(s.hook, false, 'never --include-hook-events');
  const both = buildSettingsPayload({ deny: ['Bash(curl:*)'] }, { hostGuard: true, memoryLoadLog: '/l.jsonl', extraSettings: { hooks: { InstructionsLoaded: [] } } });
  assert.equal(both.settings.hooks.InstructionsLoaded.length, 1, 'a caller cannot set hooks; ours is the only one');
  assert.ok(both.settings.hooks.PreToolUse?.length, 'the host guard stays');
  assert.deepEqual(both.settings.permissions, { deny: ['Bash(curl:*)'] });
  const base = { prompt: 'p', permissionMode: 'acceptEdits' };
  assert.deepEqual(buildClaudeArgs({ ...base, memoryLoadLog: undefined }), buildClaudeArgs(base), 'absent ⇒ byte-identical argv');
  const args = buildClaudeArgs({ ...base, memoryLoadLog: '/l.jsonl' });
  assert.ok(!args.includes('--include-hook-events'));
  assert.match(args[args.indexOf('--settings') + 1], /InstructionsLoaded/);
  assert.equal(runOpts({ projectDir: '/w' }, { role: 'x', prompt: 'p' }).memoryLoadLog, undefined);
  assert.equal(runOpts({ projectDir: '/w', memoryLoadLog: '/l.jsonl' }, { role: 'x', prompt: 'p' }).memoryLoadLog, '/l.jsonl');
  assert.deepEqual(memoryUsageHookEntry('C:\\r\\l.jsonl').hooks[0].command.endsWith('"C:/r/l.jsonl"'), true, 'forward slashes, like the host guard');
});

test('hook script: one address-only line per path_glob_match load; session_start and non-worca rules write nothing; a trigger outside the cwd is dropped', async () => {
  const cwd = tmpDir('worca-usage-cwd-');
  const log = join(cwd, 'pipe', MEMORY_LOADS_DIR, 'e1.jsonl');
  runHook(log, load(cwd, 'project/billing.md', join(cwd, 'src', 'billing', 'a.js'), { agent_id: 'a1', agent_type: 'Explore' }));
  runHook(log, load(cwd, 'team/x.md', '/elsewhere/secret.js'));
  runHook(log, { ...load(cwd, 'project/always.md', null), load_reason: 'session_start' });
  runHook(log, { ...load(cwd, 'x', null), file_path: join(cwd, '.claude', 'rules', 'mine.md') });
  runHook(log, { garbage: true });
  const lines = (await readFile(log, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines, [
    { f: 'project/billing.md', r: 'path_glob_match', t: 'src/billing/a.js', a: 'Explore', s: true },
    { f: 'team/x.md', r: 'path_glob_match', t: null, a: null, s: false },
  ]);
  assert.ok(!(await readFile(log, 'utf8')).includes(cwd), 'no absolute path, no transcript path, no session id');
  assert.ok(!(await readFile(log, 'utf8')).includes('a1'), 'a sub-agent is a bit, never its agent_id');
  await rm(cwd, { recursive: true, force: true });
});

test('note addresses: rules and writable copies map per layer; Ask read_memory results map to the same keys', () => {
  assert.deepEqual(noteOfMemoryRel('global/style.md', DIRS), { file: 'global', note: 'global:style' });
  assert.deepEqual(noteOfMemoryRel('project/lesson.md', DIRS), { file: 'demo-00000001', note: 'project:lesson' });
  assert.deepEqual(noteOfMemoryRel('team/shared.md', DIRS), { file: 'demo-00000001', note: 'team:shared' });
  const ws = [{ scope: GLOBAL_SCOPE, rel: 'global' }, { scope: projectScope('a-1'), rel: 'projects/a-1' }];
  assert.deepEqual(noteOfMemoryRel('projects/a-1/n.md', ws), { file: 'a-1', note: 'project:n' });
  assert.deepEqual(noteOfMemoryRel('team/a-1/n.md', ws), { file: 'a-1', note: 'team:n' });
  for (const bad of ['notes.md', 'global/x.txt', 'projects/zz/n.md', 'team/n.md', '', null]) assert.equal(noteOfMemoryRel(bad, ws), null, String(bad));
  assert.deepEqual(noteOfReadMemory({ scope: 'project', projectKey: 'a-1', name: 'n', layer: 'team' }), { file: 'a-1', note: 'team:n' });
  assert.deepEqual(noteOfReadMemory({ scope: 'global', name: 'g' }), { file: 'global', note: 'global:g' });
  assert.equal(noteOfReadMemory({ scope: 'project', name: 'n' }), null);
});

test('drain + merge: a hook file is read once and removed, repeats count once, buckets age out after 90 days, triggers keep the last 5', async () => {
  await rm(memoryUsageRoot(), { recursive: true, force: true });
  const pipe = tmpDir('worca-usage-pipe-');
  const log = memoryLoadLogPath(pipe, 'n_impl#1');
  await mkdir(join(pipe, MEMORY_LOADS_DIR), { recursive: true });
  await writeFile(log, '{"f":"project/b.md","r":"path_glob_match","t":"src/b/1.js"}\nnot json\n{"f":"project/b.md","r":"path_glob_match","t":"src/b/2.js"}\n{"f":"project/b.md","r":"session_start"}\n');
  const tally = createUsageTally();
  await drainMemoryLoads(pipe, 'n_impl#1', DIRS, tally);
  assert.equal(existsSync(log), false, 'removed once read');
  assert.equal(tally.add({ file: 'demo-00000001', note: 'project:b' }, 'hit'), false, 'already counted in this execution');
  tally.add({ file: 'demo-00000001', note: 'project:b' }, 'read');
  tally.add({ file: 'demo-00000001', note: 'project:b' }, 'read');
  assert.equal(tally.size, 2);
  const old = Date.parse('2026-07-01T00:00:00Z');
  await recordMemoryUsage([{ file: 'demo-00000001', note: 'project:b', signal: 'hit', trigger: 'src/old.js' }], { now: old });
  for (let i = 0; i < 6; i += 1) await recordMemoryUsage([{ file: 'demo-00000001', note: 'project:b', signal: 'hit', trigger: `src/t${i}.js` }], { now: Date.parse(NOW) });
  await recordMemoryUsage(tally.events(), { now: Date.parse(NOW) });
  const doc = await usageOf('demo-00000001');
  assert.equal(doc.schema, 1);
  const n = doc.notes['project:b'];
  assert.deepEqual(Object.keys(n.days), ['2026-10-24'], 'July aged out (90 days)');
  assert.deepEqual(n.days['2026-10-24'], { hit: 7, read: 1, edit: 0 });
  assert.equal(n.triggers.length, 5);
  assert.equal(n.triggers[0], 'src/b/1.js', 'newest first; the first trigger of an execution is kept');
  await rm(pipe, { recursive: true, force: true });
});

// ── Retained load rows (memory-loads.ndjson, measurement M1) ─────────────────────────────────────────────────────────
const SHA = 'ab'.repeat(32);
const BYTES = () => noteBytesIndex({ files: [{ path: 'project/billing.md', bytes: 120, sha256: SHA }, { path: 'global/style.md', bytes: 40, sha256: SHA }] });
const hookLine = (f, extra = {}) => JSON.stringify({ f, r: 'path_glob_match', t: 'src/billing/a.js', a: null, s: false, ...extra });
const retainOpts = (over = {}) => ({ bytes: BYTES(), bytesFrom: 'frozen-set', executions: new Map(), drain: 'execution', hook: true, execEnv: 'local', ...over });
/** A pipeline dir whose memory-loads/ holds `name` with `lines` (each ended by a newline). */
async function pipeWith(name, lines) {
  const pipe = tmpDir('worca-usage-keep-');
  await mkdir(join(pipe, MEMORY_LOADS_DIR), { recursive: true });
  if (name) await writeFile(join(pipe, MEMORY_LOADS_DIR, name), lines.map((l) => `${l}\n`).join(''));
  return pipe;
}
/** The retained rows a reader that skips bad lines sees. */
const keptRows = async (pipe) => (await readFile(join(pipe, MEMORY_LOADS_FILE), 'utf8')).split('\n').filter(Boolean)
  .flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
const loadsOf = (rows) => rows.filter((r) => r.type === 'load');
const drainsOf = (rows) => rows.filter((r) => r.type === 'drain');
/** Replace fs.promises.<name> for the module's named imports (memory-sync's rig). */
async function withFsHook(name, wrap, fn) {
  const real = fs.promises[name];
  fs.promises[name] = wrap(real); syncBuiltinESMExports();
  try { return await fn(); } finally { fs.promises[name] = real; syncBuiltinESMExports(); }
}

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

test('U2: parseMemoryLoadLine keeps addresses and sizes only, and refuses what is not a safe load', () => {
  const ctx = { dirs: DIRS, bytes: BYTES(), bytesFrom: 'frozen-set', at: NOW, drain: 'execution', claim: 'c1', n: 0, late: false,
    execution: { executionId: 'n_impl#1', execFile: 'n_impl_1', nodeId: 'n_impl', role: 'implementer' } };
  const ok = (line, over = {}) => { const r = parseMemoryLoadLine(line, { ...ctx, ...over }); assert.equal(r.ok, true, JSON.stringify(r)); return r.row; };
  const refused = (line) => parseMemoryLoadLine(line, ctx).reason;
  assert.deepEqual(ok(hookLine('project/billing.md', { a: 'Explore', s: true })), {
    v: 1, type: 'load', claim: 'c1', n: 0, drain: 'execution', late: false,
    executionId: 'n_impl#1', execFile: 'n_impl_1', nodeId: 'n_impl', role: 'implementer',
    path: 'project/billing.md', note: 'project:billing', scope: 'project', projectKey: 'demo-00000001',
    bytes: 120, sha256: SHA.slice(0, 12), bytesFrom: 'frozen-set',
    trigger: 'src/billing/a.js', triggerState: 'relative',
    thread: 'sub-agent', agentType: 'Explore', agentInstance: 'unknown', drainedAt: NOW,
  });
  const team = ok(hookLine('team/shared.md'));
  assert.deepEqual([team.note, team.scope, team.projectKey, team.thread], ['team:shared', 'team', 'demo-00000001', 'main']);
  const glob = ok(hookLine('global/style.md'), { n: 1 });
  assert.deepEqual([glob.note, glob.scope, glob.projectKey, glob.bytes, glob.n], ['global:style', 'global', null, 40, 1]);
  // two loads of one note in one execution are two rows
  assert.deepEqual([ok(hookLine('project/billing.md'), { n: 3 }).n, ok(hookLine('project/billing.md'), { n: 4 }).n], [3, 4]);
  for (const bad of ['not json', '[1]', '"x"', 'null']) assert.equal(refused(bad), 'malformed', bad);
  assert.equal(refused(hookLine('project/billing.md', { t: `src/${'x'.repeat(5000)}.js` })), 'oversize');
  assert.ok(MEMORY_LOAD_LINE_MAX === 4096);
  assert.equal(refused(JSON.stringify({ f: 'project/billing.md', r: 'session_start' })), 'reason');
  for (const f of ['../x.md', '/abs.md', 'x.txt', 3, 'a//b.md', `${'a/'.repeat(200)}x.md`]) assert.equal(refused(hookLine(f)), 'unsafe-path', String(f));
  const stray = ok(hookLine('projects/zz/n.md'));
  assert.deepEqual([stray.note, stray.scope, stray.projectKey, stray.bytes, stray.bytesFrom], [null, null, null, null, 'unknown']);
  const sep = String.fromCharCode(0x2028);
  for (const t of ['/abs/a.js', 'a/../b', 'a\\b', `a${sep}b`, `a${String.fromCharCode(1)}b`, `src/${'x'.repeat(2000)}`, 7, '']) {
    const r = ok(hookLine('project/billing.md', { t }));
    assert.deepEqual([r.trigger, r.triggerState], [null, 'refused'], JSON.stringify(t));
  }
  assert.deepEqual([ok(hookLine('project/billing.md', { t: null })).triggerState, ok(JSON.stringify({ f: 'project/billing.md', r: 'path_glob_match' })).triggerState], ['absent', 'absent']);
  for (const a of ['x y', 'x'.repeat(100), 5, '']) assert.equal(ok(hookLine('project/billing.md', { a })).agentType, null, String(a));
  assert.equal(ok(hookLine('project/billing.md', { a: 'general-purpose' })).agentType, 'general-purpose');
  assert.equal(ok(JSON.stringify({ f: 'project/billing.md', r: 'path_glob_match', t: null, a: null })).thread, 'unknown', 'a line of the older hook');
  assert.equal(ok(hookLine('project/billing.md', { s: 'yes' })).thread, 'unknown');
  const noMap = ok(hookLine('project/billing.md'), { bytes: undefined, bytesFrom: 'unknown' });
  assert.deepEqual([noMap.bytes, noMap.sha256, noMap.bytesFrom], [null, null, 'unknown']);
  const notIn = ok(hookLine('project/other.md'));
  assert.deepEqual([notIn.bytes, notIn.bytesFrom, notIn.note], [null, 'unknown', 'project:other']);
  const copied = ok(JSON.stringify({ f: 'project/billing.md', r: 'path_glob_match', t: null, a: null, s: false, session_id: 's-1', agent_id: 'a1', cwd: '/secret' }));
  assert.ok(!JSON.stringify(copied).includes('s-1') && !JSON.stringify(copied).includes('/secret') && !('agent_id' in copied), 'no other hook field is copied');
});

test('U3: noteBytesIndex keeps safe .md paths with a whole byte count and a sha256, in a Map', () => {
  const m = noteBytesIndex(frozenManifest([
    { path: 'project/billing.md', sha256: SHA, bytes: 120, roles: [] },
    { path: 'project/constructor.md', sha256: SHA, bytes: 0, roles: ['reviewer'] },
    { path: '__proto__.md', sha256: SHA, bytes: 1, roles: [] },
  ]));
  assert.ok(m instanceof Map);
  assert.deepEqual([...m.keys()], ['project/billing.md', 'project/constructor.md', '__proto__.md']);
  assert.deepEqual(m.get('project/billing.md'), { bytes: 120, sha256: SHA });
  const bad = noteBytesIndex({ files: [
    { path: 'a/neg.md', bytes: -1, sha256: SHA }, { path: 'a/frac.md', bytes: 1.5, sha256: SHA }, { path: 'a/str.md', bytes: '12', sha256: SHA },
    { path: 'a/nan.md', bytes: NaN, sha256: SHA }, { path: 'a/sha.md', bytes: 1, sha256: 'zz' }, { path: '../up.md', bytes: 1, sha256: SHA },
    { path: 'a/x.txt', bytes: 1, sha256: SHA }, { path: `a/${'x'.repeat(260)}.md`, bytes: 1, sha256: SHA }, null, 'x',
    { path: 'a/ok.md', bytes: 7, sha256: SHA.toUpperCase() },
  ] });
  assert.deepEqual([...bad.keys()], ['a/ok.md']);
  for (const v of [null, undefined, 'x', 3, { files: 'x' }, { files: { a: 1 } }]) assert.equal(noteBytesIndex(v).size, 0, JSON.stringify(v));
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
  // U12: no note text, prompt, session id, transcript path, agent_id, cwd or absolute path
  const text = JSON.stringify(rows.map(({ claim, sha256, ...r }) => r));
  for (const s of [cwd, '/secret/', 's-1', 'a1', 'Round half even', '/elsewhere']) assert.ok(!text.includes(s), s);
  // an execution whose hook was on but wrote nothing: one drain row, `absent`; hook off: nothing at all
  await drainMemoryLoads(pipe, 'n_rev#1', DIRS, createUsageTally(), { retain: retainOpts({ execution: { executionId: 'n_rev#1', nodeId: 'n_rev', role: 'reviewer' } }) });
  await drainMemoryLoads(pipe, 'n_x#1', DIRS, createUsageTally(), { retain: retainOpts({ hook: false, execution: { executionId: 'n_x#1', nodeId: 'n_x', role: null } }) });
  const after = drainsOf(await keptRows(pipe));
  assert.deepEqual(after.slice(1).map((r) => [r.claim, r.hookFile, r.executionId, r.hook, r.lines]), [[null, 'absent', 'n_rev#1', true, 0]]);
  await rm(pipe, { recursive: true, force: true }); await rm(cwd, { recursive: true, force: true });
});

test('U5: a row the hook appends after its execution\'s drain is retained by the next null drain, late, and counted', async () => {
  const pipe = await pipeWith('e1.jsonl', [hookLine('project/billing.md')]);
  const drained = new Set();
  const executions = new Map([['e1', { executionId: 'e1', nodeId: 'n1', role: 'implementer' }]]);
  await drainMemoryLoads(pipe, 'e1', DIRS, createUsageTally(), { retain: retainOpts({ execution: executions.get('e1'), drainedExecutions: drained }) });
  drained.add('e1');
  appendFileSync(memoryLoadLogPath(pipe, 'e1'), `${hookLine('global/style.md', { t: 'src/late.js' })}\n`);
  appendFileSync(memoryLoadLogPath(pipe, 'e2'), `${hookLine('global/style.md')}\n`);
  const tally = createUsageTally();
  await drainMemoryLoads(pipe, null, DIRS, tally, { retain: retainOpts({ drain: 'run-end', hook: null, executions, drainedExecutions: drained }) });
  const late = loadsOf(await keptRows(pipe)).filter((r) => r.drain === 'run-end');
  assert.deepEqual(late.map((r) => [r.execFile, r.executionId, r.nodeId, r.role, r.late, r.trigger]), [
    ['e1', 'e1', 'n1', 'implementer', true, 'src/late.js'],
    ['e2', null, null, null, false, 'src/billing/a.js'],
  ]);
  assert.deepEqual(drainsOf(await keptRows(pipe)).filter((r) => r.drain === 'run-end').map((r) => [r.hookFile, r.hook]), [['claimed', null], ['claimed', null]]);
  assert.deepEqual(tally.events().map((e) => e.note), ['global:style'], 'counted once');
  // the resume harness does not know which executions drained: late is null
  appendFileSync(memoryLoadLogPath(pipe, 'e1'), `${hookLine('global/style.md')}\n`);
  await drainMemoryLoads(pipe, null, DIRS, createUsageTally(), { retain: retainOpts({ drain: 'resume', hook: null, executions }) });
  assert.equal(loadsOf(await keptRows(pipe)).find((r) => r.drain === 'resume').late, null);
  await rm(pipe, { recursive: true, force: true });
});

test('U6: crash replay: a leftover claim partly retained appends only its missing rows after a newline, and counts once', async () => {
  const claim = 'mabc12340a1b2c3d';
  const lines = [hookLine('project/billing.md'), hookLine('project/billing.md', { t: 'src/billing/b.js' }), hookLine('global/style.md')];
  const pipe = await pipeWith(`e1.${claim}.claimed`, lines);
  const pre = (n) => JSON.stringify({ v: 1, type: 'load', claim, n, drain: 'execution', path: 'project/billing.md' });
  const old = `${pre(0)}\n${pre(1)}`;   // the second row torn: no newline
  await writeFile(join(pipe, MEMORY_LOADS_FILE), old);
  const tally = createUsageTally();
  const res = await drainMemoryLoads(pipe, null, DIRS, tally, { retain: retainOpts({ drain: 'run-end', hook: null }) });
  const text = await readFile(join(pipe, MEMORY_LOADS_FILE), 'utf8');
  assert.ok(text.startsWith(`${old}\n{`), 'a newline first, then the missing rows');
  const mine = loadsOf(await keptRows(pipe)).filter((r) => r.claim === claim);
  assert.deepEqual(mine.map((r) => r.n), [0, 1, 2]);
  assert.equal(mine[2].path, 'global/style.md');
  assert.deepEqual([res.duplicates, res.retained, res.claims], [2, 1, 1]);
  const [d] = drainsOf(await keptRows(pipe));
  assert.deepEqual([d.claim, d.hookFile, d.duplicates, d.retained, d.lines], [claim, 'leftover', 2, 1, 3]);
  assert.deepEqual(tally.events().map((e) => e.note), ['project:billing', 'global:style']);
  assert.deepEqual(await readdir(join(pipe, MEMORY_LOADS_DIR)), []);
  await rm(pipe, { recursive: true, force: true });
});

test('U6b: a removal that fails after the append counts nothing and throws nothing; the next drain keeps no duplicate row, no second drain row, and counts once', async () => {
  const pipe = await pipeWith('e1.jsonl', [hookLine('project/billing.md'), hookLine('global/style.md')]);
  const first = createUsageTally();
  const r1 = await withFsHook('rm', (real) => async (p, o) => {
    if (String(p).endsWith('.claimed')) throw Object.assign(new Error('EIO: injected'), { code: 'EIO' });
    return real(p, o);
  }, () => drainMemoryLoads(pipe, 'e1', DIRS, first, { retain: retainOpts({ execution: { executionId: 'e1', nodeId: 'n1', role: 'x' } }) }));
  assert.match(r1.retainError, /EIO/);
  assert.equal(first.size, 0, 'the tally waits for the removal');
  assert.equal(loadsOf(await keptRows(pipe)).length, 2, 'the rows were appended');
  const second = createUsageTally();
  const res = await drainMemoryLoads(pipe, null, DIRS, second, { retain: retainOpts({ drain: 'run-end', hook: null }) });
  assert.deepEqual([res.duplicates, res.retained], [2, 0]);
  assert.equal(loadsOf(await keptRows(pipe)).length, 2, 'no duplicate rows');
  assert.deepEqual(drainsOf(await keptRows(pipe)).map((d) => d.hookFile), ['claimed'], 'the claim keeps its one drain row');
  assert.equal(second.size, 2, 'counted once, by the drain that removed the claim');
  assert.deepEqual(await readdir(join(pipe, MEMORY_LOADS_DIR)), []);
  await rm(pipe, { recursive: true, force: true });
});

test('U13: one bad hook file never stops a drain: a name too long to claim is refused, the other files are counted, and the next drain does not throw', async () => {
  const long = `${'b'.repeat(249)}.jsonl`;
  for (const opts of [{}, { retain: retainOpts({ drain: 'run-end', hook: null }) }]) {
    const pipe = await pipeWith('aaa.jsonl', [hookLine('project/billing.md')]);
    await writeFile(join(pipe, MEMORY_LOADS_DIR, long), `${hookLine('project/other.md')}\n`);
    await writeFile(join(pipe, MEMORY_LOADS_DIR, 'ccc.jsonl'), `${hookLine('global/style.md')}\n`);
    const tally = createUsageTally();
    const res = await drainMemoryLoads(pipe, null, DIRS, tally, opts);
    assert.deepEqual(tally.events().map((e) => e.note), ['project:billing', 'global:style']);
    assert.equal(res.refused.unsafePath, 1);
    assert.deepEqual(await readdir(join(pipe, MEMORY_LOADS_DIR)), [], 'the long name is removed with the others');
    const again = await drainMemoryLoads(pipe, null, DIRS, createUsageTally(), opts);
    assert.deepEqual([again.claims, again.retainError], [0, null]);
    await rm(pipe, { recursive: true, force: true });
  }
});

test('U14: a removal that fails once on one file: the files before and after it are counted at once, that file stays for the next drain, which counts it once', async () => {
  const pipe = await pipeWith('a.jsonl', [hookLine('project/billing.md')]);
  await writeFile(join(pipe, MEMORY_LOADS_DIR, 'b.jsonl'), `${hookLine('global/style.md')}\n`);
  await writeFile(join(pipe, MEMORY_LOADS_DIR, 'c.jsonl'), `${hookLine('project/other.md')}\n`);
  const first = createUsageTally();
  let failed = 0;
  const res = await withFsHook('rm', (real) => async (p, o) => {
    if (/[\\/]b\.[0-9a-z]+\.claimed$/.test(String(p)) && !failed++) throw Object.assign(new Error('EBUSY: injected'), { code: 'EBUSY' });
    return real(p, o);
  }, () => drainMemoryLoads(pipe, null, DIRS, first, { retain: retainOpts({ drain: 'run-end', hook: null }) }));
  assert.equal(failed, 1);
  assert.match(res.retainError, /EBUSY/);
  assert.deepEqual(first.events().map((e) => e.note), ['project:billing', 'project:other']);
  const left = await readdir(join(pipe, MEMORY_LOADS_DIR));
  assert.equal(left.length, 1); assert.match(left[0], /^b\.[0-9a-z]+\.claimed$/);
  const second = createUsageTally();
  const r2 = await drainMemoryLoads(pipe, null, DIRS, second, { retain: retainOpts({ drain: 'run-end', hook: null }) });
  assert.equal(r2.retainError, null);
  assert.deepEqual(second.events().map((e) => e.note), ['global:style']);
  assert.deepEqual(loadsOf(await keptRows(pipe)).map((r) => r.path).sort(), ['global/style.md', 'project/billing.md', 'project/other.md']);
  assert.equal(drainsOf(await keptRows(pipe)).length, 3, 'one drain row per claim');
  assert.deepEqual(await readdir(join(pipe, MEMORY_LOADS_DIR)), []);
  await rm(pipe, { recursive: true, force: true });
});

test('U15: a held or planted drain lock: after lockTimeoutMs the drain counts without it and keeps nothing, leftover claims wait, and a drain that holds the lock takes them', async () => {
  const pipe = await pipeWith('x.jsonl', [hookLine('project/billing.md')]);
  const lock = join(pipe, MEMORY_LOADS_DIR, '.retain.lock');
  await writeFile(lock, JSON.stringify({ pid: 1, at: '2999-01-01T00:00:00Z' }));   // pid 1 reads as alive, and the time never goes stale
  await writeFile(join(pipe, MEMORY_LOADS_DIR, 'y.abc123.claimed'), `${hookLine('global/style.md')}\n`);
  const tally = createUsageTally();
  const t0 = Date.now();
  const res = await drainMemoryLoads(pipe, null, DIRS, tally, { lockTimeoutMs: 100, retain: retainOpts({ drain: 'run-end', hook: null }) });
  assert.ok(Date.now() - t0 < 5000, 'it waited lockTimeoutMs, not the default');
  assert.deepEqual(tally.events().map((e) => e.note), ['project:billing']);
  assert.deepEqual([res.lockBusy, res.retainError, res.retained], [true, 'lock busy', 0]);
  assert.equal(existsSync(join(pipe, MEMORY_LOADS_FILE)), false, 'nothing is kept without the lock');
  assert.deepEqual((await readdir(join(pipe, MEMORY_LOADS_DIR))).sort(), ['.retain.lock', 'y.abc123.claimed']);
  // an execution drain counts too, and writes no 'absent' row
  await writeFile(memoryLoadLogPath(pipe, 'e1'), `${hookLine('project/billing.md')}\n`);
  const t1 = createUsageTally();
  const r1 = await drainMemoryLoads(pipe, 'e1', DIRS, t1, { lockTimeoutMs: 100, retain: retainOpts({ execution: { executionId: 'e1', nodeId: 'n1', role: 'x' } }) });
  assert.deepEqual([r1.lockBusy, t1.size], [true, 1]);
  assert.equal(existsSync(memoryLoadLogPath(pipe, 'e1')), false);
  assert.equal(existsSync(join(pipe, MEMORY_LOADS_FILE)), false);
  await rm(lock);
  const t2 = createUsageTally();
  const r2 = await drainMemoryLoads(pipe, null, DIRS, t2, { retain: retainOpts({ drain: 'run-end', hook: null }) });
  assert.deepEqual([r2.lockBusy, r2.retainError], [false, null]);
  assert.deepEqual(t2.events().map((e) => e.note), ['global:style']);
  assert.deepEqual(await readdir(join(pipe, MEMORY_LOADS_DIR)), []);
  await rm(pipe, { recursive: true, force: true });
});

/** A bare harness for _recordMemoryUsage: one execution with a read of project:billing in its tool-event tally. */
function usageHarness(pipe) {
  const h = Object.create(RunHarness.prototype);
  const reads = createUsageTally();
  reads.add({ file: 'demo-00000001', note: 'project:billing' }, 'read');
  const logs = [];
  Object.assign(h, {
    pipeline: { dir: pipe, id: 'pmlx0001' }, memoryScope: null, memory: null, execEnvKind: 'local', state: { steps: [] },
    _memoryUsage: new Map([['e1', reads]]), _memoryLedgerLoaded: null,
    _memoryLoads: { indexed: false, full: false, drained: new Set(), errors: new Set(), lockBusy: false },
    _log: (src, level, msg) => logs.push(`${level} ${msg}`),
  });
  return { h, logs };
}

test('H5: a drain failure never drops the reads and edits of the same sync-back', async () => {
  await rm(memoryUsageRoot(), { recursive: true, force: true });
  const pipe = await pipeWith(null, []);
  const { h, logs } = usageHarness(pipe);
  h._memoryLoadsRetain = () => { throw new Error('boom'); };
  await h._recordMemoryUsage({ res: { added: [{ scope: 'project', name: 'billing' }] }, dirs: DIRS, executionId: 'e1' });
  assert.ok(logs.includes('debug memory loads not drained: boom'), logs.join('\n'));
  const day = Object.values((await usageOf('demo-00000001')).notes['project:billing'].days)[0];
  assert.deepEqual([day.read, day.edit], [1, 1]);
  await rm(pipe, { recursive: true, force: true });
});

test('H6: a busy drain lock costs its wait once: the harness remembers it, later drains wait briefly, and every hit is still counted', { timeout: 60000 }, async () => {
  await rm(memoryUsageRoot(), { recursive: true, force: true });
  const pipe = await pipeWith('e1.jsonl', [hookLine('project/billing.md')]);
  await writeFile(join(pipe, MEMORY_LOADS_DIR, '.retain.lock'), JSON.stringify({ pid: 1, at: '2999-01-01T00:00:00Z' }));
  const { h, logs } = usageHarness(pipe);
  await h._recordMemoryUsage({ res: null, dirs: DIRS, executionId: 'e1' });
  assert.equal(h._memoryLoads.lockBusy, true);
  assert.ok(logs.includes('debug memory loads not retained: lock busy'), logs.join('\n'));
  await writeFile(memoryLoadLogPath(pipe, 'e2'), `${hookLine('global/style.md')}\n`);
  const t0 = Date.now();
  await h._recordMemoryUsage({ res: null, dirs: DIRS, executionId: 'e2' });
  assert.ok(Date.now() - t0 < 3000, `the second drain waited ${Date.now() - t0} ms`);
  const days = (n, file) => Object.values(n.notes[file].days)[0];
  assert.deepEqual([days(await usageOf('demo-00000001'), 'project:billing').hit, days(await usageOf('demo-00000001'), 'project:billing').read], [1, 1]);
  assert.equal(days(await usageOf('global'), 'global:style').hit, 1);
  assert.equal(existsSync(join(pipe, MEMORY_LOADS_FILE)), false);
  await rm(pipe, { recursive: true, force: true });
});

test('U7: the claim is a rename: a line the hook appends right after it lands in a fresh file the next drain takes, nothing is lost', async () => {
  const pipe = await pipeWith('e1.jsonl', [hookLine('project/billing.md')]);
  const log = memoryLoadLogPath(pipe, 'e1');
  let fired = 0;
  await withFsHook('rename', (real) => async (from, to) => {
    const r = await real(from, to);
    if (String(from) === log && !fired++) appendFileSync(log, `${hookLine('global/style.md')}\n`);
    return r;
  }, () => drainMemoryLoads(pipe, 'e1', DIRS, createUsageTally(), { retain: retainOpts({ execution: { executionId: 'e1', nodeId: 'n1', role: 'implementer' } }) }));
  assert.equal(fired, 1);
  assert.deepEqual(loadsOf(await keptRows(pipe)).map((r) => r.path), ['project/billing.md']);
  assert.ok(existsSync(log), 'the late line made a fresh hook file');
  const tally = createUsageTally();
  await drainMemoryLoads(pipe, null, DIRS, tally, { retain: retainOpts({ drain: 'run-end', hook: null }) });
  assert.deepEqual(loadsOf(await keptRows(pipe)).map((r) => r.path), ['project/billing.md', 'global/style.md']);
  assert.deepEqual(tally.events().map((e) => e.note), ['global:style']);
  await rm(pipe, { recursive: true, force: true });
});

test('U8: the cap: load rows stop at maxBytes and are counted, the drain row uses the reserve, nothing is written past the ceiling', async () => {
  const lines = Array.from({ length: 20 }, (_, i) => hookLine('project/billing.md', { t: `src/billing/f${i}.js` }));
  const pipe = await pipeWith('e1.jsonl', lines);
  const tally = createUsageTally();
  const res = await drainMemoryLoads(pipe, 'e1', DIRS, tally, { retain: retainOpts({ maxBytes: 2048, execution: { executionId: 'e1', nodeId: 'n1', role: 'implementer' } }) });
  const rows = await keptRows(pipe);
  const size = statSync(join(pipe, MEMORY_LOADS_FILE)).size;
  assert.ok(res.overCap > 0 && res.retained + res.overCap === 20, JSON.stringify(res));
  assert.equal(loadsOf(rows).length, res.retained);
  assert.equal(drainsOf(rows)[0].overCap, res.overCap, 'the drain row holds the overflow count');
  assert.ok(size <= 2048 + MEMORY_LOADS_SUMMARY_RESERVE && size > 0);
  assert.ok(res.full);
  const loadBytes = (await readFile(join(pipe, MEMORY_LOADS_FILE), 'utf8')).split('\n').filter((l) => l.includes('"type":"load"')).reduce((s, l) => s + Buffer.byteLength(l) + 1, 0);
  assert.ok(loadBytes <= 2048, 'load rows alone stay under the cap');
  assert.deepEqual(tally.events().map((e) => e.note), ['project:billing'], 'the tally is unchanged');
  // a file already at the ceiling takes nothing more
  await writeFile(join(pipe, MEMORY_LOADS_FILE), 'x'.repeat(2048 + MEMORY_LOADS_SUMMARY_RESERVE - 1) + '\n');
  await writeFile(memoryLoadLogPath(pipe, 'e2'), `${lines[0]}\n`);
  const t2 = createUsageTally();
  const full = await drainMemoryLoads(pipe, 'e2', DIRS, t2, { retain: retainOpts({ maxBytes: 2048, execution: { executionId: 'e2', nodeId: 'n1', role: 'implementer' } }) });
  assert.equal(statSync(join(pipe, MEMORY_LOADS_FILE)).size, 2048 + MEMORY_LOADS_SUMMARY_RESERVE);
  assert.deepEqual([full.full, full.retained, full.overCap], [true, 0, 1]);
  assert.equal(t2.size, 1, 'still counted');
  assert.deepEqual(await readdir(join(pipe, MEMORY_LOADS_DIR)), []);
  await rm(pipe, { recursive: true, force: true });
});

test('U9: links: never written or read through, the hook file still counts or is dropped', async () => {
  // (a) a link at memory-loads.ndjson
  const outside = tmpDir('worca-usage-canary-');
  const canary = join(outside, 'canary.txt');
  writeFileSync(canary, 'keep me\n');
  const a = await pipeWith('e1.jsonl', [hookLine('project/billing.md')]);
  symlinkSync(canary, join(a, MEMORY_LOADS_FILE));
  const ta = createUsageTally();
  const ra = await drainMemoryLoads(a, 'e1', DIRS, ta, { retain: retainOpts({ execution: { executionId: 'e1', nodeId: 'n1', role: 'x' } }) });
  assert.equal(readFileSync(canary, 'utf8'), 'keep me\n');
  assert.match(ra.retainError, /refusing to write through a link: memory-loads\.ndjson/);
  assert.deepEqual(await readdir(join(a, MEMORY_LOADS_DIR)), [], 'the claim is removed');
  assert.equal(ta.size, 1, 'and counted');
  await assert.rejects(appendMemoryLoadRows(a, [], { type: 'drain' }, {}), /refusing to write through a link/);
  // a hard link is refused too
  const h = await pipeWith(null, []);
  fs.linkSync(canary, join(h, MEMORY_LOADS_FILE));
  await assert.rejects(appendMemoryLoadRows(h, [], { type: 'drain' }, {}), /refusing to write through a link/);
  assert.equal(readFileSync(canary, 'utf8'), 'keep me\n');
  // (b) memory-loads/ itself a link to a folder holding a hook file
  const elsewhere = tmpDir('worca-usage-elsewhere-');
  writeFileSync(join(elsewhere, 'e1.jsonl'), `${hookLine('project/billing.md')}\n`);
  const b = tmpDir('worca-usage-keep-');
  symlinkSync(elsewhere, join(b, MEMORY_LOADS_DIR));
  const tb = createUsageTally();
  const rb = await drainMemoryLoads(b, null, DIRS, tb, { retain: retainOpts({ drain: 'run-end', hook: null }) });
  assert.equal(rb.retainError, 'memory-loads is not a folder');
  assert.deepEqual(readdirSyncSorted(elsewhere), ['e1.jsonl'], 'nothing read, renamed or removed there');
  assert.equal(tb.size, 0);
  assert.equal(existsSync(join(b, MEMORY_LOADS_FILE)), false);
  // (c) a hook file that is a link: the link goes, the target stays, refused as unsafe
  const c = await pipeWith(null, []);
  writeFileSync(join(outside, 'loads.jsonl'), `${hookLine('project/billing.md')}\n`);
  symlinkSync(join(outside, 'loads.jsonl'), join(c, MEMORY_LOADS_DIR, 'e1.jsonl'));
  const tc = createUsageTally();
  const rc = await drainMemoryLoads(c, null, DIRS, tc, { retain: retainOpts({ drain: 'run-end', hook: null }) });
  assert.throws(() => lstatSync(join(c, MEMORY_LOADS_DIR, 'e1.jsonl')), /ENOENT/);
  assert.ok(existsSync(join(outside, 'loads.jsonl')));
  assert.equal(rc.refused.unsafePath, 1);
  assert.equal(tc.size, 0);
  for (const p of [a, b, c, h, outside, elsewhere]) await rm(p, { recursive: true, force: true });
});
const readdirSyncSorted = (d) => fs.readdirSync(d).sort();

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
  // the same with retention off (a busy lock or a defragment drain)
  const plain = await tallyOf(() => ({ hookFileMax: lines[0].length * 2 + 10 }));
  assert.deepEqual(plain.hits, whole.hits);
});

test('U10 + U11: a hook file over the read cap keeps its prefix up to the last newline; no bytes Map marks every row unknown', async () => {
  const lines = Array.from({ length: 6 }, (_, i) => hookLine('project/billing.md', { t: `src/billing/f${i}.js` }));
  const pipe = await pipeWith('e1.jsonl', lines);
  const res = await drainMemoryLoads(pipe, 'e1', DIRS, createUsageTally(), { hookFileMax: lines[0].length * 2 + 10,
    retain: retainOpts({ bytes: undefined, bytesFrom: 'unknown', execution: { executionId: 'e1', nodeId: 'n1', role: 'x' } }) });
  const rows = await keptRows(pipe);
  assert.equal(loadsOf(rows).length, 2);
  assert.ok(res.truncatedBytes > 0 && drainsOf(rows)[0].truncatedBytes === res.truncatedBytes);
  assert.ok(loadsOf(rows).every((r) => r.bytes === null && r.bytesFrom === 'unknown' && r.sha256 === null));
  assert.equal(drainsOf(rows)[0].bytesUnknown, 2);
  assert.equal(res.bytesUnknown, 2);
  // malformed and oversize lines are counted on the drain row
  const p2 = await pipeWith('e2.jsonl', ['oops', hookLine('project/billing.md', { t: 'x'.repeat(5000) }), '{"f":"a.md","r":"session_start"}', hookLine('../up.md')]);
  await drainMemoryLoads(p2, 'e2', DIRS, createUsageTally(), { retain: retainOpts({ execution: { executionId: 'e2', nodeId: 'n1', role: 'x' } }) });
  assert.deepEqual(drainsOf(await keptRows(p2))[0].refused, { oversize: 1, malformed: 1, reason: 1, unsafePath: 1 });
  assert.equal(MEMORY_LOADS_KIND, 'memory-loads');
  for (const p of [pipe, p2]) await rm(p, { recursive: true, force: true });
});

test('a run with a path-scoped note: hook file per execution, hits from the hook and reads from tool events counted once each, a note the run wrote is an edit, written at sync-back only, the user\'s settings untouched', { timeout: 120000 }, async () => {
  await rm(memoryRoot(), { recursive: true, force: true });
  await rm(memoryUsageRoot(), { recursive: true, force: true });
  const dir = gitDir('usage');
  const pk = projectKey(dir);
  await writeMemory(memoryRoot(), projectScope(pk), 'billing', SCOPED, { source: 'user', now: NOW, caps: CAPS });
  await writeMemory(memoryRoot(), GLOBAL_SCOPE, 'style', 'Terse subjects.\n', { source: 'user', now: NOW, caps: CAPS });
  const seen = [];
  let orch = null;
  orch = createOrchestrator({
    projectDir: dir, workflowId: 'wf_quick-fix', prompt: 'demo task', claude: { mock: true }, auto: true,
    runners: { producer: async (ctx) => {
      seen.push({ key: ctx.node.key, exec: ctx.executionId, log: ctx.memoryLoadLog, usageBefore: existsSync(join(memoryUsageRoot(), 'projects', `${pk}.json`)) });
      if (ctx.node.key === 'implementer' && seen.filter((s) => s.key === 'implementer').length === 1) {
        const ev = load(ctx.projectDir, 'project/billing.md', join(ctx.projectDir, 'src', 'billing', 'a.js'));
        runHook(ctx.memoryLoadLog, ev);
        runHook(ctx.memoryLoadLog, { ...ev, agent_id: 'a1', agent_type: 'Explore', trigger_file_path: join(ctx.projectDir, 'src', 'billing', 'b.js') });
        feedRead(orch, ctx, join(ctx.memoryRules, 'project', 'billing.md'), 'toolu_r1');
        feedRead(orch, ctx, join(ctx.memoryRules, 'project', 'billing.md'), 'toolu_r2');
        feedRead(orch, ctx, join(ctx.memoryMount, 'global', 'style.md'), 'toolu_r3');
        feedRead(orch, ctx, join(ctx.projectDir, 'README.md'), 'toolu_r4');
        await writeFile(join(ctx.memoryMount, 'project', 'lesson.md'), 'Run npm ci first.\n');
        assert.equal(existsSync(memoryUsageRoot()), false, 'nothing written during the execution');
      }
      return runAgentExecution(ctx);
    } },
  });
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));
  for (const s of seen) assert.equal(s.log, memoryLoadLogPath(orch.getState().pipelineDir, s.log.split('/').pop().replace(/\.jsonl$/, '')), 'every execution gets its own hook file');
  assert.equal(new Set(seen.map((s) => s.log)).size, seen.length);
  assert.equal(seen.filter((s) => s.key === 'implementer')[1].usageBefore, true, 'the first implementer\'s counts were merged at its sync-back');
  const day = new Date().toISOString().slice(0, 10);
  const proj = await usageOf(pk);
  assert.deepEqual(proj.notes['project:billing'].days[day], { hit: 1, read: 1, edit: 0 }, 'two loads and two reads in one execution count once each');
  assert.deepEqual(proj.notes['project:billing'].triggers, ['src/billing/a.js']);
  assert.deepEqual(proj.notes['project:lesson']?.days[day], { hit: 0, read: 0, edit: 1 }, 'a local run writes the store: its note counts as an edit');
  assert.deepEqual((await usageOf('global')).notes['global:style'].days[day], { hit: 0, read: 1, edit: 0 });
  assert.deepEqual(await readdir(join(orch.getState().pipelineDir, MEMORY_LOADS_DIR)), [], 'hook files drained');
  assert.ok(!JSON.stringify(proj).includes('Round half even'), 'counts only, never note text');
  assert.equal(existsSync(join(sandboxHome, '.claude')), false, 'the user\'s Claude settings are never written');
  assert.equal(existsSync(join(dir, '.claude', 'settings.json')) || existsSync(join(dir, '.claude', 'settings.local.json')), false, 'nor the project\'s');
  // H1: every raw load is kept per execution in memory-loads.ndjson, indexed but hidden from the browse lists
  const pdir = orch.getState().pipelineDir;
  const rows = await keptRows(pdir);
  const firstImpl = seen.find((s) => s.key === 'implementer').exec;
  const frozen = JSON.parse(await readFile(join(pdir, 'memory.json'), 'utf8')).loaded.files.find((f) => f.path === 'project/billing.md');
  assert.ok(frozen && Number.isInteger(frozen.bytes), 'precondition: the ledger names the frozen note');
  const loads = loadsOf(rows);
  assert.deepEqual(loads.map((r) => [r.executionId, r.role, r.drain, r.path, r.note, r.scope, r.projectKey, r.bytes, r.sha256, r.bytesFrom, r.trigger, r.thread, r.agentType, r.agentInstance]), [
    [firstImpl, 'implementer', 'execution', 'project/billing.md', 'project:billing', 'project', pk, frozen.bytes, frozen.sha256.slice(0, 12), 'frozen-set', 'src/billing/a.js', 'main', null, 'unknown'],
    [firstImpl, 'implementer', 'execution', 'project/billing.md', 'project:billing', 'project', pk, frozen.bytes, frozen.sha256.slice(0, 12), 'frozen-set', 'src/billing/b.js', 'sub-agent', 'Explore', 'unknown'],
  ]);
  const execDrains = drainsOf(rows).filter((r) => r.drain === 'execution');
  for (const s of seen) {
    const mine = execDrains.filter((r) => r.executionId === s.exec);
    assert.equal(mine.length, 1, `one drain row for ${s.exec}`);
    assert.equal(mine[0].hook, true);
    assert.equal(mine[0].hookFile, s.exec === firstImpl ? 'claimed' : 'absent', s.exec);
    assert.equal(mine[0].role, s.key);
  }
  const id = orch.state.id;
  assert.ok((await listArtifacts(id)).some((a) => a.kind === MEMORY_LOADS_KIND && a.relPath === MEMORY_LOADS_FILE), 'indexed');
  assert.ok((await listRunArtifacts(id)).some((a) => a.kind === MEMORY_LOADS_KIND), 'listed without the browse filter');
  assert.ok(!(await listRunArtifacts(id, { browsableOnly: true })).some((a) => a.kind === MEMORY_LOADS_KIND), 'hidden from the browse lists');
  assert.equal((await resolveIndexedArtifactForRow(findPipelineRowById(id), MEMORY_LOADS_FILE))?.text, await readFile(join(pdir, MEMORY_LOADS_FILE), 'utf8'), 'still served by its exact path');
  // U12 on the run's own file: no note body, prompt, session id, transcript path, agent_id, cwd or absolute path
  const text = JSON.stringify(rows.map(({ claim, sha256, ...r }) => r));
  for (const s of [dir, orch.runCwd, '/secret/', 's-1', '"a1"', 'Round half even', 'demo task']) assert.ok(!text.includes(s), s);
});

test('no path-scoped note mounted: no hook (byte-identical spawn), reads still counted', { timeout: 120000 }, async () => {
  await rm(memoryRoot(), { recursive: true, force: true });
  await rm(memoryUsageRoot(), { recursive: true, force: true });
  const dir = gitDir('usage');
  await writeMemory(memoryRoot(), GLOBAL_SCOPE, 'style', 'Terse subjects.\n', { source: 'user', now: NOW, caps: CAPS });
  const logs = []; let orch = null; let fed = false;
  orch = createOrchestrator({
    projectDir: dir, workflowId: 'wf_quick-fix', prompt: 'demo task', claude: { mock: true }, auto: true,
    runners: { producer: async (ctx) => {
      logs.push(ctx.memoryLoadLog);
      if (!fed) { fed = true; feedRead(orch, ctx, join(ctx.memoryRules, 'global', 'style.md'), 'toolu_r1'); }
      return runAgentExecution(ctx);
    } },
  });
  assert.equal((await orch.run()).status, 'done');
  assert.ok(logs.length && logs.every((l) => l === null), JSON.stringify(logs));
  assert.equal((await usageOf('global')).notes['global:style'].days[new Date().toISOString().slice(0, 10)].read, 1);
  assert.equal(existsSync(join(orch.getState().pipelineDir, MEMORY_LOADS_FILE)), false, 'no hook, no retained rows');
  assert.ok(!(await listArtifacts(orch.state.id)).some((a) => a.kind === MEMORY_LOADS_KIND), 'and no index row');
});

test('a defragment run records nothing: no hook, no reads, no edits, its hook files dropped', { timeout: 120000 }, async () => {
  await rm(memoryRoot(), { recursive: true, force: true });
  await rm(memoryUsageRoot(), { recursive: true, force: true });
  const dir = gitDir('usage');
  await writeMemory(memoryRoot(), GLOBAL_SCOPE, 'a', '---\nname: a\ndescription: A\npaths: src/**\n---\nRule A.\n', { source: 'user', now: NOW, caps: CAPS });
  await writeMemory(memoryRoot(), GLOBAL_SCOPE, 'b', 'Rule B.\n', { source: 'user', now: NOW, caps: CAPS });
  let log = 'unset'; let orch = null;
  orch = createOrchestrator({
    projectDir: dir, workflowId: 'wf_memory_defrag', memoryScope: 'global', prompt: 'Defragment global memory.', claude: { mock: true }, auto: true,
    runners: { producer: async (ctx) => {
      if (ctx.node.key === 'memoryDefragmenter') {
        log = ctx.memoryLoadLog;
        feedRead(orch, ctx, join(ctx.memoryMount, 'global', 'a.md'), 'toolu_r1');
        runHook(memoryLoadLogPath(ctx.pipelineDir, ctx.executionId), load(ctx.projectDir, 'global/a.md', join(ctx.projectDir, 'src', 'x.js')));
      }
      return runAgentExecution(ctx);
    } },
  });
  assert.equal((await orch.run()).status, 'done');
  assert.equal(log, null);
  assert.equal(existsSync(memoryUsageRoot()), false);
  assert.deepEqual(await readdir(join(orch.getState().pipelineDir, MEMORY_LOADS_DIR)), []);
  assert.equal(existsSync(join(orch.getState().pipelineDir, MEMORY_LOADS_FILE)), false, 'a defragment run retains nothing');
  assert.ok(!(await listArtifacts(orch.state.id)).some((a) => a.kind === MEMORY_LOADS_KIND));
});

test('H4: a load of the execution a pause cut is retained once by the resume drain (bytes from the ledger), the re-run drains under a new claim, each drain tally counts one hit', { timeout: 180000 }, async () => {
  await rm(memoryRoot(), { recursive: true, force: true });
  await rm(memoryUsageRoot(), { recursive: true, force: true });
  const dir = gitDir('usage');
  const pk = projectKey(dir);
  await writeMemory(memoryRoot(), projectScope(pk), 'billing', SCOPED, { source: 'user', now: NOW, caps: CAPS });
  let orchRef = null; let parked = null;
  const producer = async (ctx) => {
    if (!parked && ctx.node.key === 'implementer') {
      parked = ctx.executionId;
      runHook(ctx.memoryLoadLog, load(ctx.projectDir, 'project/billing.md', join(ctx.projectDir, 'src', 'billing', 'a.js')));
      queueMicrotask(() => orchRef.pause());
      return new Promise((_r, rej) => {
        const onAbort = () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); };
        if (ctx.signal.aborted) onAbort(); else ctx.signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    return runAgentExecution(ctx);
  };
  const orch1 = createOrchestrator({ projectDir: dir, workflowId: 'wf_quick-fix', prompt: 'demo task', claude: { mock: true }, auto: true, runners: { producer } });
  orchRef = orch1;
  assert.equal((await orch1.run()).status, 'paused');
  const pdir = orch1.getState().pipelineDir;
  assert.ok(existsSync(memoryLoadLogPath(pdir, parked)), 'precondition: the cut execution was never drained');
  assert.equal((existsSync(join(pdir, MEMORY_LOADS_FILE)) ? loadsOf(await keptRows(pdir)) : []).length, 0, 'and nothing of it is retained yet');
  const frozen = JSON.parse(await readFile(join(pdir, 'memory.json'), 'utf8')).loaded.files.find((f) => f.path === 'project/billing.md');
  let again = false;
  const producer2 = async (ctx) => {
    if (!again && ctx.node.key === 'implementer') {
      again = true;
      runHook(ctx.memoryLoadLog, load(ctx.projectDir, 'project/billing.md', join(ctx.projectDir, 'src', 'billing', 'b.js')));
    }
    return runAgentExecution(ctx);
  };
  const orch2 = createOrchestrator({ projectDir: dir, claude: { mock: true }, auto: true, runners: { producer: producer2 }, resume: readPipelineForResume(orch1.state.id) });
  assert.equal((await orch2.resume()).status, 'done');
  assert.ok(again, 'the cut execution ran again');
  const loads = loadsOf(await keptRows(pdir));
  const resumed = loads.filter((r) => r.drain === 'resume');
  assert.equal(resumed.length, 1, 'retained once');
  assert.deepEqual([resumed[0].bytesFrom, resumed[0].bytes, resumed[0].trigger, resumed[0].execFile, resumed[0].late], ['ledger', frozen.bytes, 'src/billing/a.js', basename(memoryLoadLogPath(pdir, parked), '.jsonl'), null]);
  assert.deepEqual([resumed[0].executionId, resumed[0].nodeId, resumed[0].role], [parked, parked.split(":")[1], "implementer"], "resolved from the rehydrated steps");
  const rerun = loads.filter((r) => r.drain === 'execution' && r.trigger === 'src/billing/b.js');
  assert.equal(rerun.length, 1);
  assert.equal(rerun[0].bytesFrom, 'frozen-set');
  assert.notEqual(rerun[0].claim, resumed[0].claim, 'a repeated drain of one id is a new claim');
  assert.deepEqual(await readdir(join(pdir, MEMORY_LOADS_DIR)), []);
  const day = new Date().toISOString().slice(0, 10);
  assert.equal((await usageOf(pk)).notes['project:billing'].days[day].hit, 2, 'the resume drain and the re-run\'s drain: one hit each, as before');
  assert.ok((await listArtifacts(orch1.state.id)).filter((a) => a.kind === MEMORY_LOADS_KIND).length === 1, 'one index row across both segments');
});

test('a tool that reports a memory note as the disk has it names the note, also when the Worca home was typed in another spelling', RESPELLED, () => {
  const { disk, typed } = respelledTmpDir('worca-usage-typed-');
  for (const { how, path: home } of typed) for (const said of [disk, home]) {
    const host = { runCwd: home, memory: { mount: join(home, 'Memory'), rules: join(home, 'Rules'), dirs: [{ rel: 'project' }] } };
    assert.deepEqual(memoryWriteKey(host, join(said, 'Memory', 'project', 'a.md')), { id: 'memory:project/a.md', where: 'memory', rel: 'project/a.md', scope: 'project', name: 'a' }, how);
    assert.equal(memoryWriteKey(host, join(said, 'Rules', 'b.md')).where, 'rules', how);
    for (const p of ['Memory 2/a.md', 'a.md']) assert.equal(memoryWriteKey(host, join(said, ...p.split('/'))), null, how);
  }
});

test('a link an agent put in place of the memory folder: a file behind it is no memory note', { skip: process.platform === 'win32' && 'links' }, () => {
  const [run, out] = [tmpDir('worca-usage-link-'), realpathSync(tmpDir('worca-usage-out-'))];
  symlinkSync(out, join(run, 'memory'));
  const host = { runCwd: run, memory: { mount: join(run, 'memory'), rules: null, dirs: [] } };
  assert.equal(memoryWriteKey(host, join(out, 'a.js')), null);
  assert.equal(memoryWriteKey(host, join(run, 'memory', 'a.md')).rel, 'a.md', 'by the path the agent was told');
});
