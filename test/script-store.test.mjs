import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, existsSync, writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import {
  listScripts, readScript, createScript, updateScript, deleteScript, duplicateScript, writeCases,
  userScriptsDir, stripNullKeys, MAX_SOURCE_BYTES,
} from '../src/core/script-store.mjs';
import { loadScriptRegistry } from '../src/core/script-registry.mjs';
import { writeGraphWorkflow, deleteWorkflow } from '../src/core/workflows.mjs';
import { checkRows } from './helpers/rows.mjs';

useTempHome(after);

const NODE_META = { metaVersion: 2, key: 'lint', displayName: 'Lint', description: 'lints', runtime: 'node',
  inputs: [{ id: 'done', type: 'void', required: false }],
  outputs: [{ id: 'log', type: 'md', when: 'always', filename: 'lint-cycle{cycle}.md' }] };
const SRC = 'export default async function () {\n  return { summary: "ok" };\n}\n';
const SHELL_META = (over = {}) => ({ metaVersion: 2, key: 'tests', displayName: 'Tests', runtime: 'shell',
  command: 'npm test',
  inputs: [], outputs: [{ id: 'log', type: 'md', when: 'always', filename: 'tests-cycle{cycle}.md' }], ...over });
const fails = async (fn, code, re) => {
  await assert.rejects(fn, (e) => {
    assert.equal(e.code, code, `expected code ${code}, got ${e.code} (${e.message})`);
    if (re) assert.match(e.message, re);
    return true;
  });
};
const userFiles = () => readdirSync(userScriptsDir()).sort();

test('create -> read -> update -> delete; the store owns file; stamps ride the meta', async () => {
  const created = await createScript({ meta: { ...NODE_META, file: '../evil.mjs', order: undefined }, source: SRC, by: 'ui' });
  assert.equal(created.meta.key, 'lint');
  assert.equal(created.meta.origin, 'user');
  assert.equal(created.meta.file, 'lint.mjs', 'a client-sent file is ignored and recomputed');
  assert.equal(created.meta.order, 99, 'user scripts sort after the built-ins by default');
  assert.equal(created.meta.createdBy, 'ui');
  assert.equal(created.meta.updatedBy, 'ui');
  assert.deepEqual(userFiles(), ['lint.meta.json', 'lint.mjs'], 'no .tmp- leftovers');

  const read = await readScript('lint');
  assert.equal(read.source, SRC);
  assert.equal(read.sourceWin32, '');
  assert.equal(read.sourcePath, join(userScriptsDir(), 'lint.mjs'));
  assert.equal(read.sourceTruncated, false);
  assert.deepEqual(read.cases, []);
  assert.deepEqual(read.userCases, []);
  assert.equal(read.casesWritable, true);
  assert.equal(read.meta.origin, 'user');

  const upd = await updateScript('lint', { meta: { ...NODE_META, displayName: 'Lint it', key: 'ignored' }, source: '// v2\n', by: 'ask:th_1' });
  assert.equal(upd.meta.displayName, 'Lint it');
  assert.equal(upd.meta.key, 'lint', 'key is immutable on update');
  assert.equal(upd.meta.createdBy, 'ui', 'createdBy survives an update');
  assert.equal(upd.meta.updatedBy, 'ask:th_1');
  assert.deepEqual(upd.warnings, []);
  assert.equal((await readScript('lint')).source, '// v2\n');

  assert.deepEqual(await deleteScript('lint'), { ok: true });
  assert.equal(await readScript('lint'), null);
  assert.deepEqual(userFiles(), []);
});

test('keys: shape, the reserved "new", built-ins, plugin keys and the shared agent namespace', async () => {
  await fails(() => createScript({ meta: { ...NODE_META, key: '9x' }, source: SRC }), 'BAD_REQUEST', /alphanumeric/);
  await fails(() => createScript({ meta: { ...NODE_META, key: 'new' }, source: SRC }), 'BAD_REQUEST', /reserved script key/);
  await fails(() => createScript({ meta: { ...NODE_META, key: 'runtimes' }, source: SRC }), 'BAD_REQUEST', /reserved script key/);
  await fails(() => createScript({ meta: { ...NODE_META, key: 'bench' }, source: SRC }), 'BAD_REQUEST', /reserved script key/);
  await fails(() => createScript({ meta: { ...NODE_META, key: 'shell', runtime: 'shell', command: 'x' }, source: '' }),
    'BUILTIN', /built-in script; duplicate it under a new name instead/);
  await fails(() => createScript({ meta: { ...NODE_META, key: 'reviewer' }, source: SRC }),
    'DUPLICATE', /is an agent key; scripts and agents share one namespace/);
  await createScript({ meta: NODE_META, source: SRC, by: 'cli' });
  await fails(() => createScript({ meta: NODE_META, source: SRC }), 'DUPLICATE', /a user script "lint" already exists/);
  await fails(() => createScript({ meta: NODE_META, source: SRC, by: 'nobody' }), 'BAD_REQUEST', /by must be "ui", "cli" or "ask:<threadId>"/);
  await fails(() => updateScript('shell', { meta: SHELL_META({ key: 'shell' }) }), 'BUILTIN', /duplicate it instead of editing/);
  await fails(() => deleteScript('shell'), 'BUILTIN', /cannot be deleted/);
  await fails(() => updateScript('nope', { meta: NODE_META }), 'NOT_FOUND', /script not found: nope/);
  await fails(() => deleteScript('nope'), 'NOT_FOUND', /script not found: nope/);
  await deleteScript('lint');
});

