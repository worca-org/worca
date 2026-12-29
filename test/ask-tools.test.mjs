import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { createAskTools, AskToolError } from './helpers/ask-tools.mjs';
import { isSecretPath as isProtectedBasename } from '../src/core/secret-paths.mjs';
import { defaultToolDeps } from '../src/core/ask/tool-deps.mjs';
import { GUARDRAIL_PRESETS } from '../src/core/guardrails.mjs';
import { ASK_LIMITS } from '../src/core/ask/limits.mjs';
import { redactAskText } from '../src/core/ask/redact.mjs';
import { htmlToText } from '../src/core/ask/html-text.mjs';

useTempHome(after);

const DIFF = [
  'diff --git a/src/app.js b/src/app.js',
  'index 1..2 100644',
  '--- a/src/app.js',
  '+++ b/src/app.js',
  '@@ -1,2 +1,3 @@',
  ' keep',
  '-old line',
  '+new line',
  '+another',
  'diff --git a/config/.env b/config/.env',
  '--- /dev/null',
  '+++ b/config/.env',
  '@@ -0,0 +1 @@',
  '+API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz',
  'diff --git a/docs/notes.md b/docs/notes.md',
  '--- a/docs/notes.md',
  '+++ b/docs/notes.md',
  '@@ -1 +1 @@',
  '-ghp_abcdefghijklmnopqrstuvwxyz0123456789',
  '+clean',
  '',
].join('\n');

const ROW_P = { id: '4e1f2a9b', project_key: 'demo-00000001', workspace_key: null, target: 'project', title: 'Fix login', status: 'done', phase: 'done',
  started_at: '2026-08-20T09:00:00.000Z', updated_at: '2026-08-20T10:00:00.000Z', total_cost_usd: 1.25, prompt: 'Fix the login bug',
  branch: JSON.stringify({ source: 'main', feature: 'worca-cc/fix-login-4e1f2a9b' }), workspace_meta: null, guardrails_id: 'normal', archived_at: null };
const ROW_W = { id: '8c3d12ab', project_key: 'app-00000001', workspace_key: 'wks-team-0000abcd', target: 'workspace', title: 'Rename', status: 'running', phase: 'implement',
  started_at: '2026-08-21T09:00:00.000Z', updated_at: null, total_cost_usd: 0, prompt: 'Rename everywhere',
  branch: JSON.stringify({ source: null, feature: 'worca-cc/rename-8c3d12ab' }),
  workspace_meta: JSON.stringify({ workspaceId: 'wks-team-0000abcd', workspaceName: 'Team', projectKeys: ['app-00000001', 'lib-00000002'], projects: [{ projectKey: 'app-00000001', projectName: 'app', projectDir: '/p/app' }, { projectKey: 'lib-00000002', projectName: 'lib', projectDir: '/p/lib' }] }),
  guardrails_id: 'secure', archived_at: null };
const ROW_A = { ...ROW_P, id: 'aaaaaaaa', title: 'Archived one', archived_at: '2026-08-01T00:00:00.000Z' };
const ROW_B = { ...ROW_P, id: 'bbbbbbbb', project_key: 'other-00000003', title: 'Other project run', status: 'error', total_cost_usd: 0.5 };
const ROW_S = { ...ROW_P, id: 'cccccccc', title: 'Leak ghp_abcdefghijklmnopqrstuvwxyz0123456789', prompt: 'use AKIAIOSFODNN7EXAMPLE please' };
const LITE = [
  { id: '8c3d12ab', title: 'Rename', status: 'running', startedAt: ROW_W.started_at, branch: 'worca-cc/rename-8c3d12ab', sourceBranch: null, guardrailsId: 'secure', totalCostUsd: null, mtime: 0,
    projectKey: 'workspaces/wks-team-0000abcd', projectName: 'app', workspaceName: 'Team', projectDir: '/p/app', target: 'workspace' },
  { id: '4e1f2a9b', title: 'Fix login', status: 'done', startedAt: ROW_P.started_at, branch: 'worca-cc/fix-login-4e1f2a9b', sourceBranch: 'main', guardrailsId: 'normal', totalCostUsd: 1.25, mtime: Date.parse(ROW_P.updated_at),
    projectKey: 'demo-00000001', projectName: 'Demo', projectDir: '/p/demo' },
  { id: 'bbbbbbbb', title: 'Other project run', status: 'error', startedAt: null, branch: null, sourceBranch: null, guardrailsId: null, totalCostUsd: 0.5, mtime: 5,
    projectKey: 'other-00000003', projectName: 'Other', projectDir: '/p/other' },
];
const diffs = new Map([['4e1f2a9b', DIFF], ['8c3d12ab', `# app-00000001\n${DIFF}`]]);
const HTML_PAGE = '<!doctype html><html><head><title>Deploy ghp_abcdefghijklmnopqrstuvwxyz0123456789 notes</title><style>body { color: red }</style>'
  + '<script>window.secret = "never";</script></head><body><h1>Deploy</h1><p>token ghp_abcdefghijklmnopqrstuvwxyz0123456789 here</p>'
  + '<ul><li>first step</li><li>second step</li></ul></body></html>';
