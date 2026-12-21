// test/ask-memory-tools.test.mjs — the four memory tools over fake deps (scope matrix, modes, errors),
// the real bundle on a temp home (agent-memory-design.md §9.1, B3, B24). The read-only source scans are
// rows of ask-tools' write-free guard.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs, { existsSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { createAskTools } from '../src/core/ask/tools.mjs';
import { ASK_LIMITS } from '../src/core/ask/limits.mjs';
import { redactAskText } from '../src/core/ask/redact.mjs';
import { defaultToolDeps } from '../src/core/ask/tool-deps.mjs';
import { defaultMemoryDeps, refreshAskMemoryMount } from '../src/core/ask/memory-deps.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { memoryRoot, GLOBAL_SCOPE, projectScope, readMemory, writeMemory, removeMemory, listMemory, listSnapshots, MemoryError } from '../src/core/memory-store.mjs';
import { addProject, worcaHome } from '../src/core/projects.mjs';
import { createThread, updateThread } from '../src/core/ask/store.mjs';
import { checkRows } from './helpers/rows.mjs';
import { scopeRefusalText } from '../src/core/ask/scope.mjs';

useTempHome(after);

function fakeTools({ pin = { projectKey: 'demo-00000001' }, store = new Map(), memoryExtra = {} } = {}) {
  const calls = [];
  const key = (scope, name) => `${scope.kind === 'global' ? 'global' : `projects/${scope.projectKey}`}/${name}`;
  const memory = {
    projectByKey: async (k) => (k === 'demo-00000001' || k === 'other-00000002' ? { key: k, name: k.split('-')[0], path: `/p/${k}` } : null),
    list: async (scope) => [...store.entries()].filter(([k]) => k.startsWith(`${scope.kind === 'global' ? 'global' : `projects/${scope.projectKey}`}/`)).map(([k, v]) => ({ name: k.split('/').pop(), description: v.description, paths: v.paths, source: 'ask:t', updated: 'U', bytes: v.body.length, hasFrontmatter: true, hash: 'h' })),
    read: async (scope, name) => { const v = store.get(key(scope, name)); return v ? { text: `---\nname: ${name}\n---\n${v.body}`, meta: { name, description: v.description, paths: v.paths, source: 'ask:t', updated: 'U', extra: {} }, body: v.body } : null; },
    remember: async (scope, { name, body, description, paths, mode }) => {
      calls.push(['remember', key(scope, name), { body, description, paths, mode }]);
      if (name === 'HUGE') throw new MemoryError('ETOOBIG', 'memory: "HUGE" is 99999 bytes, over the 32768-byte cap');
      const prev = store.get(key(scope, name));
      const next = { description: description ?? prev?.description ?? '', paths: paths ?? prev?.paths ?? [], body: mode === 'append' && prev ? `${prev.body.trimEnd()}\n\n${body.trim()}\n` : body };
      store.set(key(scope, name), next);
      return { created: !prev, bytes: next.body.length };
    },
    forget: async (scope, name) => { calls.push(['forget', key(scope, name)]); return store.delete(key(scope, name)); },
    ...memoryExtra,
  };
  const tools = createAskTools({
    buildCatalog: async () => ({ projects: [], workspaces: [], workflows: [] }),
    validateProposal: async () => ({ ok: true, card: {} }),
    pinnedScope: () => pin, redact: redactAskText, limits: ASK_LIMITS,
    memory,
  });
  return { tools, calls, store };
}

test('P4 scope resolution: a write\'s explicit projectKey must be the chat\'s project, reads stay open; the chat\'s project fills a missing key; No project has no project memory to default to; a pinned workspace is not a project', async () => {
  const explicit = fakeTools({ pin: null });
  await assert.rejects(() => explicit.tools.call('remember', { scope: 'project', projectKey: 'other-00000002', name: 'a', body: 'A' }),
    { name: 'AskToolError', message: `remember: ${scopeRefusalText(null, { projectKey: 'other-00000002' })}` });
  assert.deepEqual(await explicit.tools.call('list_memory', { scope: 'project', projectKey: 'other-00000002' }), { project: { projectKey: 'other-00000002', files: [] } });
  await assert.rejects(() => fakeTools({ pin: { projectKey: 'ghost-00000009' } }).tools.call('remember', { scope: 'project', projectKey: 'ghost-00000009', name: 'a', body: 'A' }), { name: 'AskToolError', message: 'remember: unknown projectKey "ghost-00000009" — use list_projects' });
  const pinned = fakeTools();
  await pinned.tools.call('remember', { scope: 'project', name: 'a', body: 'A' });
  assert.equal(pinned.calls[0][1], 'projects/demo-00000001/a');
  const page = fakeTools({ pin: null });
  await assert.rejects(() => page.tools.call('remember', { scope: 'project', name: 'a', body: 'A' }), { name: 'AskToolError', message: `remember: ${scopeRefusalText(null)}` });
  // I2-#6: a project removed from the registry after it was pinned (or after the page moved on)
  // must not create a scope for a project that no longer exists — the explicit path already checked.
  const stale = fakeTools({ pin: { projectKey: 'ghost-00000009' } });
  await assert.rejects(() => stale.tools.call('remember', { scope: 'project', name: 'a', body: 'A' }),
    { name: 'AskToolError', message: 'remember: project "ghost-00000009" is no longer registered — use list_projects' });
  const stalePage = fakeTools({ pin: null });
  await assert.rejects(() => stalePage.tools.call('read_memory', { scope: 'project', name: 'a' }), /read_memory: which project\? pass projectKey/, 'a page context is never read');
  const none = fakeTools({ pin: null });
  await assert.rejects(() => none.tools.call('remember', { scope: 'project', name: 'a', body: 'A' }), { name: 'AskToolError', message: `remember: ${scopeRefusalText(null)}` });
  const ws = fakeTools({ pin: { workspaceId: 'wks-team-0000abcd' } });
  await assert.rejects(() => ws.tools.call('read_memory', { scope: 'project', name: 'a' }), /read_memory: the pinned scope is a workspace — pass projectKey for the member project this belongs to/);
  await assert.rejects(() => ws.tools.call('forget', { scope: 'both', name: 'a' }), /forget: scope must be "global" or "project"/);
  await ws.tools.call('remember', { scope: 'global', name: 'g', body: 'G' });
  assert.equal(ws.calls.at(-1)[1], 'global/g', 'global never needs a project');
});