test('a key that every object has, like constructor, names no script until one is saved under it', async () => {
  assert.equal(await readScript('constructor'), null);
  await fails(() => updateScript('constructor', { meta: NODE_META, source: SRC }), 'NOT_FOUND', /script not found: constructor/);
  await fails(() => deleteScript('constructor'), 'NOT_FOUND');
  await createScript({ meta: { ...NODE_META, key: 'constructor' }, source: SRC });
  assert.equal((await readScript('constructor')).source, SRC);
  await deleteScript('constructor');
});

test('key refusals in ANY case: reserved route keys and Windows device stems, on create and on duplicate; nothing written', async () => {
  await checkRows([
    { name: 'a reserved key is refused in ANY case: express matches a literal route segment case-blind', run: async () => {
      for (const key of ['Runtimes', 'RUNTIMES', 'Bench', 'BENCH', 'New']) {
        await fails(() => createScript({ meta: { ...NODE_META, key }, source: SRC }), 'BAD_REQUEST', /is a reserved script key/);
      }
      await fails(() => duplicateScript('shell', 'Runtimes', 'ui'), 'BAD_REQUEST', /is a reserved script key/);
      assert.deepEqual(userFiles(), [], 'nothing was written');
    } },
    { name: 'a Windows device stem is refused as a key: con.mjs IS the console on a Windows host', run: async () => {
      for (const key of ['con', 'NUL', 'aux', 'Prn', 'com1', 'LPT9']) {
        await fails(() => createScript({ meta: { ...NODE_META, key }, source: SRC }), 'BAD_REQUEST', /reserved device name on Windows/);
      }
      await fails(() => duplicateScript('shell', 'con', 'ui'), 'BAD_REQUEST', /reserved device name on Windows/);
      assert.deepEqual(userFiles(), []);
    } },
  ]);
});

test('sources: the empty/over-cap rules and the shell trio (inline command, .sh, .sh + .cmd)', async () => {
  await fails(() => createScript({ meta: NODE_META, source: '   ' }), 'BAD_REQUEST', /runtime "node" needs a program/);
  await fails(() => createScript({ meta: NODE_META, source: 'x'.repeat(MAX_SOURCE_BYTES + 1) }), 'BAD_REQUEST', /source is over 262144 bytes/);
  await fails(() => createScript({ meta: NODE_META, source: SRC, sourceWin32: '@echo off\n' }), 'BAD_REQUEST', /only legal on the shell runtime/);
  await fails(() => createScript({ meta: SHELL_META(), source: '', sourceWin32: '@echo off\n' }), 'BAD_REQUEST', /sourceWin32 needs a shell file/);

  const inline = await createScript({ meta: SHELL_META(), source: '', by: 'ui' });
  assert.equal(inline.meta.file, null, 'a shell card with an inline command has no file');
  assert.deepEqual(userFiles(), ['tests.meta.json']);

  const withFile = await updateScript('tests', { meta: SHELL_META({ command: undefined }), source: 'npm test\n', by: 'ui' });
  assert.equal(withFile.meta.file, 'tests.sh');
  assert.deepEqual(userFiles(), ['tests.meta.json', 'tests.sh']);

  const both = await updateScript('tests', { meta: SHELL_META({ command: undefined }), source: 'npm test\n', sourceWin32: 'npm.cmd test\r\n', by: 'ui' });
  assert.deepEqual(both.meta.file, { default: 'tests.sh', win32: 'tests.cmd' });
  assert.deepEqual(userFiles(), ['tests.cmd', 'tests.meta.json', 'tests.sh']);
  const back = await readScript('tests');
  assert.equal(back.source, 'npm test\n', 'source is always the default entry, on every host');
  assert.equal(back.sourceWin32, 'npm.cmd test\r\n');

  const dropped = await updateScript('tests', { meta: SHELL_META({ command: undefined }), source: 'npm test\n', sourceWin32: '', by: 'ui' });
  assert.equal(dropped.meta.file, 'tests.sh');
  assert.deepEqual(userFiles(), ['tests.meta.json', 'tests.sh']);
  await deleteScript('tests');
});

