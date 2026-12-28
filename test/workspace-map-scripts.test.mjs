import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { withDeadline } from '../scripts/workspace-map-io.mjs';
import { EXTRACT_DEADLINE_MS, extractWithin } from '../scripts/workspace-map-extract.mjs';
import { loadScriptRegistry, DEFAULT_SCRIPTS_DIR } from '../src/core/script-registry.mjs';
import { runScriptExecution } from '../src/core/graph/script-runner.mjs';
import { effectiveScriptParams } from '../src/shared/graph/script-meta.mjs';
import { countLines } from '../src/shared/workspace-map/render.mjs';
import { edgeId } from '../src/shared/workspace-map/ids.mjs';
import { emptyOverrides, setEdgeState } from '../src/shared/workspace-map/overrides.mjs';
import { scanDescriptionBudget } from '../src/shared/workspace-size.mjs';
import { realAgentMetas } from './helpers/graph-ports.mjs';
import resynth from '../scripts/workspace-map-resynth.mjs';
import { STORED_MAP_FILE } from '../src/core/workspace-map/join.mjs';
import { sampleMap } from './helpers/wsmap-stored.mjs';
import { tmpDir } from './helpers/tmp.mjs';

delete process.env.WORCA_MOCK;
delete process.env.ORCH_MOCK;

const scratch = [];
const tmp = (p) => { const d = tmpDir(p); scratch.push(d); return d; };
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true, maxRetries: 3 }); });

const REG = loadScriptRegistry({ scriptsDir: DEFAULT_SCRIPTS_DIR, userScriptsDir: null, includePlugins: false, agentKeys: realAgentMetas().map((m) => m.key) });
const KEYS = ['workspaceMapExtract', 'workspaceMapCatalog', 'workspaceMapJoin', 'workspaceMapRender'];
const LIB_PKG = `${JSON.stringify({ name: '@wsmap/lib', version: '1.0.0' }, null, 2)}\n`;
const APP_PKG = `${JSON.stringify({ name: '@wsmap/app', version: '1.0.0', dependencies: { '@wsmap/lib': '^1.0.0' } }, null, 2)}\n`;
const tok = (type, path) => ({ seq: 1, type, path });
const lines = (path) => readFileSync(path, 'utf8').split(/\r?\n/);
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));

function gitRepo(label, files) {
  const dir = tmp(`worca-cc-wsmap-${label}-`);
  for (const [rel, text] of Object.entries(files)) writeFileSync(join(dir, rel), text);
  const g = (args) => spawnSync('git', args, { cwd: dir });
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  g(['add', '-A']); g(['commit', '-qm', 'init']);
  return dir;
}

function channel(name, members) {
  return {
    kind: 'metadata', workspaceDescription: '', workspaceId: 'wks-test-00000000', workspaceName: name,
    projects: members.map((m) => ({ projectKey: m.key, projectName: m.name, projectDir: m.dir, worktreeDir: m.dir, checkpointRef: null, graphInstruction: '' })),
  };
}

function ctxFor(key, { pipelineDir, bindings = {}, workspace = null, signal }) {
  const meta = REG[key];
  const ports = { inputs: meta.inputs, outputs: meta.outputs };
  const outputs = {};
  for (const p of ports.outputs) outputs[p.id] = { path: join(pipelineDir, p.filename), store: 'run' };
  return {
    node: { id: `n_${key}`, kind: 'script', key }, executionId: `x:n_${key}:1`, ordinal: 1, pipelineDir, pipelineId: 'run-1',
    projectDir: pipelineDir, runCtx: { pipelineDir, projectDir: pipelineDir, baseName: 'scan' }, runRoot: null, repos: [], checkpointRef: null,
    workspace, ports, outputs, verdict: null, bindings, trigger: { wireIds: [], freshPorts: Object.keys(bindings) },
    script: { meta, runtime: meta.runtime, file: meta.scriptPath, command: null, params: effectiveScriptParams(meta, {}), timeoutMs: meta.timeoutMs, mock: null },
    claudeOpts: {}, signal, onEvent: () => {},
  };
}

const hung = (ms) => new Promise((res) => setTimeout(() => res('hung'), ms).unref());