test('remember: replace vs append, description/paths kept when omitted, paths as string or array, the result shape, store errors', async () => {
  const { tools, calls, store } = fakeTools();
  let r = await tools.call('remember', { scope: 'global', name: 'style', body: 'Terse.\n', description: 'Commit style', paths: 'src/**, test/**' });
  assert.deepEqual(r, { scope: 'global', projectKey: null, scopeKey: 'global', name: 'style', bytes: 7, created: true, mode: 'replace' });
  assert.deepEqual(calls.at(-1)[2], { body: 'Terse.\n', description: 'Commit style', paths: ['src/**', 'test/**'], mode: 'replace' });
  r = await tools.call('remember', { scope: 'global', name: 'style', body: 'Also no emoji.', mode: 'append' });
  assert.equal(r.created, false); assert.equal(r.mode, 'append');
  assert.deepEqual(calls.at(-1)[2], { body: 'Also no emoji.', description: undefined, paths: undefined, mode: 'append' }, 'omitted meta is passed as undefined: the bundle keeps the existing values');
  assert.equal(store.get('global/style').body, 'Terse.\n\nAlso no emoji.\n');
  // Models commonly send JSON null for an optional field: null means "omitted", never "clear".
  await tools.call('remember', { scope: 'global', name: 'style', body: 'Still terse.', mode: 'append', description: null, paths: null });
  assert.deepEqual(calls.at(-1)[2], { body: 'Still terse.', description: undefined, paths: undefined, mode: 'append' }, 'null meta is treated as omitted');
  await tools.call('remember', { scope: 'global', name: 'style', body: 'x', paths: ['a/**', ' b '] });
  assert.deepEqual(calls.at(-1)[2].paths, ['a/**', 'b']);
  await tools.call('remember', { scope: 'global', name: 'style', body: 'x', paths: [] });
  assert.deepEqual(calls.at(-1)[2].paths, [], 'an empty list clears paths explicitly');
  r = await tools.call('remember', { scope: 'project', name: 'conv', body: 'C' });
  assert.deepEqual({ scope: r.scope, projectKey: r.projectKey, scopeKey: r.scopeKey }, { scope: 'project', projectKey: 'demo-00000001', scopeKey: 'projects/demo-00000001' });
  await assert.rejects(() => tools.call('remember', { scope: 'global', name: 'x', body: '   ' }), /remember: body is required/);
  await assert.rejects(() => tools.call('remember', { scope: 'global', name: '', body: 'x' }), /remember: name is required/);
  await assert.rejects(() => tools.call('remember', { scope: 'global', name: 'x', body: 'x', mode: 'merge' }), /remember: mode must be "replace" or "append"/);
  await assert.rejects(() => tools.call('remember', { scope: 'global', name: 'HUGE', body: 'x' }), { name: 'AskToolError', message: 'remember: "HUGE" is 99999 bytes, over the 32768-byte cap' });
});

test('list_memory / read_memory / forget over the fake store: B24 shapes, every string the model sees redacted', async () => {
  const { tools, store } = fakeTools({ pin: { projectKey: 'demo-00000001' } });
  store.set('global/testing', { description: 'How tests run', paths: ['test/**'], body: 'npm ci.\n' });
  store.set('projects/demo-00000001/conv', { description: 'Naming', paths: [], body: 'kebab.\n' });
  const both = await tools.call('list_memory', {});
  assert.deepEqual(both, {
    global: [{ name: 'testing', description: 'How tests run', paths: ['test/**'], source: 'ask:t', updated: 'U', bytes: 8 }],
    project: { projectKey: 'demo-00000001', files: [{ name: 'conv', description: 'Naming', paths: [], source: 'ask:t', updated: 'U', bytes: 7 }] },
  });
  assert.deepEqual(Object.keys(await tools.call('list_memory', { scope: 'global' })), ['global']);
  const noProject = fakeTools({ pin: null });
  assert.deepEqual(await noProject.tools.call('list_memory', {}), { global: [], project: null }, 'no resolvable project ⇒ null, never an error');
  await assert.rejects(() => noProject.tools.call('list_memory', { scope: 'project' }), /list_memory: which project\?/);
  await assert.rejects(() => tools.call('list_memory', { scope: 'everything' }), /list_memory: scope must be "global" or "project"/);
  const f = await tools.call('read_memory', { scope: 'global', name: 'testing' });
  assert.deepEqual(f, { scope: 'global', projectKey: null, name: 'testing', description: 'How tests run', paths: ['test/**'], source: 'ask:t', updated: 'U', body: 'npm ci.\n' },
    'B24: the parsed meta + body, and NO `text` — the model never needs the fence twice');
  // B24/I2-#4: a credential that leaked into a memory body or hook never reaches the transcript.
  store.set('global/secrets', { description: `token ghp_${'a'.repeat(24)} in the hook`, paths: [], body: `Use ghp_${'b'.repeat(24)} for CI.\n` });
  const red = await tools.call('read_memory', { scope: 'global', name: 'secrets' });
  assert.equal(red.body, 'Use ghp_<redacted> for CI.\n');
  assert.equal(red.description, 'token ghp_<redacted> in the hook');
  const listed = (await tools.call('list_memory', { scope: 'global' })).global.find((e) => e.name === 'secrets');
  assert.equal(listed.description, 'token ghp_<redacted> in the hook', 'list rows are redacted too');
  await assert.rejects(() => tools.call('read_memory', { scope: 'global', name: 'nope' }), /read_memory: no memory file "nope" in global/);
  assert.deepEqual(await tools.call('forget', { scope: 'project', name: 'conv' }), { scope: 'project', projectKey: 'demo-00000001', scopeKey: 'projects/demo-00000001', name: 'conv', removed: true });
  await assert.rejects(() => tools.call('forget', { scope: 'project', name: 'conv' }), /forget: no memory file "conv" in project/);
});