test('a runtime change renames the program file', async () => {
  await createScript({ meta: NODE_META, source: SRC, by: 'ui' });
  const upd = await updateScript('lint', { meta: { ...NODE_META, runtime: 'shell', command: undefined }, source: 'eslint .\n', by: 'ui' });
  assert.equal(upd.meta.runtime, 'shell');
  assert.equal(upd.meta.file, 'lint.sh');
  assert.deepEqual(userFiles(), ['lint.meta.json', 'lint.sh'], 'the .mjs is gone');
  assert.equal(loadScriptRegistry({ agentKeys: null }).lint.scriptPath, join(userScriptsDir(), 'lint.sh'));
  await deleteScript('lint');
});

test('meta validation is the sidecar validator, verbatim; a port change only warns', async () => {
  await fails(() => createScript({ meta: { ...NODE_META, runtime: 'perl' }, source: SRC }), 'BAD_REQUEST', /runtime must be one of node, shell/);
  await fails(() => createScript({ meta: { ...NODE_META, inputs: [{ id: 'plan', type: 'md', as: 'file' }] }, source: SRC }),
    'BAD_REQUEST', /as is a prompt-side field/);
  await createScript({ meta: NODE_META, source: SRC, by: 'ui' });
  await writeGraphWorkflow({ id: 'wf_lintuser', name: 'Lint user', version: 2,
    nodes: [{ id: 'n_lint', kind: 'script', key: 'lint', x: 0, y: 0, config: {} }],
    wires: [{ id: 'w1', from: { node: 'n_lint', port: 'log' }, to: { node: 'n_end', port: 'result' } }] });
  const upd = await updateScript('lint', {
    meta: { ...NODE_META, outputs: [{ id: 'report', type: 'md', when: 'always', filename: 'lint-cycle{cycle}.md' }] }, by: 'ui',
  });
  assert.deepEqual(upd.warnings, ['saved pipelines reference a removed port: Lint user (n_lint.log)']);
  await fails(() => deleteScript('lint'), 'REFERENCED', /used by saved workflow\(s\): Lint user/);
  await deleteWorkflow('wf_lintuser');
  await deleteScript('lint');
});

test('a wire into the engine params port is a live reference while the card opted in and the script still has a wirable param', async () => {
  const WIRED = { ...NODE_META, params: [{ id: 'ref', type: 'string' }] };
  await createScript({ meta: WIRED, source: SRC, by: 'ui' });
  await writeGraphWorkflow({ id: 'wf_wired', name: 'Wired user', version: 2,
    nodes: [{ id: 'n_w', kind: 'script', key: 'lint', x: 0, y: 0, config: { paramsPort: true } },
      { id: 'n_off', kind: 'script', key: 'lint', x: 0, y: 200, config: {} }],
    wires: [{ id: 'w1', from: { node: 'n_src', port: 'out' }, to: { node: 'n_w', port: 'params' } },
      { id: 'w2', from: { node: 'n_src', port: 'out' }, to: { node: 'n_off', port: 'params' } }] });
  const kept = await updateScript('lint', { meta: { ...WIRED, description: 'lints harder' }, by: 'ui' });
  assert.deepEqual(kept.warnings, ['saved pipelines reference a removed port: Wired user (n_off.params)'],
    'only the card that never opted in has no such port');
  const gone = await updateScript('lint', { meta: { ...WIRED, params: [] }, by: 'ui' });
  assert.deepEqual(gone.warnings, ['saved pipelines reference a removed port: Wired user (n_w.params), Wired user (n_off.params)'],
    'no wirable param left: the port is gone and the run would refuse the wire');
  await deleteWorkflow('wf_wired');
  await deleteScript('lint');
});

test('a damaged file of saved cases is not written over: the script keeps its cases until the file is corrected', async () => {
  const kase = { id: 'c1', name: 'smoke', params: { command: 'echo hi' } };
  await writeCases('shell', [kase]);
  const file = join(userScriptsDir(), 'shell.tests.json');
  const good = readFileSync(file, 'utf8');
  writeFileSync(file, good.slice(0, -4));
  await fails(() => writeCases('shell', [{ ...kase, id: 'c2' }]), 'JSON_UNREADABLE', /shell\.tests\.json is not valid JSON/);
  await fails(() => writeCases('shell', []), 'JSON_UNREADABLE');
  assert.equal(readFileSync(file, 'utf8'), good.slice(0, -4));
  writeFileSync(file, good);
  assert.deepEqual((await writeCases('shell', [])).cases, []);
});