const calls = [];
const fake = {
  buildCatalog: async () => ({ projects: [{ key: 'demo-00000001', name: 'Demo', path: '/p/demo' }], workspaces: [{ id: 'wks-team-0000abcd', name: 'Team', projectKeys: ['app-00000001', 'lib-00000002'] }],
    workflows: [{ id: 'wf_default', name: 'Default', domain: 'coding', origin: null, steps: [[{ nodeId: 's0', key: 'planner', displayName: 'Planner', description: '' }]], feedbacks: [] }] }),
  listAllPipelines: async (opts) => { calls.push(['listAllPipelines', opts]); return LITE; },
  lookupPipelineRow: (key, id) => {
    if (key === 'demo-00000001' && id === '4e1f2a9b') return ROW_P;
    if (key === 'workspaces/wks-team-0000abcd' && id === '8c3d12ab') return ROW_W;
    if (key === 'demo-00000001' && id === 'aaaaaaaa') return ROW_A;
    return null;
  },
  findPipelineRowById: (id) => [ROW_P, ROW_W, ROW_A, ROW_B, ROW_S].find((r) => r.id === id) ?? null,
  totalsFor: (row) => ({ cost: row.total_cost_usd > 0 ? row.total_cost_usd : (row.id === '8c3d12ab' ? 0.33 : null), active: null }),
  runStatusLine: () => 'Ready to ship',
  readStoreMeta: (key) => (key === 'demo-00000001' ? { name: 'Demo' } : null),
  readDiffPatch: async (row) => diffs.get(row.id) ?? null,
  hasDiffPatch: async (row) => diffs.has(row.id),
  readAttachment: (id) => (id === 'att_00000001'
    ? { name: 'notes.md', text: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789 here\nsecond line\n' }
    : id === 'att_00000002'
      ? { name: 'shot.png', kind: 'image', mime: 'image/png', bytes: 2048, path: '/home/ask/ask_00000001/att/att_00000002.png' }
      : id === 'att_00000003'
        ? { name: 'page.html', kind: 'text', mime: 'text/html', text: HTML_PAGE }
        : null),
  htmlToText,
  validateProposal: async (input) => ({ ok: true, card: { echoed: input } }),
  protectedPaths: GUARDRAIL_PRESETS.normal.protectedPaths, isSecretPath: isProtectedBasename,
  redact: redactAskText,
  limits: ASK_LIMITS,
};
const tools = createAskTools(fake);

test('a card the server makes again from the call, and a list of saved things, reach the model redacted: a stored credential and a refusal that quotes one', async () => {
  const LOGIN = 'https://svc:q0pw@git.example.test/o/r';
  const { sequenceToolFamily } = await import('../src/core/ask/sequence-tools.mjs');
  const { securityToolFamily } = await import('../src/core/ask/security-tools.mjs');
  let ok = true;
  const answer = async () => (ok ? { ok: true, card: { type: 'x', title: `Use ${LOGIN}`, rows: [{ from: LOGIN, command: `git push ${LOGIN}` }] } } : { ok: false, errors: [`"${LOGIN}" is not allowed`] });
  const bundle = { validateChange: answer, validate: answer, validateProposal: answer };
  let pin = null;
  const t = createAskTools({ ...fake, validateProposal: answer, pinnedScope: () => pin, toolFamilies: [sequenceToolFamily, securityToolFamily], sequences: bundle,
    security: {}, envProposals: { validateSpecChange: answer, validateBuild: answer },
    schedules: { ...bundle, preview: () => (ok ? { ok: true, schedule: { title: LOGIN } } : { ok: false, errors: [LOGIN] }), timeZone: () => 'UTC', now: () => 0, defaults: () => ({}) },
    policy: bundle, metrics: bundle, away: { ...bundle, read: answer }, clones: bundle, projectChanges: bundle, workspaceChanges: bundle, actions: bundle, mcpServers: bundle, proxy: { ...bundle, validateFlagOn: answer },
    models: { ...bundle, list: answer, providers: answer, test: answer, endpointModels: answer, copilotModels: answer },
    listPresets: () => [{ id: 'rp_1', name: LOGIN, scope: { kind: 'global' }, setup: {} }],
    scripts: { enabled: true, runNeedsCard: async () => false, save: async () => (ok ? { ok: true, warnings: [LOGIN] } : { ok: false, errors: [LOGIN] }), test: async () => ({ ok: false, errors: [LOGIN] }) } });
  const calls = {
    propose_run: { prompt: 'x' }, propose_run_sequence: {}, preview_schedule: { when: '02:00' }, propose_schedule_change: {}, propose_policy_change: {}, propose_metrics_change: {}, propose_away_mode_change: {},
    propose_clone_project: {}, propose_project_change: {}, propose_workspace_change: { kind: 'create' }, propose_actions_change: {}, propose_mcp_change: {}, propose_network_proxy_change: {}, propose_corporate_proxy_on: {},
    propose_environment_spec_change: {}, propose_environment_build: {},
    propose_model_change: {}, list_models: {}, get_providers: {}, test_provider: { provider: 'openai' }, list_endpoint_models: { baseUrl: 'https://x' }, list_copilot_models: {}, list_presets: {},
    save_script: { key: 'a', meta: {}, source: 'x', overwrite: true }, test_script: { key: 'a' },
  };
  for (const [name, input] of Object.entries(calls)) {
    pin = name.startsWith('propose_environment') ? { projectKey: 'proj-aaaa1111' } : null;
    for (ok of [true, false]) {
      const text = JSON.stringify(await t.call(name, input));
      assert.equal(text.includes('q0pw'), false, `${name} (${ok ? 'a card' : 'a refusal'}): ${text}`);
      assert.match(text, /https:\/\/\*\*\*@git\.example\.test/, `${name} says where the credential was: ${text}`);
    }
  }
});

test('call() reads deps.turnOrigin: run-event checks the allow list, any other origin does not', async () => {
  const { runEventToolDeps, RUN_EVENT_NOT_APPLIED } = await import('../src/core/ask/run-events.mjs');
  const UUID = '0b3c1a2e-4f5d-4e6a-8b7c-9d0e1f2a3b4c';
  const woken = createAskTools({ ...fake, turnOrigin: 'run-event', ...runEventToolDeps() });
  assert.deepEqual(woken.list(), tools.list(), 'the tool list does not change, so the cached prompt does not');
  assert.deepEqual(await woken.call('list_projects', {}), await tools.call('list_projects', {}), 'an allowed tool answers as today');
  await assert.rejects(woken.call('track_run', { id: UUID }), (err) => err instanceof AskToolError && err.message === RUN_EVENT_NOT_APPLIED);
  await assert.rejects(woken.call('track_run', 'not an object'), (err) => err.message === RUN_EVENT_NOT_APPLIED, 'refused before the input is read');
  for (const turnOrigin of ['person', 'event']) {
    const t = createAskTools({ ...fake, turnOrigin, ...runEventToolDeps() });
    assert.deepEqual(await t.call('track_run', { id: UUID }), { ok: true, tracked: { id: UUID, resolved: false } }, `${turnOrigin}: as today`);
  }
});

test('get_run_diff: protected basenames dropped, redaction, path filter, paging, archived/missing', async () => {
  const d = await tools.call('get_run_diff', { id: '4e1f2a9b' });
  assert.equal(d.available, true);
  assert.deepEqual(d.files, [{ path: 'src/app.js', added: 2, removed: 1 }, { path: 'docs/notes.md', added: 1, removed: 1 }], 'config/.env dropped');
  assert.ok(!d.text.includes('.env') && !d.text.includes('sk-ant-'), 'the protected section is gone entirely');
  assert.ok(d.text.includes('-ghp_<redacted>'), 'remaining sections are redacted');
  assert.equal(d.truncated, false);
  assert.equal(d.nextOffset, d.totalBytes);
  const one = await tools.call('get_run_diff', { id: '4e1f2a9b', path: 'docs/notes.md' });
  assert.ok(one.text.startsWith('diff --git a/docs/notes.md'));
  assert.ok(!one.text.includes('src/app.js'));
  assert.equal(one.files.length, 2, 'files always lists every kept section');
  const page = await tools.call('get_run_diff', { id: '4e1f2a9b', maxBytes: 40 });
  assert.equal(page.truncated, true);
  assert.ok(page.text.endsWith('\n'));
  const rest = await tools.call('get_run_diff', { id: '4e1f2a9b', offset: page.nextOffset, maxBytes: 200000 });
  assert.equal(page.text + rest.text, d.text, 'pages concatenate to the whole');
  const ws = await tools.call('get_run_diff', { id: '8c3d12ab', workspaceId: 'wks-team-0000abcd' });
  assert.deepEqual(ws.files[0], { path: 'src/app.js', added: 2, removed: 1, projectKey: 'app-00000001' });
  assert.deepEqual(await tools.call('get_run_diff', { id: 'aaaaaaaa' }), { available: false, files: [], text: '', truncated: false, totalBytes: 0, nextOffset: 0 });
  assert.equal((await tools.call('get_run_diff', { id: 'bbbbbbbb' })).available, false, 'no patch file');
  assert.equal((await tools.call('get_run_diff', { id: '4e1f2a9b', maxBytes: 10_000_000 })).truncated, false, 'maxBytes clamped to 200000, still whole here');
  const tiny = await tools.call('get_run_diff', { id: '4e1f2a9b', maxBytes: 0 });
  assert.equal(tiny.truncated, true, 'maxBytes clamped up to 1');
  assert.ok(tiny.text.length <= 1);
});

const RENAME_PATCH = [
  'diff --git a/config/.env b/config/env.sample',
  'similarity index 95%',
  'rename from config/.env',
  'rename to config/env.sample',
  '--- a/config/.env',
  '+++ b/config/env.sample',
  '@@ -1,3 +1,3 @@',
  '-API_KEY=sk-live-REALSECRET-0001',
  '-DB_PASSWORD=hunter2-realpass',
  ' SHARED=keepme',
  '+API_KEY=xxx',
  '+DB_PASSWORD=xxx',
  'diff --git a/docs/ok.md b/docs/ok.md',
  '--- a/docs/ok.md',
  '+++ b/docs/ok.md',
  '@@ -1 +1 @@',
  '+fine',
  '',
].join('\n');

test('get_run_diff renames: out of a credential file is dropped (old lines never ship); a harmless rename ships under its new path', async () => {
  await checkRows([
    { name: 'get_run_diff: a rename OUT OF a credential file is dropped — the old file`s lines never ship', run: async () => {
      for (const [tier, protectedPaths] of [
        ['normal', GUARDRAIL_PRESETS.normal.protectedPaths],
        ['secure', defaultToolDeps({ threadId: 'ask_00000001' }).protectedPaths],
      ]) {
        const t = createAskTools({ ...fake, protectedPaths, readDiffPatch: async () => RENAME_PATCH });
        const d = await t.call('get_run_diff', { id: '4e1f2a9b' });
        assert.deepEqual(d.files.map((f) => f.path), ['docs/ok.md'], `${tier}: the renamed credential file is not listed`);
        for (const secret of ['sk-live-REALSECRET-0001', 'hunter2-realpass', 'config/.env', 'env.sample']) {
          assert.ok(!d.text.includes(secret), `${tier}: ${secret} never reaches the model`);
        }
      }
      const bare = createAskTools({ ...fake, protectedPaths: defaultToolDeps({ threadId: 'ask_00000001' }).protectedPaths,
        readDiffPatch: async () => 'diff --git a/a b/old.pem b/plain.txt\n+++ b/plain.txt\n@@ -1 +1 @@\n PRIVATE KEY MATERIAL\n' });
      const b = await bare.call('get_run_diff', { id: '4e1f2a9b' });
      assert.deepEqual(b.files, [], 'a rename out of a .pem is dropped even under its harmless new name');
      assert.equal(b.text, '');
    } },
    { name: 'get_run_diff: a HARMLESS rename still ships, listed under its new path', run: async () => {
      const t = createAskTools({ ...fake,
        readDiffPatch: async () => 'diff --git a/docs/a.md b/docs/b.md\nsimilarity index 90%\nrename from docs/a.md\nrename to docs/b.md\n--- a/docs/a.md\n+++ b/docs/b.md\n@@ -1 +1 @@\n-x\n+y\n' });
      const d = await t.call('get_run_diff', { id: '4e1f2a9b' });
      assert.deepEqual(d.files, [{ path: 'docs/b.md', added: 1, removed: 1 }], 'files[].path is the NEW path');
      assert.ok(d.text.includes('rename from docs/a.md'), 'and the section ships whole');
    } },
  ]);
});