test('the REAL memory bundle: remember/forget through the store (ask: source, snapshot, mount refresh) and the page-project resolution', async () => {
  await checkRows([
    { name: 'the REAL bundle on a temp home: remember writes through the store with an ask: source and a snapshot; forget removes; the mount refreshes by scope', run: async () => {
      const p = (await addProject({ name: 'realmem', path: process.cwd() })).find((x) => x.name === 'realmem');
      const th = createThread();
      updateThread(th.id, { context: { pinned: true, projectKey: p.key } });
      const threadId = th.id;
      const tools = createAskTools({ ...defaultToolDeps({ threadId }), ...defaultMemoryDeps({ threadId }) });
      assert.equal(await refreshAskMemoryMount({}), null, 'B33: an empty store mounts NOTHING (the spawn stays byte-identical)');
      const r = await tools.call('remember', { scope: 'project', projectKey: p.key, name: 'conventions', body: 'kebab-case files.\n', description: 'Naming rules' });
      assert.equal(r.created, true);
      const f = await readMemory(memoryRoot(), projectScope(p.key), 'conventions');
      assert.equal(f.meta.source, `ask:${threadId}`);
      assert.equal(f.meta.description, 'Naming rules');
      await tools.call('remember', { scope: 'project', projectKey: p.key, name: 'conventions', body: 'And tests next to sources.', mode: 'append' });
      const f2 = await readMemory(memoryRoot(), projectScope(p.key), 'conventions');
      assert.equal(f2.body, 'kebab-case files.\n\nAnd tests next to sources.\n');
      assert.equal(f2.meta.description, 'Naming rules', 'kept across an append that named no description');
      assert.ok((await listSnapshots(memoryRoot(), projectScope(p.key))).length >= 1, 'every store write snapshots');
      await tools.call('remember', { scope: 'global', name: 'style', body: 'Terse commits.\n' });
      const mount = await refreshAskMemoryMount({ projectKey: p.key, projectName: 'realmem' });
      assert.equal(mount, join(worcaHome(), 'ask', 'memory', p.key));
      assert.equal(existsSync(join(mount, '.claude', 'rules', 'worca', 'global', 'style.md')), true);
      assert.equal(existsSync(join(mount, '.claude', 'rules', 'worca', 'project', 'conventions.md')), true);
      const globalOnly = await refreshAskMemoryMount({});
      assert.equal(globalOnly, join(worcaHome(), 'ask', 'memory', 'global'));
      assert.equal(existsSync(join(globalOnly, '.claude', 'rules', 'worca', 'project')), false, 'no project ⇒ global only');
      await assert.rejects(() => refreshAskMemoryMount({ projectKey: 'not a key' }), /invalid projectKey/,
        'a key that is not a registry key never reaches mkdir — and the guard REJECTS (async), so a .catch() caller sees it too');
      assert.deepEqual(await tools.call('forget', { scope: 'global', name: 'style' }), { scope: 'global', projectKey: null, scopeKey: 'global', name: 'style', removed: true });
      assert.equal(await readMemory(memoryRoot(), GLOBAL_SCOPE, 'style'), null);
    } },
    { name: 'the REAL bundle: No project (even with a stale page projectDir) has no project memory to default to; contextProjectKey is gone; a pinned workspace still needs a member key', run: async () => {
      const p = (await addProject({ name: 'pagemem', path: gitDir('pagemem') })).find((x) => x.name === 'pagemem');
      // What ask-panel.mjs sends on the New / Running / Projects pages: a projectDir, no projectKey.
      const page = createThread();
      updateThread(page.id, { context: { view: 'new', projectDir: p.path, pinned: false } });
      const tools = createAskTools({ ...defaultToolDeps({ threadId: page.id }), ...defaultMemoryDeps({ threadId: page.id }) });
      await assert.rejects(() => tools.call('remember', { scope: 'project', name: 'pagefollow', body: 'From the page.\n' }), { message: `remember: ${scopeRefusalText(null)}` });
      assert.equal('contextProjectKey' in defaultMemoryDeps({ threadId: page.id }).memory, false);
      // MCP registry §9.1: the generic dropdown fallback is not the page's project — memory never defaults to it.
      const fallback = createThread();
      updateThread(fallback.id, { context: { view: 'settings', projectDir: p.path, projectSource: 'fallback', pinned: false } });
      const fbTools = createAskTools({ ...defaultToolDeps({ threadId: fallback.id }), ...defaultMemoryDeps({ threadId: fallback.id }) });
      await assert.rejects(() => fbTools.call('remember', { scope: 'project', name: 'pagefollow', body: 'From the page.\n' }), { message: `remember: ${scopeRefusalText(null)}` });
      assert.equal(await readMemory(memoryRoot(), projectScope(p.key), 'pagefollow'), null);
      const pinnedWs = createThread();
      updateThread(pinnedWs.id, { context: { view: 'new', workspaceId: 'wks-team-0000abcd', pinned: true } });
      const wsTools = createAskTools({ ...defaultToolDeps({ threadId: pinnedWs.id }), ...defaultMemoryDeps({ threadId: pinnedWs.id }) });
      await assert.rejects(() => wsTools.call('remember', { scope: 'project', name: 'x', body: 'y' }),
        /remember: the pinned scope is a workspace — pass projectKey for the member project this belongs to/);
    } },
  ]);
});