test('a script whose sidecar is damaged keeps its name: neither a new script nor a copy is written over its program', async () => {
  await createScript({ meta: NODE_META, source: SRC, by: 'ui' });
  const at = (name) => join(userScriptsDir(), name);
  const good = readFileSync(at('lint.meta.json'), 'utf8');
  for (const [damaged, problem] of [[good.slice(0, -4), /lint\.meta\.json is not valid JSON.* or move it and the other lint\.\* files away/], [JSON.stringify({ ...JSON.parse(good), runtime: 'nod' }), /lint\.meta\.json is there already/]]) {
    writeFileSync(at('lint.meta.json'), damaged);
    await fails(() => createScript({ meta: NODE_META, source: '// another\n', by: 'ui' }), 'JSON_UNREADABLE', problem);
    await fails(() => duplicateScript('shell', 'lint', 'ui'), 'JSON_UNREADABLE');
    assert.equal(readFileSync(at('lint.meta.json'), 'utf8'), damaged);
  }
  assert.equal(readFileSync(at('lint.mjs'), 'utf8'), SRC);
  writeFileSync(at('lint.meta.json'), good);
  await deleteScript('lint');
});

test('duplicate: any layer -> a user copy, cases included', async () => {
  await writeCases('shell', [{ id: 'c1', name: 'smoke', params: { command: 'echo hi' },
    ports: { inputs: [], outputs: [{ id: 'log', type: 'md', when: 'always', filename: 'shell-{cycle}.md' }] } }]);
  const copy = await duplicateScript('shell', 'myShell', 'ui');
  assert.equal(copy.meta.key, 'myShell');
  assert.equal(copy.meta.origin, 'user');
  assert.equal(copy.meta.runtime, 'shell');
  assert.equal(copy.meta.createdBy, 'ui');
  const read = await readScript('myShell');
  assert.deepEqual(read.cases.map((c) => c.id), ['c1'], 'the source script`s cases travel with the copy');
  assert.deepEqual(read.userCases, [], 'a user script has no overlay');
  await fails(() => duplicateScript('shell', 'myShell', 'ui'), 'DUPLICATE', /a user script "myShell" already exists/);
  await fails(() => duplicateScript('nope', 'other', 'ui'), 'NOT_FOUND', /script not found: nope/);
  await fails(() => duplicateScript('shell', 'new', 'ui'), 'BAD_REQUEST', /reserved script key/);
  await deleteScript('myShell');
  await writeCases('shell', []);
});

test('cases: written to the user layer; for a built-in key they are an OVERLAY with no meta (W18)', async () => {
  await fails(() => writeCases('shell', [{ id: '9x' }]), 'BAD_REQUEST', /bad case id "9x"/);
  const { cases } = await writeCases('shell', [{ id: 'c_ok', name: 'smoke', params: { command: 'echo hi' },
    ports: { inputs: [], outputs: [{ id: 'log', type: 'md', when: 'always', filename: 'shell-{cycle}.md' }] },
    expect: { verdict: 'clean', fired: ['log'] } }]);
  assert.deepEqual(cases.map((c) => c.id), ['c_ok']);
  assert.deepEqual(userFiles(), ['shell.tests.json'], 'the overlay has NO meta beside it');
  const reg = loadScriptRegistry({ agentKeys: null });
  assert.equal(reg.shell.origin, 'builtin', 'a tests file without a meta is not a script');
  const read = await readScript('shell');
  assert.deepEqual(read.cases, [], 'the built-in ships none');
  assert.deepEqual(read.userCases.map((c) => c.id), ['c_ok']);
  const listed = (await listScripts()).find((s) => s.key === 'shell');
  assert.equal(listed.caseCount, 1);
  assert.deepEqual((await writeCases('shell', [])).cases, []);
  assert.deepEqual(userFiles(), []);
  await fails(() => writeCases('nope', []), 'NOT_FOUND', /script not found: nope/);
  await fails(() => writeCases('shell', 'x'), 'BAD_REQUEST', /cases must be an array/);
});

test('listScripts is the registry order with caseCount; a half-written pair loads nothing', async () => {
  await createScript({ meta: NODE_META, source: SRC, by: 'ui' });
  await writeCases('lint', [{ id: 'c1' }]);
  const list = await listScripts();
  assert.deepEqual(list.map((s) => s.key), ['shell', 'js', 'py', 'gitDiff', 'deckPdf', 'deckAudio', 'deckBundle', 'c4Discover', 'c4Check', 'c4Render', 'promoVoices', 'promoNarrate', 'promoRender', 'workspaceMapExtract', 'workspaceMapCatalog', 'workspaceMapJoin', 'workspaceMapRender', 'workspaceMapResynth', 'lint']);
  assert.equal(list.at(-1).caseCount, 1);
  assert.equal(list[0].caseCount, 0);
  const dir = userScriptsDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'halfway.mjs'), SRC);
  assert.equal(loadScriptRegistry({ agentKeys: null }).halfway, undefined);
  assert.equal((await listScripts()).some((s) => s.key === 'halfway'), false);
  await deleteScript('lint');
  assert.equal(existsSync(join(dir, 'lint.tests.json')), false, 'delete takes the cases file too');
});