test('the four cards: node runtime, placeable:false, a 30-minute timeout, no mock, ports exactly as the index pins', () => {
  const ports = (m) => ({ in: m.inputs.map((p) => `${p.id}:${p.type}`), out: m.outputs.map((p) => `${p.id}:${p.type}:${p.filename}`) });
  assert.deepEqual(ports(REG.workspaceMapExtract), { in: ['task:md'], out: ['extract:json:extract.json', 'brief:md:survey-brief.md'] });
  assert.deepEqual(ports(REG.workspaceMapCatalog), { in: ['extract:json', 'survey:json'], out: ['catalog:json:catalog.json', 'brief:md:usage-brief.md'] });
  assert.deepEqual(ports(REG.workspaceMapJoin), { in: ['catalog:json', 'usage:json'], out: ['map:json:workspace-map.json', 'brief:md:synth-brief.md'] });
  assert.deepEqual(ports(REG.workspaceMapRender), { in: ['map:json', 'synthesis:json'], out: ['workspace:md:workspace-scan.md'] });
  for (const key of KEYS) {
    const m = REG[key];
    assert.equal(m.metaVersion, 2, key);
    assert.equal(m.runtime, 'node', key);
    assert.equal(m.placeable, false, `${key}: never on a canvas`);
    assert.equal(m.timeoutMs, 1800000, key);
    assert.equal(m.domain, 'shared', key);
    assert.match(m.description, /worca/, key);
    assert.equal(m.mock, undefined, `${key}: no mock — the card runs for real on a mock run`);
    assert.ok(m.inputs.every((p) => p.required !== false), `${key}: every input is wired in the scan graph`);
    assert.ok(existsSync(m.scriptPath), `${key}: the program exists`);
  }
});

test('a real chain over two repos: the npm dependency becomes an edge and a description line; every brief keeps its first-lines contract', async (t) => {
  const lib = gitRepo('lib', { 'package.json': LIB_PKG, 'README.md': '# lib\n\nShared helpers for the app.\n' });
  const app = gitRepo('app', { 'package.json': APP_PKG, 'README.md': '# app\n\nThe web app.\n' });
  const workspace = channel('Shop', [{ key: 'app', name: 'App', dir: app }, { key: 'lib', name: 'Lib', dir: lib }]);
  const pipelineDir = tmp('worca-cc-wsmap-pipe-');
  const task = join(pipelineDir, 'task.md');
  writeFileSync(task, 'Scan the interconnections of the workspace "Shop".\n');

  const ex = ctxFor('workspaceMapExtract', { pipelineDir, workspace, bindings: { task: tok('md', task) }, signal: t.signal });
  const r1 = await runScriptExecution(ex);
  assert.match(r1.summary, /^extract: 2 members/);
  const extractPath = ex.outputs.extract.path;
  const extract = json(extractPath);
  assert.deepEqual(Object.keys(extract.members).sort(), ['app', 'lib']);
  assert.equal(extract.members.app.dir, app, 'extract.json records the member dir it scanned');
  const sb = lines(ex.outputs.brief.path);
  assert.equal(sb[0], '# Workspace survey brief');
  assert.equal(sb[1], `<!-- worca:extract=${extractPath} -->`);
  assert.match(sb[2], /^<!-- worca:check=.*check-cli\.mjs.* survey "<OUT>" --extract .*-->$/);

  const cat = ctxFor('workspaceMapCatalog', { pipelineDir, workspace, bindings: { extract: tok('json', extractPath), survey: tok('json', join(pipelineDir, 'survey.json')) }, signal: t.signal });
  const r2 = await runScriptExecution(cat);
  assert.match(r2.summary, /2 usage briefs/);
  const catalogPath = cat.outputs.catalog.path;
  assert.ok(json(catalogPath).entries.some((e) => e.member === 'lib' && e.kind === 'pkg'), 'lib provides its package');
  assert.deepEqual(json(catalogPath).briefs, { app: 'usage-briefs/app.md', lib: 'usage-briefs/lib.md' }, 'catalog.briefs names every per-member brief (spec §5.5)');
  const ub = lines(cat.outputs.brief.path);
  assert.equal(ub[0], '# Workspace usage brief');
  assert.equal(ub[1], `<!-- worca:catalog=${catalogPath} -->`);
  assert.match(ub[2], /^<!-- worca:check=.* usage "<OUT>" --catalog .*-->$/);
  for (const [key, name] of [['app', 'App'], ['lib', 'Lib']]) {
    assert.ok(ub.includes(`- ${key} (${name}): usage-briefs/${key}.md`), `index line for ${key}`);
    assert.ok(existsSync(join(pipelineDir, 'usage-briefs', `${key}.md`)), `usage-briefs/${key}.md written next to the index`);
  }

  const jn = ctxFor('workspaceMapJoin', { pipelineDir, workspace, bindings: { catalog: tok('json', catalogPath), usage: tok('json', join(pipelineDir, 'usage.json')) }, signal: t.signal });
  await runScriptExecution(jn);
  const mapPath = jn.outputs.map.path;
  const map = json(mapPath);
  assert.equal(map.runId, 'run-1', 'ctx.runId reaches the map');
  const edge = map.edges.find((e) => e.from === 'app' && e.to === 'lib' && e.kind === 'pkg');
  assert.ok(edge, `app -> lib pkg edge: ${JSON.stringify(map.edges)}`);
  assert.equal(edge.confidence, 'exact');
  const yb = lines(jn.outputs.brief.path);
  assert.equal(yb[0], '# Workspace synthesis brief');
  assert.equal(yb[1], `<!-- worca:map=${mapPath} -->`);
  assert.match(yb[2], /^<!-- worca:check=.* synthesis "<OUT>" --map .*-->$/);

  const rd = ctxFor('workspaceMapRender', { pipelineDir, workspace, bindings: { map: tok('json', mapPath), synthesis: tok('json', join(pipelineDir, 'synthesis.json')) }, signal: t.signal });
  const r4 = await runScriptExecution(rd);
  assert.match(r4.summary, /\(budget 300, 2 members\)$/);
  const md = readFileSync(rd.outputs.workspace.path, 'utf8');
  assert.ok(md.startsWith('# Workspace: Shop\n'), md);
  const inter = md.split('\n## Interconnections\n')[1]?.split('\n## ')[0] ?? '';
  assert.match(inter, /^- .*(App|app).* -> .*(Lib|lib)/m, md);
});