test('remember, the REAL bundle: a credential read_memory hid is never replaced by its mark', async () => {
  const p = (await addProject({ name: 'maskmem', path: gitDir('maskmem') })).find((x) => x.name === 'maskmem');
  const th = createThread();
  updateThread(th.id, { context: { pinned: true, projectKey: p.key } });
  const tools = createAskTools({ ...defaultToolDeps({ threadId: th.id }), ...defaultMemoryDeps({ threadId: th.id }) });
  const at = { scope: 'project', projectKey: p.key };
  const URL_LINE = 'Staging: postgres://app:s3cretpw@staging-db:5433/app';
  const npm = `npm_${'a1B2c3D4e5'.repeat(3)}a1B2c3`;
  const stored = `${URL_LINE}\nRegistry token ${npm}\nMigrate first.\n`;
  await tools.call('remember', { ...at, name: 'staging', body: stored, description: `Login ghp_${'b'.repeat(24)}` });
  const saved = (name = 'staging', scope = projectScope(p.key)) => readMemory(memoryRoot(), scope, name);
  const shown = await tools.call('read_memory', { ...at, name: 'staging' });
  const TAG = /#[0-9a-f]{8}/g;
  assert.match(shown.body, /postgres:\/\/\*\*\*#[0-9a-f]{8}@staging-db:5433\/app\nRegistry token npm_\*\*\*#[0-9a-f]{8}\n/);
  assert.equal((await tools.call('list_memory', at)).project.files.find((f) => f.name === 'staging').description, shown.description, 'the hook reads the same in the list');
  await checkRows([
    { name: 'an edit of another line keeps the stored lines behind the marks, and the hook sent back', run: async () => {
      const r = await tools.call('remember', { ...at, name: 'staging', body: shown.body.replace('Migrate first.', 'Migrate, then warm up.'), description: shown.description });
      assert.equal(JSON.stringify(r).includes('s3cretpw'), false, 'the answer never shows what was put back');
      const f = await saved();
      assert.equal(f.body, stored.replace('Migrate first.', 'Migrate, then warm up.'));
      assert.equal(f.meta.description, `Login ghp_${'b'.repeat(24)}`);
    } },
    { name: 'a mark without its tag is refused, in the body and in the hook; nothing is written', run: async () => {
      const before = (await saved()).text;
      await assert.rejects(tools.call('remember', { ...at, name: 'staging', body: 'Staging moved: postgres://***@new-db:5433/app\n' }), /remember: .*redacted value.* without its tag/);
      await assert.rejects(tools.call('remember', { ...at, name: 'staging', body: 'Migrate first.\n', description: 'Login ghp_<redacted> (staging)' }), /remember: .*redacted value.* without its tag/);
      assert.equal((await saved()).text, before);
    } },
    { name: 'a line that ends in Bearer, and a folded header, go back as they were read', run: async () => {
      const token = 'abcdEFGH0123.ijklMNOP4567.qrst';
      const api = `scheme: bearer\nbearerFormat: JWT\nAuthorization: Bearer\n    ${token}\nMigrate first.\n`;
      await tools.call('remember', { ...at, name: 'api', body: api });
      const seen = (await tools.call('read_memory', { ...at, name: 'api' })).body;
      assert.equal(seen.replace(TAG, ''), api.replace(token, '<redacted>'));
      await tools.call('remember', { ...at, name: 'api', body: seen.replace('Migrate first.', 'Migrate, then warm up.') });
      assert.equal((await saved('api')).body, api.replace('Migrate first.', 'Migrate, then warm up.'));
    } },
    { name: 'the same note under a new name keeps its values, a changed line too', run: async () => {
      await tools.call('remember', { ...at, name: 'staging-db', body: shown.body });
      assert.equal((await saved('staging-db')).body, stored);
      await tools.call('remember', { ...at, name: 'staging-2', body: `DB is ${shown.body.split('\n')[0].slice('Staging: '.length)} now\n` });
      assert.equal((await saved('staging-2')).body, 'DB is postgres://app:s3cretpw@staging-db:5433/app now\n');
    } },
    { name: 'two stored lines that read the same but for their tags keep their own values, wherever the chat moves them', run: async () => {
      const two = 'Reader:\npostgres://ro:a1@db/app\nWriter:\npostgres://rw:b2@db/app\nMigrate first.\n';
      await tools.call('remember', { ...at, name: 'twins', body: two });
      const [, ro, , rw] = (await tools.call('read_memory', { ...at, name: 'twins' })).body.split('\n');
      assert.equal(ro.replace(TAG, ''), rw.replace(TAG, ''));
      for (const body of [`Writer:\n${rw}\n---\nReader:\n${ro}\n`, `WRITER, at night:\n${rw}\nReader, by day:\n${ro}\n`, `Writer:\n${rw}\n`]) {
        await tools.call('remember', { ...at, name: 'twins-2', body });
        assert.equal((await saved('twins-2')).body, body.replace(ro, 'postgres://ro:a1@db/app').replace(rw, 'postgres://rw:b2@db/app'));
      }
    } },
    { name: 'notes written from one template, here and in another project, are each edited on their own', run: async () => {
      const other = (await addProject({ name: 'maskmem2', path: gitDir('maskmem2') })).find((x) => x.name === 'maskmem2');
      const note = (n, c) => `CI token: ghp_${c.repeat(24)}\nhost: see the wiki\nservice: ${n}\n`;
      await tools.call('remember', { ...at, name: 'ci-api', body: note('api', 'a') });
      await tools.call('remember', { ...at, name: 'ci-web', body: note('web', 'w') });
      await writeMemory(memoryRoot(), projectScope(other.key), 'ci-api', note('api', 'z'), { source: 'user' });
      const seen = (await tools.call('read_memory', { ...at, name: 'ci-api' })).body;
      await tools.call('remember', { ...at, name: 'ci-api', body: seen.replace('service: api', 'service: api-v2\nowner: Ana') });
      assert.equal((await saved('ci-api')).body, note('api', 'a').replace('service: api', 'service: api-v2\nowner: Ana'));
      const theirs = (await tools.call('read_memory', { scope: 'project', projectKey: other.key, name: 'ci-api' })).body;
      await assert.rejects(tools.call('remember', { ...at, name: 'ci-api', body: theirs }), /redacted value .*another project's/);
    } },
    { name: 'the text of an older read brings its own login back, never the new one; one that somebody else changed since is refused', run: async () => {
      const text = (pw, when) => `Login: amqp://svc:${pw}@mq/db\n${when}\n`;
      await tools.call('remember', { ...at, name: 'undo', body: text('0ldpw', 'In use since 2024.') });
      const first = (await tools.call('read_memory', { ...at, name: 'undo' })).body;
      await tools.call('remember', { ...at, name: 'undo', body: text('n3wpw', 'Rotated 2026-12-20.') });
      await tools.call('remember', { ...at, name: 'undo', body: first });
      assert.equal((await saved('undo')).body, text('0ldpw', 'In use since 2024.'));
      await tools.call('remember', { ...at, name: 'undo-2', body: 'x\n' });
      await writeMemory(memoryRoot(), projectScope(p.key), 'person', text('p1', 'In use since 2024.'), { source: 'user' });
      const before = (await tools.call('read_memory', { ...at, name: 'person' })).body;
      await writeMemory(memoryRoot(), projectScope(p.key), 'person', text('p2', 'Rotated 2026-12-20.'), { source: 'user' });
      await assert.rejects(tools.call('remember', { ...at, name: 'person', body: before }), /redacted value .*changed since you read it.*read_memory/);
      assert.equal((await saved('person')).body, text('p2', 'Rotated 2026-12-20.'));
      // Renamed, and its login changed on the Memory page meanwhile: the note as it reads now is saved whole.
      await tools.call('remember', { ...at, name: 'person-2', body: (await tools.call('read_memory', { ...at, name: 'person' })).body });
      assert.equal((await saved('person-2')).body, text('p2', 'Rotated 2026-12-20.'));
    } },
    { name: 'a login somebody else changed after this chat edited the note is never put back over the new one', run: async () => {
      const text = (pw, more) => `Login: amqp://svc:${pw}@mq/db\n${more}\n`;
      const theirs = (name, body) => writeMemory(memoryRoot(), projectScope(p.key), name, body, { source: 'user' });
      for (const [name, edits] of [['turned', 1], ['turned-twice', 2]]) {
        await theirs(name, text('f0rmer', 'In use since 2024.'));
        const seen = (await tools.call('read_memory', { ...at, name })).body;
        for (let i = 0; i < edits; i++) await tools.call('remember', { ...at, name, body: `${seen}Checked ${i}.\n` });
        const now = `${text('l4ter', 'In use since 2024.')}Rotated.\n`;
        await theirs(name, now);
        // The chat still holds its first read, and changes another line of it.
        await assert.rejects(tools.call('remember', { ...at, name, body: seen.replace('2024', '2023') }), /redacted value .*changed since you read it.*read_memory/);
        assert.equal((await saved(name)).body, now, name);
        // Read again, the same change goes in, with the new login.
        const fresh = (await tools.call('read_memory', { ...at, name })).body;
        await tools.call('remember', { ...at, name, body: fresh.replace('2024', '2023') });
        assert.equal((await saved(name)).body, now.replace('2024', '2023'));
      }
      // Another note of the scope is not somebody else's change: the chat's own older text of this one still goes back.
      await tools.call('remember', { ...at, name: 'own', body: text('1st', 'A.') });
      const first = (await tools.call('read_memory', { ...at, name: 'own' })).body;
      await tools.call('remember', { ...at, name: 'own', body: text('2nd', 'B.') });
      await theirs('beside', 'Something else.\n');
      await tools.call('remember', { ...at, name: 'own', body: first });
      assert.equal((await saved('own')).body, text('1st', 'A.'));
    } },
    { name: 'a note that holds a private key can be edited: the key comes back whole, whatever line ends the chat sends', run: async () => {
      const key = `-----BEGIN RSA PRIVATE KEY-----\n${`${'MIIEkeymaterial'.repeat(4)}\n`.repeat(3)}-----END RSA PRIVATE KEY-----`;
      const note = `Deploy key:\n${key}\nMigrate first.\n`;
      await tools.call('remember', { ...at, name: 'keyed', body: note });
      const seen = (await tools.call('read_memory', { ...at, name: 'keyed' })).body;
      assert.equal(seen.includes('MIIE'), false);
      const edited = seen.replace('Migrate first.', 'Migrate twice.');
      await tools.call('remember', { ...at, name: 'keyed', body: edited });
      assert.equal((await saved('keyed')).body, note.replace('Migrate first.', 'Migrate twice.'));
      await tools.call('remember', { ...at, name: 'keyed', body: edited.replace(/\n/g, '\r\n') });
      assert.equal((await saved('keyed')).body.replace(/\r\n/g, '\n'), note.replace('Migrate first.', 'Migrate twice.'));
      await assert.rejects(tools.call('remember', { ...at, name: 'keyed', body: `Deploy key:\n${seen.split('\n')[2]}\n` }), /not as read_memory returned it/);
    } },
    { name: 'a note forgotten and saved under another name keeps its value; one another change removed is refused, never masked', run: async () => {
      await tools.call('remember', { ...at, name: 'old', body: 'Login: amqp://svc:q0pw@mq/one\n' });
      const seen = (await tools.call('read_memory', { ...at, name: 'old' })).body;
      await tools.call('forget', { ...at, name: 'old' });
      await tools.call('remember', { ...at, name: 'new', body: seen });
      assert.equal((await saved('new')).body, 'Login: amqp://svc:q0pw@mq/one\n');
      // A section moved to a note of its own after it was cut from the first one.
      await tools.call('remember', { ...at, name: 'new', body: 'No login here.\n' });
      await tools.call('remember', { ...at, name: 'split', body: seen });
      assert.equal((await saved('split')).body, 'Login: amqp://svc:q0pw@mq/one\n');
      await writeMemory(memoryRoot(), projectScope(p.key), 'theirs', 'Login: amqp://svc:theirs@mq/two\n', { source: 'user' });
      const theirs = (await tools.call('read_memory', { ...at, name: 'theirs' })).body;
      await tools.call('remember', { ...at, name: 'other', body: 'A change of this chat while the note was there.\n' });
      await removeMemory(memoryRoot(), projectScope(p.key), 'theirs', { source: 'user' });
      await assert.rejects(tools.call('remember', { ...at, name: 'mine', body: theirs }), /redacted value .*changed or removed/);
      assert.equal(await saved('mine'), null);
      // A sandbox run's held note is not Chat's to know about: the refusal reads as if there had never been one.
      await writeMemory(memoryRoot(), projectScope(p.key), 'held', 'Login: amqp://svc:h3ld@mq/three\n', { source: 'sandbox:pl_1' });
      await removeMemory(memoryRoot(), projectScope(p.key), 'held', { source: 'user' });
      const { redactTagged } = await import('../src/core/ask/mark-tags.mjs');
      await assert.rejects(tools.call('remember', { ...at, name: 'mine', body: redactTagged('Login: amqp://svc:h3ld@mq/three\n') }), /stands for nothing in this memory any more/);
    } },
    { name: 'a line cut from a note goes into another one, beside a line of a third note', run: async () => {
      await tools.call('remember', { ...at, name: 'solo', description: 'Where the queue is', body: 'Login: amqp://svc:s0lo@mq/solo\n' });
      const seen = (await tools.call('read_memory', { ...at, name: 'solo' })).body;
      await tools.call('remember', { ...at, name: 'solo', body: 'Moved.\n' });
      await tools.call('remember', { ...at, name: 'solo-2', body: seen });
      assert.equal((await saved('solo-2')).body, 'Login: amqp://svc:s0lo@mq/solo\n');
      for (const n of ['a', 'b']) await tools.call('remember', { ...at, name: `pair-${n}`, body: `Login: amqp://svc:pw-${n}@mq/pair\n` });
      const [a, b] = await Promise.all(['a', 'b'].map(async (n) => (await tools.call('read_memory', { ...at, name: `pair-${n}` })).body));
      await tools.call('remember', { ...at, name: 'pair-a', body: `${b}${a}` });
      assert.equal((await saved('pair-a')).body, 'Login: amqp://svc:pw-b@mq/pair\nLogin: amqp://svc:pw-a@mq/pair\n');
    } },
    { name: 'a note written over with another one\'s text gets that one\'s login; a note renamed and renamed back keeps the newest', run: async () => {
      const text = (pw, when) => `Login: amqp://svc:${pw}@mq/db\n${when}\n`;
      await tools.call('remember', { ...at, name: 'db', body: text('0ldpw', 'In use since 2024.\nAsk Ana.') });
      await tools.call('remember', { ...at, name: 'db-new', body: text('n3wpw', 'Rotated 2026-12-20.') });
      const read = async (name) => (await tools.call('read_memory', { ...at, name })).body;
      const fresh = await read('db-new');
      await tools.call('remember', { ...at, name: 'db', body: (await read('db')).replace('2024', '2025') });
      assert.equal((await saved('db')).body, text('0ldpw', 'In use since 2025.\nAsk Ana.'), 'its own text edited');
      await tools.call('remember', { ...at, name: 'db', body: fresh });
      assert.equal((await saved('db')).body, text('n3wpw', 'Rotated 2026-12-20.'));
      // Renamed (db-new → live), rotated by the person there, renamed back: the login of the note that is there counts.
      await tools.call('remember', { ...at, name: 'live', body: fresh });
      await tools.call('forget', { ...at, name: 'db-new' });
      await writeMemory(memoryRoot(), projectScope(p.key), 'live', text('n3wer', 'Rotated 2026-12-21.'), { source: 'user' });
      await tools.call('remember', { ...at, name: 'db-new', body: await read('live') });
      assert.equal((await saved('db-new')).body, text('n3wer', 'Rotated 2026-12-21.'));
    } },
    { name: 'a refusal says what works: append for more text, the Memory page for the rest, never to leave a stored line out', run: async () => {
      const why = (input) => tools.call('remember', { ...at, name: 'staging', ...input }).then(() => assert.fail('saved'), (e) => e.message);
      const changed = await why({ body: 'Staging moved: postgres://***@new-db:5433/app\n' });
      assert.match(changed, /Read the note again with read_memory .*tag included.*use mode "append" with the new text only/);
      assert.doesNotMatch(changed, /[Ll]eave (?:it|that line) out/);
      assert.match(await why({ body: `npm_***${/npm_\*{3}(#[0-9a-f]{8})/.exec(shown.body)[1]}`.replace('npm_', '') }), /Send the mark back with what it is attached to/);
    } },
    { name: 'a project note\'s mark is refused in the global memory: the value would go with the project note', run: async () => {
      await assert.rejects(tools.call('remember', { scope: 'global', name: 'staging', body: shown.body }), /redacted value .*the global memory's/);
      assert.equal(await saved('staging', GLOBAL_SCOPE), null);
    } },
    { name: 'append: a mark with its tag brings its value, one without is refused, and ordinary stars pass', run: async () => {
      await assert.rejects(tools.call('remember', { ...at, name: 'staging', mode: 'append', body: 'Also postgres://***@staging-db:5433/other' }), /redacted value/);
      await tools.call('remember', { ...at, name: 'staging-2', mode: 'append', body: shown.body.split('\n')[0].replace('/app', '/other') });
      assert.match((await saved('staging-2')).body, /postgres:\/\/app:s3cretpw@staging-db:5433\/other\n$/);
      await tools.call('remember', { ...at, name: 'staging', mode: 'append', body: 'Rated ***' });
      assert.match((await saved()).body, /s3cretpw[\s\S]*Rated \*\*\*\n$/);
    } },
    { name: 'a note about marks, where no stored note hides one, is saved as sent', run: async () => {
      await tools.call('remember', { ...at, name: 'marks', body: 'The log shows AKIA*** for a key id.\n' });
      assert.equal((await saved('marks')).body, 'The log shows AKIA*** for a key id.\n');
    } },
  ]);
});

test('team memory: list_memory adds the read-only team rows only when the deps provide them; read_memory falls back to a team note; forget names it', async () => {
  const team = [{ name: 'deploy-trap', description: 'Read before deploying', paths: [], updated: '2026-10-16T09:00:00.000Z', author: 'Ana', shadowed: false }];
  const { tools } = fakeTools({ pin: { projectKey: 'demo-00000001' }, memoryExtra: {
    listTeam: async () => team,
    readTeam: async (_k, name) => (name === 'deploy-trap' ? { meta: { name, description: 'Read before deploying', paths: [], updated: team[0].updated }, body: 'Migrate first.\n', author: 'Ana' } : null),
  } });
  const listed = await tools.call('list_memory', { scope: 'project' });
  assert.deepEqual(listed.project.team.map((t) => [t.name, t.author]), [['deploy-trap', 'Ana']]);
  const read = await tools.call('read_memory', { scope: 'project', name: 'deploy-trap' });
  assert.equal(read.layer, 'team');
  assert.equal(read.readOnly, true);
  assert.match(read.body, /Migrate first/);
  await assert.rejects(tools.call('forget', { scope: 'project', name: 'deploy-trap' }), /teammate's shared note with no copy on this machine/);
  const { tools: plain } = fakeTools({ pin: { projectKey: 'demo-00000001' } });
  assert.equal('team' in (await plain.call('list_memory', { scope: 'project' })).project, false, 'no team deps (or off): the result shape is unchanged');
  const { tools: broken } = fakeTools({ pin: { projectKey: 'demo-00000001' }, memoryExtra: { listTeam: async () => { throw new Error('team.json unreadable'); } } });
  const half = (await broken.call('list_memory', { scope: 'project' })).project;
  assert.deepEqual([Array.isArray(half.files), 'team' in half], [true, false], 'a broken team snapshot never costs list_memory its local half');
});

test('team memory, the REAL bundle: the Ask mount carries an opted-in project\'s team folder (local names shadow), list/read show the team rows, remember changes a team note whole, off empties the folder', async () => {
  const { writeProjectSettings } = await import('../src/core/settings-cascade.mjs');
  const { teamNoteText, _testing: team } = await import('../src/core/memory-team.mjs');
  const { writeMemory } = await import('../src/core/memory-store.mjs');
  const { readdirSync } = await import('node:fs');
  const p = (await addProject({ name: 'teamask', path: gitDir('teamask') })).find((x) => x.name === 'teamask');
  writeProjectSettings({ projectKey: p.key }, { 'memory.team': true });
  const at = new Date().toISOString();   // a fresh snapshot: the turn's background refresh does not fetch
  const entry = (name, body) => team.noteEntry(name, teamNoteText({ name, description: `About ${name}`, paths: [], updated: at }, body, { author: 'Ana' }));
  team.writeSnapshot(p.key, { schema: 1, branch: 'worca-memory', headSha: 'f'.repeat(40), fetchedAt: at, missing: false,
    notes: { deploy: entry('deploy', 'Migrate first.'), style: entry('style', 'Team style.') } });
  await writeMemory(memoryRoot(), projectScope(p.key), 'style', '---\nname: style\ndescription: Mine\n---\nMy style.\n', { source: 'user' });
  const base = await refreshAskMemoryMount({ projectKey: p.key, projectName: 'teamask' });
  const teamDir = join(base, '.claude', 'rules', 'worca', 'team');
  assert.deepEqual(readdirSync(teamDir), ['deploy.md'], 'style is shadowed by the local note');
  const th = createThread();
  updateThread(th.id, { context: { pinned: true, projectKey: p.key } });   // P4: writes go to the chat's own project
  const tools = createAskTools({ ...defaultToolDeps({ threadId: th.id }), ...defaultMemoryDeps({ threadId: th.id }) });
  const listed = await tools.call('list_memory', { scope: 'project', projectKey: p.key });
  assert.deepEqual(listed.project.team.map((t) => [t.name, t.author, t.shadowed]), [['deploy', 'Ana', false], ['style', 'Ana', true]]);
  const read = await tools.call('read_memory', { scope: 'project', projectKey: p.key, name: 'deploy' });
  assert.deepEqual([read.layer, read.readOnly, read.author], ['team', true, 'Ana']);
  // remember on a team-only note changes THAT note (D2): append adds under the team's body, an omitted hook keeps the
  // team's — the write replaces the team version for everyone, so it must never drop the teammate's text.
  await tools.call('remember', { scope: 'project', projectKey: p.key, name: 'deploy', mode: 'append', body: 'Also warm the cache.' });
  const changed = await readMemory(memoryRoot(), projectScope(p.key), 'deploy');
  assert.match(changed.body, /Migrate first\.\n\nAlso warm the cache\./);
  assert.equal(changed.meta.description, 'About deploy');
  assert.equal(changed.meta.extra.author, undefined, 'never the team\'s extras');
  writeProjectSettings({ projectKey: p.key }, { 'memory.team': null });
  await refreshAskMemoryMount({ projectKey: p.key, projectName: 'teamask' });
  assert.deepEqual(readdirSync(teamDir), [], 'off: the team folder is emptied');
  assert.equal('team' in (await tools.call('list_memory', { scope: 'project', projectKey: p.key })).project, false, 'off: the shape before team memory');
});

test('team memory, the REAL bundle: remember of a teammate\'s note keeps a hook longer than this machine\'s cap whole (D4, D13)', async () => {
  const { writeProjectSettings } = await import('../src/core/settings-cascade.mjs');
  const { teamNoteText, _testing: team } = await import('../src/core/memory-team.mjs');
  const p = (await addProject({ name: 'teamhook', path: gitDir('teamhook') })).find((x) => x.name === 'teamhook');
  writeProjectSettings({ projectKey: p.key }, { 'memory.team': true });
  const at = new Date().toISOString();
  const hook = `Read before deploying: ${'the staging pipeline needs a manual approval, '.repeat(4)}end.`;   // a teammate's cap is higher
  assert.ok(hook.length > 160);
  team.writeSnapshot(p.key, { schema: 1, branch: 'worca-memory', headSha: 'f'.repeat(40), fetchedAt: at, missing: false, deleted: [],
    notes: { longhook: team.noteEntry('longhook', teamNoteText({ name: 'longhook', description: hook, paths: [], updated: at }, 'Team body.', { author: 'Ana' })) } });
  const th = createThread();
  updateThread(th.id, { context: { pinned: true, projectKey: p.key } });   // P4: writes go to the chat's own project
  const tools = createAskTools({ ...defaultToolDeps({ threadId: th.id }), ...defaultMemoryDeps({ threadId: th.id }) });
  await tools.call('remember', { scope: 'project', projectKey: p.key, name: 'longhook', mode: 'append', body: 'Also warm the cache.' });
  const changed = await readMemory(memoryRoot(), projectScope(p.key), 'longhook');
  assert.equal(changed.meta.description, hook, 'the team\'s hook, whole: clipped here, the share would cut it for everyone');
  assert.match(changed.body, /Team body\.\n\nAlso warm the cache\./);
});

test('team memory, the REAL bundle: a case variant of a teammate\'s note name reads, appends to and names the team\'s note (m1, D4, D9)', async () => {
  const { writeProjectSettings } = await import('../src/core/settings-cascade.mjs');
  const { teamNoteText, _testing: team } = await import('../src/core/memory-team.mjs');
  const p = (await addProject({ name: 'teamcase', path: gitDir('teamcase') })).find((x) => x.name === 'teamcase');
  writeProjectSettings({ projectKey: p.key }, { 'memory.team': true });
  const at = new Date().toISOString();
  team.writeSnapshot(p.key, { schema: 1, branch: 'worca-memory', headSha: 'f'.repeat(40), fetchedAt: at, missing: false, deleted: [],
    notes: { Deploy: team.noteEntry('Deploy', teamNoteText({ name: 'Deploy', description: 'Read before deploying', paths: ['infra/**'], updated: at }, 'Migrate first.', { author: 'Ana' })) } });
  const th = createThread();
  updateThread(th.id, { context: { pinned: true, projectKey: p.key } });
  const tools = createAskTools({ ...defaultToolDeps({ threadId: th.id }), ...defaultMemoryDeps({ threadId: th.id }) });
  const read = await tools.call('read_memory', { scope: 'project', projectKey: p.key, name: 'deploy' });
  assert.deepEqual([read.layer, read.name], ['team', 'Deploy'], 'read_memory finds the team\'s note under its own spelling');
  await assert.rejects(tools.call('forget', { scope: 'project', projectKey: p.key, name: 'DEPLOY' }), /"Deploy" is a teammate's shared note/);
  const r = await tools.call('remember', { scope: 'project', projectKey: p.key, name: 'deploy', mode: 'append', body: 'Also warm the cache.' });
  assert.equal(r.name, 'Deploy', 'the write keeps the team\'s spelling');
  assert.deepEqual((await listMemory(memoryRoot(), projectScope(p.key))).map((e) => e.name), ['Deploy'], 'never a second spelling that would replace the team\'s note');
  const changed = await readMemory(memoryRoot(), projectScope(p.key), 'Deploy');
  assert.match(changed.body, /Migrate first\.\n\nAlso warm the cache\./, 'append adds under the team\'s body');
  assert.deepEqual([changed.meta.description, changed.meta.paths], ['Read before deploying', ['infra/**']]);
});

test('team memory, the REAL bundle: a credential read_memory hid in a team note is kept too: that note edited, under another name, and beside a local one', async () => {
  const { writeProjectSettings } = await import('../src/core/settings-cascade.mjs');
  const { teamNoteText, _testing: team } = await import('../src/core/memory-team.mjs');
  const p = (await addProject({ name: 'teammask', path: gitDir('teammask') })).find((x) => x.name === 'teammask');
  writeProjectSettings({ projectKey: p.key }, { 'memory.team': true });
  const updated = new Date().toISOString();
  const entry = (name, body) => team.noteEntry(name, teamNoteText({ name, description: 'Read before deploying', paths: [], updated }, body, { author: 'Ana' }));
  team.writeSnapshot(p.key, { schema: 1, branch: 'worca-memory', headSha: 'f'.repeat(40), fetchedAt: updated, missing: false, deleted: [],
    notes: { queue: entry('queue', 'Login: amqp://svc:t3am@mq/x\nWarm up.'), both: entry('both', 'Login: amqp://svc:theirs@mq/y\nWarm up.') } });
  await writeMemory(memoryRoot(), projectScope(p.key), 'both', 'Login: amqp://svc:mine@mq/y\nWarm up.\n', { source: 'user' });
  const th = createThread();
  updateThread(th.id, { context: { pinned: true, projectKey: p.key } });
  const tools = createAskTools({ ...defaultToolDeps({ threadId: th.id }), ...defaultMemoryDeps({ threadId: th.id }) });
  const at = { scope: 'project', projectKey: p.key };
  const shown = async (name) => (await tools.call('read_memory', { ...at, name })).body;
  const saved = async (name) => (await readMemory(memoryRoot(), projectScope(p.key), name))?.body;
  const queue = await shown('queue');
  await tools.call('remember', { ...at, name: 'queue-2', body: queue });
  assert.match(await saved('queue-2'), /svc:t3am@mq/, 'under another name');
  await tools.call('remember', { ...at, name: 'queue', body: queue.replace('Warm up.', 'Warm up twice.') });
  assert.match(await saved('queue'), /svc:t3am@mq\/x\nWarm up twice\./, 'the team\'s note itself');
  await tools.call('remember', { ...at, name: 'both', body: (await shown('both')).replace('Warm up.', 'Warm up twice.') });
  assert.match(await saved('both'), /svc:mine@mq\/y\nWarm up twice\./, 'the local note is the one the chat reads');
  writeProjectSettings({ projectKey: p.key }, { 'memory.team': 'only' });
  await writeMemory(memoryRoot(), projectScope(p.key), 'both', 'Login: amqp://svc:mine@mq/y\nWarm up.\n', { source: 'user' });
  const read = await tools.call('read_memory', { ...at, name: 'both' });
  await tools.call('remember', { ...at, name: 'both', body: read.body.replace('Warm up.', 'Warm up twice.') });
  assert.equal(read.layer, 'team');
  assert.match(await saved('both'), /svc:theirs@mq\/y\nWarm up twice\./, 'team notes only: the chat read the team\'s');
});

test('remember, the REAL bundle: a note another process saves between the read and the write is not lost', async () => {
  const tools = createAskTools({ ...defaultToolDeps({ threadId: createThread().id }), ...defaultMemoryDeps({ threadId: createThread().id }) });
  const file = join(memoryRoot(), 'global', 'raced.md');
  const theirs = '---\nname: raced\n---\nTheir line.\n';
  // The snapshot copy stands between the two: the other process saves right after it.
  const during = async (fn) => {
    const real = fs.promises.cp;
    let left = 1;
    fs.promises.cp = async (...a) => { const r = await real.apply(fs.promises, a); if (String(a[0]).endsWith('raced.md') && left-- > 0) writeFileSync(file, theirs); return r; };
    syncBuiltinESMExports();
    try { return await fn(); } finally { fs.promises.cp = real; syncBuiltinESMExports(); }
  };
  const save = (o) => tools.call('remember', { scope: 'global', name: 'raced', ...o });
  await save({ body: 'First line.\n' });
  await during(() => save({ body: 'My line.', mode: 'append' }));
  assert.equal((await readMemory(memoryRoot(), GLOBAL_SCOPE, 'raced')).body, 'Their line.\n\nMy line.\n', 'the append is made again on the new text');
  await save({ body: 'First line.\n' });
  await assert.rejects(during(() => save({ body: 'Written from the old text.\n' })), /"raced" changed since it was read/);
  assert.equal((await readMemory(memoryRoot(), GLOBAL_SCOPE, 'raced')).body, 'Their line.\n', 'a replace leaves it');
});