test('line endings belong to the store: a .cmd is written CRLF, a .sh is written LF, whatever the page sent', async () => {
  await createScript({ meta: SHELL_META({ command: undefined }), source: 'echo one\r\necho two\r\n', sourceWin32: '@echo off\necho one\n', by: 'ui' });
  assert.equal(readFileSync(join(userScriptsDir(), 'tests.cmd'), 'utf8'), '@echo off\r\necho one\r\n');
  assert.equal(readFileSync(join(userScriptsDir(), 'tests.sh'), 'utf8'), 'echo one\necho two\n', 'a CR in a .sh is a syntax error to /bin/sh');
  const back = await readScript('tests');
  await updateScript('tests', { meta: SHELL_META({ command: undefined }), source: back.source, sourceWin32: back.sourceWin32, by: 'ui' });
  assert.equal(readFileSync(join(userScriptsDir(), 'tests.cmd'), 'utf8'), '@echo off\r\necho one\r\n');
  await createScript({ meta: NODE_META, source: '// a\r\n', by: 'ui' });
  assert.equal(readFileSync(join(userScriptsDir(), 'lint.mjs'), 'utf8'), '// a\r\n');
  await deleteScript('lint');
  await deleteScript('tests');
});

test('a sent null REMOVES the stored key: verdict, exitCodes and command can be cleared, and shell -> node saves', async () => {
  assert.deepEqual(stripNullKeys({ a: 1, b: null, c: undefined }), { a: 1, c: undefined });
  const full = SHELL_META({ verdict: { filename: 'tests-cycle{cycle}.json' }, exitCodes: { clean: [0], blocking: [1, 2] } });
  const made = await createScript({ meta: full, source: '', by: 'ui' });
  assert.deepEqual(made.meta.verdict, { filename: 'tests-cycle{cycle}.json' });
  assert.deepEqual(made.meta.exitCodes, { clean: [0], blocking: [1, 2] });
  const kept = await updateScript('tests', { meta: { displayName: 'T2' }, by: 'ui' });
  assert.deepEqual(kept.meta.verdict, { filename: 'tests-cycle{cycle}.json' });
  const cleared = await updateScript('tests', { meta: { verdict: null, exitCodes: null }, by: 'ui' });
  assert.equal(cleared.meta.verdict ?? null, null);
  assert.notDeepEqual(cleared.meta.exitCodes, { clean: [0], blocking: [1, 2] }, 'back to the runtime default');
  const node = await updateScript('tests', { meta: { runtime: 'node', command: null, exitCodes: null }, source: SRC, by: 'ui' });
  assert.equal(node.meta.runtime, 'node');
  assert.equal(node.meta.file, 'tests.mjs');
  assert.equal(node.meta.command ?? null, null);
  const cfg = await updateScript('tests', { meta: { ports: 'config', defaultPorts: { inputs: [], outputs: [] }, inputs: null, outputs: null }, by: 'ui' });
  assert.equal(cfg.meta.ports, 'config');
  const flat = await updateScript('tests', { meta: { ports: null, defaultPorts: null, inputs: [], outputs: [] }, by: 'ui' });
  assert.equal(flat.meta.ports ?? null, null);
  await deleteScript('tests');
});

test('a key that differs only in CASE is refused: one file holds both on macOS and Windows', async () => {
  await createScript({ meta: NODE_META, source: '// the original\n', by: 'ui' });
  await fails(() => createScript({ meta: { ...NODE_META, key: 'Lint' }, source: '// the second\n' }),
    'DUPLICATE', /a script "lint" already exists; script keys differ only in case/);
  await fails(() => duplicateScript('shell', 'LINT', 'ui'), 'DUPLICATE', /differ only in case/);
  assert.equal(userFiles().some((f) => f.startsWith('Lint') || f.startsWith('LINT')), false);
  assert.equal((await readScript('lint')).source, '// the original\n');
  await deleteScript('lint');
});