test('garbage or missing input: every card still writes a valid output and exits 0 — bad data never pauses the run', async (t) => {
  const pipelineDir = tmp('worca-cc-wsmap-bad-');
  const workspace = channel('Bad', [{ key: 'a', name: 'A', dir: pipelineDir }, { key: 'b', name: 'B', dir: pipelineDir }]);
  const garbage = join(pipelineDir, 'garbage.json');
  writeFileSync(garbage, '{ not json');
  const missing = join(pipelineDir, 'missing.json');

  const cat = ctxFor('workspaceMapCatalog', { pipelineDir, workspace, bindings: { extract: tok('json', garbage), survey: tok('json', missing) }, signal: t.signal });
  assert.match((await runScriptExecution(cat)).summary, /extract\.json is missing or unreadable/);
  const catalog = json(cat.outputs.catalog.path);
  assert.equal(catalog.version, 1);
  assert.ok(Array.isArray(catalog.entries));
  assert.equal(lines(cat.outputs.brief.path)[0], '# Workspace usage brief');

  const jn = ctxFor('workspaceMapJoin', { pipelineDir, workspace, bindings: { catalog: tok('json', garbage), usage: tok('json', garbage) }, signal: t.signal });
  assert.match((await runScriptExecution(jn)).summary, /catalog\.json is missing or unreadable/);
  const map = json(jn.outputs.map.path);
  assert.equal(map.version, 1);
  assert.deepEqual(map.edges, []);
  assert.equal(map.workspace.name, 'Bad', 'the empty catalog carries the workspace name into the map');
  assert.equal(lines(jn.outputs.brief.path)[0], '# Workspace synthesis brief');

  const rd = ctxFor('workspaceMapRender', { pipelineDir, workspace, bindings: { map: tok('json', garbage), synthesis: tok('json', garbage) }, signal: t.signal });
  assert.match((await runScriptExecution(rd)).summary, /\(budget 300, 2 members\)$/);
  const md = readFileSync(rd.outputs.workspace.path, 'utf8');
  assert.ok(md.startsWith('# Workspace: Bad\n'), md);
  assert.ok(countLines(md) <= scanDescriptionBudget(2), `${countLines(md)} lines`);
});