test('two saves of ONE script at once: no interleaved rename, and the tree is one writer`s', async () => {
  await createScript({ meta: NODE_META, source: 'v0\n', by: 'ui' });
  const big = (tag) => tag.repeat(20000);
  const rs = await Promise.all([
    updateScript('lint', { meta: { displayName: 'A' }, source: big('A'), by: 'ui' }),
    updateScript('lint', { meta: { displayName: 'B' }, source: big('B'), by: 'ui' }),
  ]);
  assert.equal(userFiles().some((f) => f.includes('.tmp')), false, 'no temp file left behind');
  const onDisk = await readScript('lint');
  const winner = rs.find((r) => r.meta.displayName === onDisk.meta.displayName);
  assert.ok(winner, 'the stored meta is one of the two saves');
  assert.equal(onDisk.source, winner.source, 'the program on disk belongs to the same save as the meta');
  const mk = (n) => Array.from({ length: 3 }, (_, i) => ({ id: `c${n}_${i}` }));
  const [, stale] = await Promise.allSettled([
    updateScript('lint', { source: 'newer\n', cases: [{ id: 'c1' }], by: 'ui' }),
    updateScript('lint', { source: 'older\n', cases: [], by: 'ui', check: (now) => { if (now.source !== onDisk.source) throw Object.assign(new Error(`found ${now.source}`), { code: 'STALE' }); } }),
  ]);
  assert.deepEqual([stale.reason?.code, stale.reason?.message], ['STALE', 'found newer\n']);
  assert.deepEqual([(await readScript('lint')).source, (await readScript('lint')).cases.map((c) => c.id)], ['newer\n', ['c1']]);
  assert.deepEqual((await updateScript('lint', { source: 'x\n', cases: [], by: 'ui' }).then(() => readScript('lint'))).cases, [], 'an empty list takes them away');
  await fails(() => updateScript('lint', { source: 'y\n', cases: [{ id: '9x' }], by: 'ui' }), 'BAD_REQUEST', /bad case id/);
  assert.equal((await readScript('lint')).source, 'x\n', 'a bad case leaves the program as it was');
  const twins = await Promise.allSettled([['twin', 'a\n'], ['twin', 'b\n'], ['Twin', 'c\n']].map(([key, source]) => createScript({ meta: { ...NODE_META, key }, source, by: 'ui' })));
  assert.deepEqual(twins.map((r) => r.reason?.code ?? r.status), ['fulfilled', 'DUPLICATE', 'DUPLICATE']);
  assert.equal((await readScript('twin')).source, 'a\n');
  const copies = await Promise.allSettled([duplicateScript('twin', 'copy', 'ui'), duplicateScript('lint', 'copy', 'ui')]);
  // Why: Each copy reads its script before it queues, so either may win: a fixed winner fails at random.
  const won = copies.findIndex((r) => r.status === 'fulfilled');
  assert.equal(copies[1 - won]?.reason?.code, 'DUPLICATE');
  assert.equal((await readScript('copy')).source, ['a\n', 'x\n'][won]);
  const cs = await Promise.all([writeCases('lint', mk(1)), writeCases('lint', mk(2))]);
  const stored = (await readScript('lint')).cases.map((c) => c.id);
  assert.ok(cs.some((r) => r.cases.map((c) => c.id).join() === stored.join()), 'the file holds one whole answered list');
  for (const key of ['lint', 'twin', 'copy']) await deleteScript(key);
});

test('a rename a scanner holds up for a moment is tried again, on every system; one that stays refused leaves no temp file', async () => {
  const real = fsp.rename;
  const refuse = (codes) => { fsp.rename = async (...a) => { const code = codes.shift(); if (code) throw Object.assign(new Error(code), { code }); return real(...a); }; };
  try {
    refuse(['EPERM', 'EBUSY']);
    await createScript({ meta: NODE_META, source: SRC, by: 'ui' });
    assert.equal((await readScript('lint')).source, SRC);
    refuse(['EACCES']);
    await assert.rejects(updateScript('lint', { source: 'v2\n', by: 'ui' }), { code: 'EACCES' });
  } finally { fsp.rename = real; }
  assert.equal((await readScript('lint')).source, SRC);
  assert.equal(userFiles().some((f) => f.includes('.tmp')), false, 'no temp file left behind');
  await deleteScript('lint');
});

test('a program that cannot be written leaves the script as it was: a saved script never names a program that is not there', async (t) => {
  await createScript({ meta: NODE_META, source: SRC, by: 'ui' });
  const real = fsp.rename;
  t.after(() => { fsp.rename = real; });
  fsp.rename = async (from, to) => { if (/\.(sh|mjs)$/.test(to)) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); return real(from, to); };
  await assert.rejects(updateScript('lint', { meta: SHELL_META({ key: 'lint', command: null }), source: 'echo hi\n', by: 'ui' }), { code: 'ENOSPC' });
  await assert.rejects(createScript({ meta: { ...NODE_META, key: 'fresh' }, source: SRC, by: 'ui' }), { code: 'ENOSPC' });
  fsp.rename = real;
  const kept = await readScript('lint');
  assert.deepEqual([kept.meta.runtime, kept.meta.file, kept.source], ['node', 'lint.mjs', SRC]);
  assert.deepEqual(userFiles().filter((f) => /^(lint|fresh)\./.test(f)), ['lint.meta.json', 'lint.mjs']);
  await deleteScript('lint');
});

test('a save that fails at the metadata keeps the old program: the script still runs what its metadata names', async (t) => {
  await createScript({ meta: NODE_META, source: SRC, by: 'ui' });
  const real = fsp.rename;
  t.after(() => { fsp.rename = real; });
  fsp.rename = async (from, to) => { if (to.endsWith('.meta.json')) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); return real(from, to); };
  await assert.rejects(updateScript('lint', { meta: SHELL_META({ key: 'lint', command: null }), source: 'echo hi\n', by: 'ui' }), { code: 'ENOSPC' });
  fsp.rename = real;
  const kept = await readScript('lint');
  assert.deepEqual([kept.meta.runtime, kept.meta.file, kept.source], ['node', 'lint.mjs', SRC]);
  await deleteScript('lint');
});

test('a save with new cases over a damaged cases file changes nothing: the program stays as it was', async () => {
  await createScript({ meta: NODE_META, source: SRC, by: 'ui' });
  const cases = join(userScriptsDir(), 'lint.tests.json');
  writeFileSync(cases, '{ "cases": [');
  await fails(() => updateScript('lint', { source: '// v2\n', cases: [{ id: 'c1', name: 'smoke' }], by: 'ui' }), 'JSON_UNREADABLE');
  assert.equal((await readScript('lint')).source, SRC);
  assert.equal(readFileSync(cases, 'utf8'), '{ "cases": [');
  await deleteScript('lint');
});

test('a program the read had to cut at the cap is never written back (no silent truncation)', async () => {
  await createScript({ meta: NODE_META, source: SRC, by: 'ui' });
  const huge = `${'a'.repeat(MAX_SOURCE_BYTES)}\n// TAIL\n`;
  writeFileSync(join(userScriptsDir(), 'lint.mjs'), huge);
  const read = await readScript('lint');
  assert.equal(read.sourceTruncated, true);
  await fails(() => updateScript('lint', { meta: { displayName: 'Renamed' }, by: 'ui' }), 'BAD_REQUEST', /read short/);
  await fails(() => updateScript('lint', { source: read.source, by: 'ui' }), 'BAD_REQUEST', /read short/);
  await fails(() => duplicateScript('lint', 'lintCopy', 'ui'), 'BAD_REQUEST', /read short/);
  assert.equal(readFileSync(join(userScriptsDir(), 'lint.mjs'), 'utf8'), huge, 'the user`s program is untouched');
  await deleteScript('lint');
});

test('the program read is bounded in BYTES, cut on a character boundary, and covers the .cmd', async () => {
  await createScript({ meta: NODE_META, source: SRC, by: 'ui' });
  writeFileSync(join(userScriptsDir(), 'lint.mjs'), '中'.repeat(110000));
  const read = await readScript('lint');
  assert.equal(read.sourceTruncated, true);
  assert.ok(Buffer.byteLength(read.source, 'utf8') <= MAX_SOURCE_BYTES,
    `the cap is a BYTE cap (got ${Buffer.byteLength(read.source, 'utf8')})`);
  assert.equal(read.source.includes('�'), false, 'the cut never splits a character');
  await deleteScript('lint');
  await createScript({ meta: SHELL_META({ command: undefined }), source: 'npm test\n', sourceWin32: '@echo off\n', by: 'ui' });
  writeFileSync(join(userScriptsDir(), 'tests.cmd'), `${'b'.repeat(MAX_SOURCE_BYTES)}\r\n`);
  const cmd = await readScript('tests');
  assert.equal(cmd.sourceTruncated, true, 'a truncated .cmd sets the same flag');
  await fails(() => updateScript('tests', { meta: { displayName: 'Renamed' }, by: 'ui' }), 'BAD_REQUEST', /read short/);
  await deleteScript('tests');
  await createScript({ meta: NODE_META, source: SRC, by: 'ui' });
  writeFileSync(join(userScriptsDir(), 'lint.mjs'), Buffer.concat([Buffer.from('// caf'), Buffer.from([0xE9])]));
  const whole = await readScript('lint');
  assert.equal(whole.sourceTruncated, false, 'a 7-byte program is nowhere near the cap');
  assert.equal(whole.source, '// caf�', `a complete file keeps its last byte (got ${JSON.stringify(whole.source)})`);
  await deleteScript('lint');
});