test('a run that spans no workspace (ctx.workspace null): every card writes its empty document, says why, exits 0', async (t) => {
  const pipelineDir = tmp('worca-cc-wsmap-nows-');
  const garbage = join(pipelineDir, 'garbage.json');
  writeFileSync(garbage, '{ not json');
  const run = async (key, bindings) => {
    const ctx = ctxFor(key, { pipelineDir, workspace: null, bindings, signal: t.signal });
    const res = await runScriptExecution(ctx);
    assert.match(res.summary, /no workspace/, `${key}: ${res.summary}`);
    return ctx;
  };
  const ex = await run('workspaceMapExtract', { task: tok('md', garbage) });
  assert.deepEqual(json(ex.outputs.extract.path).members, {});
  assert.equal(lines(ex.outputs.brief.path)[0], '# Workspace survey brief');
  const cat = await run('workspaceMapCatalog', { extract: tok('json', ex.outputs.extract.path), survey: tok('json', garbage) });
  assert.deepEqual(json(cat.outputs.catalog.path).entries, []);
  assert.deepEqual(json(cat.outputs.catalog.path).workspace, { name: 'Workspace' }, 'the shape P1 builds');
  assert.deepEqual(lines(cat.outputs.brief.path).slice(0, 2), ['# Workspace usage brief', `<!-- worca:catalog=${cat.outputs.catalog.path} -->`]);
  const jn = await run('workspaceMapJoin', { catalog: tok('json', cat.outputs.catalog.path), usage: tok('json', garbage) });
  assert.deepEqual(json(jn.outputs.map.path).edges, []);
  assert.equal(json(jn.outputs.map.path).stats.testFacts, 0, 'the stats shape P1 builds');
  assert.deepEqual(lines(jn.outputs.brief.path).slice(0, 2), ['# Workspace synthesis brief', `<!-- worca:map=${jn.outputs.map.path} -->`]);
  const rd = await run('workspaceMapRender', { map: tok('json', jn.outputs.map.path), synthesis: tok('json', garbage) });
  assert.match(readFileSync(rd.outputs.workspace.path, 'utf8'), /^# Workspace: Workspace\n[\s\S]*## Interconnections\n/);
});

test('render holds the description to scanDescriptionBudget(member count): 40 members, 3120 relations, at most 800 lines', async (t) => {
  const keys = Array.from({ length: 40 }, (_, i) => `m${String(i).padStart(2, '0')}`);
  const members = keys.map((key) => ({ key, name: key, role: `Service ${key}`, roleSource: 'static', aliases: [], stack: ['node'],
    coverage: { level: 'rich', files: 1, scannedFiles: 1, truncated: false, factsStatic: 3, factsLlm: 0, unresolved: 0, rejected: 0, surveyed: 'skipped', usageStatus: 'investigated', graph: null } }));
  const edges = [];
  for (const from of keys) {
    for (const to of keys) {
      if (from === to) continue;
      for (const [kind, norm, display] of [['http', `http:GET /${to}/items`, `GET /${to}/items`], ['topic', `topic:${to}.events`, `${to}.events`]]) {
        edges.push({ id: edgeId(from, to, kind, norm), from, to, kind, norm, display, label: null, detail: '', confidence: 'exact', sources: ['static'],
          evidence: { from: [{ file: 'src/client.js', line: 1, match: display }], to: [{ file: 'src/server.js', line: 1, match: display }] } });
      }
    }
  }
  assert.equal(edges.length, 3120);
  const pipelineDir = tmp('worca-cc-wsmap-big-');
  const mapPath = join(pipelineDir, 'workspace-map.json');
  writeFileSync(mapPath, String.fromCharCode(0xFEFF) + JSON.stringify({ version: 1, workspace: { name: 'Big' }, scannedAt: '2026-09-25T00:00:00.000Z', runId: 'r', members, edges,
    order: [keys], cycles: [keys], graph: { mode: 'none', file: null, nodes: 0, bridges: 0 },
    stats: { edges: edges.length, byKind: { http: 1560, topic: 1560 }, byConfidence: { exact: 3120 }, candidates: 0, candidatesConfirmed: 0, factsRejected: 0, testFacts: 0 }, errors: [] }));
  const workspace = channel('Big', keys.map((key) => ({ key, name: key, dir: join(pipelineDir, key) })));
  const rd = ctxFor('workspaceMapRender', { pipelineDir, workspace, bindings: { map: tok('json', mapPath), synthesis: tok('json', join(pipelineDir, 'none.json')) }, signal: t.signal });
  const res = await runScriptExecution(rd);
  assert.match(res.summary, /\(budget 800, 40 members\)$/);
  const md = readFileSync(rd.outputs.workspace.path, 'utf8');
  assert.ok(countLines(md) <= 800, `${countLines(md)} lines — over the 40-member budget`);
  assert.match(md, /\n## Interconnections\n/);
  assert.match(md, /^- m00 \(`m00`\): repo: "Service m00"$/m, 'the BOM-prefixed map was read, not rendered as missing');
});

test('withDeadline: the value in time, the fallback after the deadline, a rejection passes through', async () => {
  assert.deepEqual(await withDeadline(Promise.resolve({ ok: 1 }), 1000, null), { ok: 1 });
  assert.equal(await Promise.race([withDeadline(new Promise(() => {}), 10, 'late'), hung(2000)]), 'late');
  await assert.rejects(withDeadline(Promise.reject(new Error('boom')), 1000), /boom/);
  const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
  const before = timers();
  await withDeadline(Promise.resolve(1), 60000);
  assert.equal(timers(), before, 'the deadline timer is cleared once the promise settles');
});

test('the extract card degrades a slow extraction before its own 30-minute timeout (spec §7)', async () => {
  assert.ok(EXTRACT_DEADLINE_MS < REG.workspaceMapExtract.timeoutMs, 'the deadline fires before the card times out');
  const slow = await Promise.race([extractWithin({ name: 'W', members: [], extract: () => new Promise(() => {}), deadlineMs: 20 }), hung(2000)]);
  assert.notEqual(slow, 'hung', 'extractWithin waited past its deadline');
  assert.equal(slow.doc, null);
  assert.match(slow.why, /^extraction did not finish within/);
  assert.deepEqual(await extractWithin({ name: 'W', members: [], extract: async () => { throw new Error('boom'); } }), { doc: null, why: 'extraction crashed: boom' });
  assert.deepEqual(await extractWithin({ name: 'W', members: [], extract: async () => ({ version: 1 }) }), { doc: { version: 1 }, why: '' });
});

test('a member key that is not a safe file name: the brief file, its index line and catalog.briefs agree (usageBriefPath)', async (t) => {
  const pipelineDir = tmp('worca-cc-wsmap-key-');
  const workspace = channel('Keys', [{ key: 'my app', name: 'My App', dir: pipelineDir }, { key: 'lib', name: 'Lib', dir: pipelineDir }]);
  const garbage = join(pipelineDir, 'garbage.json');
  writeFileSync(garbage, '{ not json');
  const cat = ctxFor('workspaceMapCatalog', { pipelineDir, workspace, bindings: { extract: tok('json', garbage), survey: tok('json', garbage) }, signal: t.signal });
  await runScriptExecution(cat);
  assert.equal(json(cat.outputs.catalog.path).briefs['my app'], 'usage-briefs/my_app.md');
  assert.ok(lines(cat.outputs.brief.path).includes('- my app (My App): usage-briefs/my_app.md'), lines(cat.outputs.brief.path).join('\n'));
  assert.ok(existsSync(join(pipelineDir, 'usage-briefs', 'my_app.md')), 'the file the index line names exists');
});

const seedCtx = (keys, overrides = null) => ({ runId: 'run-resynth', workspace: { id: 'wks-x-00000001', name: 'Shop',
  members: keys.map((k) => ({ key: k, name: k, dir: `/tmp/${k}`, projectDir: `/tmp/${k}` })), overrides } });
const seedIo = (dir) => ({ outputs: { map: { path: join(dir, 'workspace-map.json') }, brief: { path: join(dir, 'synth-brief.md') } } });
const noLog = () => {};

test('workspaceMapResynth seeds synth from the frozen stored map: same edges, a brief with its marker lines, scannedAt kept', async () => {
  const dir = tmp('wsmap-resynth-');
  const { map } = sampleMap({ keys: ['ka', 'kc'], names: ['a', 'c'] });
  writeFileSync(join(dir, STORED_MAP_FILE), JSON.stringify({ map: { ...map, graph: { mode: 'full', file: 'workspace-graph.json', nodes: 4, bridges: 1 } } }));
  writeFileSync(join(dir, 'workspace-graph.json'), '{"nodes":[],"links":[]}');
  const r = await resynth({ inputs: {}, ...seedIo(dir), ctx: seedCtx(['ka', 'kc']), log: noLog });
  const out = JSON.parse(readFileSync(join(dir, 'workspace-map.json'), 'utf8'));
  assert.deepEqual(out.edges, map.edges);
  assert.equal(out.scannedAt, map.scannedAt, 'a partial re-scan keeps the scan date');
  assert.ok(out.resynthesizedAt);
  assert.deepEqual(out.graph, { mode: 'full', file: 'workspace-graph.json', nodes: 4, bridges: 1 }, 'the frozen graph copy is adopted at finalize');
  const brief = lines(join(dir, 'synth-brief.md'));
  assert.equal(brief[0], '# Workspace synthesis brief');
  assert.equal(brief[1], `<!-- worca:map=${join(dir, 'workspace-map.json')} -->`);
  assert.match(brief[2], /^<!-- worca:check=.*synthesis.*--map/);
  assert.match(r.summary, /2 members, 3 edges/);
});

test('workspaceMapResynth leaves a link that a person rejected out of the brief', async () => {
  const dir = tmp('wsmap-resynth-');
  const { map } = sampleMap({ keys: ['ka', 'kc'], names: ['a', 'c'] });
  writeFileSync(join(dir, STORED_MAP_FILE), JSON.stringify({ map }));
  const [http, ...kept] = map.edges;
  const rejected = setEdgeState(emptyOverrides(), http, 'rejected', '2026-09-25T00:00:00.000Z');
  await resynth({ inputs: {}, ...seedIo(dir), ctx: seedCtx(['ka', 'kc'], rejected), log: noLog });
  const brief = readFileSync(join(dir, 'synth-brief.md'), 'utf8');
  assert.ok(!brief.includes(http.display));
  for (const e of kept) assert.ok(brief.includes(e.display), e.display);
});

test('workspaceMapResynth drops a graph the run could not copy; its last-resort guard never writes a map', async () => {
  const dir = tmp('wsmap-resynth-');
  const { map } = sampleMap({ keys: ['ka', 'kc'], names: ['a', 'c'] });
  writeFileSync(join(dir, STORED_MAP_FILE), JSON.stringify({ map: { ...map, graph: { mode: 'full', file: 'workspace-graph.json', nodes: 4, bridges: 1 } } }));
  await resynth({ inputs: {}, ...seedIo(dir), ctx: seedCtx(['ka', 'kc']), log: noLog });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'workspace-map.json'), 'utf8')).graph, { mode: 'none', file: null, nodes: 0, bridges: 0 });

  const empty = tmp('wsmap-resynth-');
  await assert.rejects(resynth({ inputs: {}, ...seedIo(empty), ctx: seedCtx(['ka', 'kc']), log: noLog }), /no frozen stored map/);
  assert.equal(existsSync(join(empty, 'workspace-map.json')), false, 'nothing for finalize to save');
  const other = tmp('wsmap-resynth-');
  writeFileSync(join(other, STORED_MAP_FILE), JSON.stringify({ map }));
  await assert.rejects(resynth({ inputs: {}, ...seedIo(other), ctx: seedCtx(['ka', 'kb']), log: noLog }), /different member set/);
  assert.equal(existsSync(join(other, 'workspace-map.json')), false);
});