test('a program that could not be READ is never written back either (an I/O failure is not "no program")', async () => {
  await createScript({ meta: SHELL_META({ key: 'ro', command: 'echo inline' }), source: 'echo precious\n', by: 'ui' });
  const program = join(userScriptsDir(), 'ro.sh');
  rmSync(program);
  mkdirSync(program);
  const read = await readScript('ro');
  assert.equal(read.source, '');
  assert.equal(read.sourceUnreadable, true, 'a failed read is flagged, not reported as an empty program');
  await fails(() => updateScript('ro', { meta: { displayName: 'Renamed' }, by: 'ui' }), 'BAD_REQUEST', /could not be read/);
  await fails(() => duplicateScript('ro', 'roCopy', 'ui'), 'BAD_REQUEST', /could not be read/);
  assert.equal(existsSync(program), true, 'the user`s program is untouched');
  rmSync(program, { recursive: true });
  assert.equal((await readScript('ro')).sourceUnreadable, false);
  await updateScript('ro', { meta: { displayName: 'Renamed' }, by: 'ui' });
  await deleteScript('ro');
});

test('a .cmd that could not be read refuses the save too, and stays on disk', async () => {
  await createScript({ meta: SHELL_META({ command: undefined }), source: 'npm test\n', sourceWin32: '@echo off\n', by: 'ui' });
  const cmd = join(userScriptsDir(), 'tests.cmd');
  rmSync(cmd);
  mkdirSync(cmd);
  await fails(() => updateScript('tests', { meta: { displayName: 'Renamed' }, by: 'ui' }), 'BAD_REQUEST', /could not be read/);
  assert.equal(existsSync(cmd), true);
  await deleteScript('tests');
});

test('deleting a script whose metadata names the scripts folder itself as its file leaves the other scripts', async () => {
  await createScript({ meta: NODE_META, source: SRC, by: 'ui' });
  await createScript({ meta: SHELL_META({ command: undefined }), source: 'npm test\n', by: 'ui' });
  const sidecar = join(userScriptsDir(), 'tests.meta.json');
  writeFileSync(sidecar, JSON.stringify({ ...JSON.parse(readFileSync(sidecar, 'utf8')), file: { default: 'tests.sh', win32: '.' } }));
  assert.deepEqual(await deleteScript('tests'), { ok: true });
  assert.equal((await readScript('lint'))?.source, SRC);
  await deleteScript('lint');
});

test('a script whose program is a DIRECTORY is still deletable: the meta never goes alone', async () => {
  await createScript({ meta: SHELL_META({ key: 'ro2', command: 'echo inline' }), source: 'echo precious\n', by: 'ui' });
  const program = join(userScriptsDir(), 'ro2.sh');
  rmSync(program);
  mkdirSync(join(program, 'junk'), { recursive: true });
  assert.deepEqual(await deleteScript('ro2'), { ok: true });
  assert.equal(await readScript('ro2'), null);
  assert.deepEqual(userFiles().filter((f) => f.startsWith('ro2')), [], 'nothing of the script is left behind');
  assert.equal(existsSync(program), false, 'the junk in the program`s place went with it');
});

test('a saved case survives an edit to its script`s ports: the read is lenient, the next write keeps it', async () => {
  await createScript({ meta: NODE_META, source: SRC, by: 'ui' });
  await writeCases('lint', [{ id: 'c1', name: 'keeps', inputs: { done: { fired: true } }, expect: { verdict: 'clean', fired: ['log'] } }]);
  await updateScript('lint', { meta: { inputs: [], outputs: [{ id: 'report', type: 'md', when: 'always', filename: 'lint-cycle{cycle}.md' }] }, by: 'ui' });
  const read = await readScript('lint');
  assert.deepEqual(read.cases.map((c) => c.id), ['c1'], 'a strict read would drop the whole case — and the page`s next save would delete it');
  assert.deepEqual(read.cases[0].inputs, {});
  assert.deepEqual(read.cases[0].expect, { verdict: 'clean' }, 'an expectation filtered to nothing is dropped — [] would claim "nothing may fire"');
  assert.equal((await writeCases('lint', read.cases)).cases.length, 1);
  await deleteScript('lint');
});

test('a saved case survives the Overview ports switch too (config -> declared ports)', async () => {
  const PORTS = { inputs: [{ id: 'in', type: 'md', required: false }],
    outputs: [{ id: 'out', type: 'md', when: 'always', filename: 'o-cycle{cycle}.md' }] };
  await createScript({ meta: { metaVersion: 2, key: 'sw', runtime: 'node', ports: 'config', defaultPorts: PORTS }, source: SRC, by: 'ui' });
  await writeCases('sw', [{ id: 'c1', name: 'mine', ports: PORTS, inputs: { in: { text: 'hi' } } }]);
  await updateScript('sw', { meta: { ports: null, defaultPorts: null, ...PORTS }, by: 'ui' });
  const read = await readScript('sw');
  assert.deepEqual(read.cases.map((c) => c.id), ['c1'], 'the page showed no cases, and its next save deleted the file');
  assert.equal((await writeCases('sw', read.cases)).cases.length, 1);
  assert.equal(existsSync(join(userScriptsDir(), 'sw.tests.json')), true);
  await deleteScript('sw');
});
