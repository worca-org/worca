import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { rm, mkdir, writeFile, readFile, readdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { useGitSandbox } from './helpers/metrics-git.mjs';
import { createV2Agent } from './helpers/export-fixtures.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { loadAgentRegistry } from '../src/core/agent-registry.mjs';
import { writeMarketplaces } from '../src/core/marketplaces.mjs';
import { stripHostCredentials } from '../src/core/host-credentials.mjs';
import { exportWorkflowToMarketplace, _testing } from '../src/core/marketplace-publish.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
useGitSandbox(before, after);
const execFileP = promisify(execFile);
const dirs = [];
const tmp = async (p) => { const d = tmpDir(p); dirs.push(d); return d; };
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));
afterEach(() => _testing.reset());

const git = async (cwd, ...args) => (await execFileP('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd })).stdout.trim();
const HOSTED = 'https://github.com/acme/market.git';
const FORK = 'https://github.com/me/market.git';
const ADO = 'https://dev.azure.com/org/proj/_git/market';
const BRANCH = 'worca/plugin/shared-flow';
let workflowId, agentMd;

async function writeTree(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    if (rel.startsWith('__')) continue;
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), text);
  }
}
async function makeMarket({ index = true, files = {}, symlinks = {} } = {}) {
  const src = await tmp('mkt-src-');
  await git(src, 'init', '-q', '-b', 'main');
  await writeTree(src, { 'README.md': '# market\n', ...files,
    ...(index ? { 'worca-cc-marketplace.json': JSON.stringify({ name: 'Acme', plugins: files.__plugins || [] }, null, 2) + '\n' } : {}) });
  for (const [rel, target] of Object.entries(symlinks)) {
    await mkdir(dirname(join(src, rel)), { recursive: true });
    await symlink(target, join(src, rel));
  }
  await git(src, 'add', '-A'); await git(src, 'commit', '-qm', 'c1');
  const bare = join(await tmp('mkt-bare-'), 'market.git');
  await git(tmpdir(), 'clone', '-q', '--bare', src, bare);
  const fork = join(await tmp('mkt-fork-'), 'market.git');
  await git(tmpdir(), 'clone', '-q', '--bare', bare, fork);
  return { bare, fork };
}
const remoteTip = async (bare, ref = BRANCH) => (await git(bare, 'ls-remote', bare, `refs/heads/${ref}`)).split(/\s+/)[0] || '';
const showAt = (bare, ref, path) => git(bare, 'show', `${ref}:${path}`);

function stub({ bare, fork, canPush = true, prs = new Map(), over = {} }) {
  const calls = { createPr: [], editPrBody: [], fork: 0 };
  _testing.setDeps({
    transport: (url) => ({ [HOSTED]: bare, [FORK]: fork, [ADO]: bare })[url] || url,
    gitEnv: async () => ({ env: stripHostCredentials(process.env), error: null }),
    access: async () => ({ ok: true, canPush }),
    fork: async () => { calls.fork += 1; return { ok: true, owner: 'me', repo: 'market', slug: 'me/market' }; },
    providerAvailable: async () => ({ ok: true }),
    createPr: async (o) => {
      calls.createPr.push(o);
      if (prs.has(o.head)) return { ok: true, url: prs.get(o.head), existed: true };
      prs.set(o.head, 'https://github.com/acme/market/pull/1');
      return { ok: true, url: prs.get(o.head), existed: false };
    },
    editPrBody: async (o) => { calls.editPrBody.push(o); return { ok: true }; },
    runCases: async () => ({ scripts: [], passed: 0, failed: 0, unchecked: 0, stopped: false, problems: [] }),
    ...over,
  });
  return calls;
}

before(async () => {
  delete process.env.WORCA_CLONE_ALLOW;
  const key = await createV2Agent({ key: 'sharedAgent', displayName: 'Shared Agent', description: 'a user agent to bundle',
    runnerType: 'producer', order: 50, markdown: '---\nname: sharedAgent\n---\n# Shared Agent\n' });
  agentMd = loadAgentRegistry()[key].agentPath;
  assert.ok(agentMd, 'the fixture agent has an agentPath');
  const tpl = await writeGraphWorkflow({ name: 'Shared Flow', domain: 'coding',
    nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 100, config: {} },
      { id: 'n_plan', kind: 'agent', key: 'planner', x: 120, y: 100, config: {} },
      { id: 'n_shared', kind: 'agent', key: 'sharedAgent', x: 240, y: 100, config: {} },
      { id: 'n_end', kind: 'end', x: 360, y: 100, config: {} }],
    wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_plan', port: 'task' } },
      { id: 'w2', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_shared', port: 'task' } },
      { id: 'w3', from: { node: 'n_shared', port: 'out' }, to: { node: 'n_end', port: 'result' } }] });
  workflowId = tpl.id;
  writeMarketplaces({ seededBuiltin: true, marketplaces: {
    acme: { id: 'acme', url: 'https://github.com/acme/market', name: 'Acme', description: '', addedAt: new Date().toISOString(), lastSync: null, plugins: [], warnings: [] },
    loc: { id: 'loc', url: '/srv/market', name: 'Local', description: '', addedAt: new Date().toISOString(), lastSync: null, plugins: [], warnings: [] },
    ado: { id: 'ado', url: 'https://dev.azure.com/org/proj/_git/market', name: 'ADO', description: '', addedAt: new Date().toISOString(), lastSync: null, plugins: [], warnings: [] },
  } });
});

test('sharing a workflow pushes one commit with the plugin and its index entry to its own branch, opens one PR and leaves main alone', async () => {
  const { bare, fork } = await makeMarket({ files: { __plugins: ['plugins/other'], 'plugins/other/worca-cc-plugin.json': '{"name":"other","version":"1.0.0"}\n' } });
  const calls = stub({ bare, fork });
  const mainBefore = await remoteTip(bare, 'main');
  const r = await exportWorkflowToMarketplace({ workflowId, marketplaceId: 'acme', draft: true });
  assert.equal(r.status, 'opened');
  assert.equal(r.prUrl, 'https://github.com/acme/market/pull/1');
  assert.deepEqual([r.name, r.subdir, r.branch, r.base, r.oldVersion, r.newVersion], ['shared-flow', 'plugins/shared-flow', BRANCH, 'main', null, '0.1.0']);
  assert.equal(await remoteTip(bare, 'main'), mainBefore, 'the base branch is never pushed');
  assert.equal(await git(bare, 'rev-list', '--count', `main..${BRANCH}`), '1');
  assert.deepEqual(JSON.parse(await showAt(bare, BRANCH, 'worca-cc-marketplace.json')).plugins, ['plugins/other', 'plugins/shared-flow']);
  assert.equal(JSON.parse(await showAt(bare, BRANCH, 'plugins/shared-flow/worca-cc-plugin.json')).version, '0.1.0');
  assert.match(await showAt(bare, BRANCH, 'plugins/shared-flow/agents/sharedAgent.md'), /Shared Agent/);
  assert.equal(await git(bare, 'log', '-1', '--format=%an', BRANCH), 'Worca');
  const pr = calls.createPr[0];
  assert.deepEqual([calls.createPr.length, pr.base, pr.head, pr.repo, pr.headOwner, pr.draft], [1, 'main', BRANCH, 'acme/market', null, true]);
  assert.doesNotMatch(JSON.stringify(r), /worca-mkt-publish-|market\.git/, 'no scratch or local paths leak');
});

test('a symbolic link in the marketplace never leads a write out of the clone: refused, and nothing is pushed', async () => {
  const idxJson = JSON.stringify({ name: 'Elsewhere', plugins: [] }) + '\n';
  const mkOutside = async (files = {}) => {
    const out = await tmp('mkt-outside-');
    for (const [rel, text] of Object.entries(files)) await writeFile(join(out, rel), text);
    return out;
  };
  const cases = [
    { name: 'plugins -> outside (an ancestor of the plugin folder)', market: async (out) => ({ symlinks: { plugins: out } }) },
    { name: 'no index: <name> -> outside (the plugin folder itself)', market: async (out) => ({ index: false, symlinks: { 'shared-flow': out } }) },
    { name: 'worca-cc-marketplace.json -> outside (the index is read and rewritten through it)', outsideFiles: { 'index.json': idxJson },
      market: async (out) => ({ index: false, symlinks: { 'worca-cc-marketplace.json': join(out, 'index.json') } }) },
    { name: 'update: plugins/shared-flow/agents -> outside (inside an existing plugin folder)', market: async (out) => ({ files: { __plugins: ['plugins/shared-flow'], 'plugins/shared-flow/worca-cc-plugin.json': '{"name":"shared-flow","version":"1.0.0"}\n' }, symlinks: { 'plugins/shared-flow/agents': out } }) },
  ];
  for (const c of cases) {
    const out = await mkOutside(c.outsideFiles);
    const { bare, fork } = await makeMarket(await c.market(out));
    const calls = stub({ bare, fork });
    await assert.rejects(exportWorkflowToMarketplace({ workflowId, marketplaceId: 'acme' }),
      { code: 'MARKETPLACE_INVALID' }, c.name);
    assert.deepEqual((await readdir(out)).sort(), Object.keys(c.outsideFiles || {}), `${c.name}: nothing written outside the clone`);
    if (c.outsideFiles) assert.equal(await readFile(join(out, 'index.json'), 'utf8'), idxJson, `${c.name}: the target file is untouched`);
    assert.equal(await remoteTip(bare), '', `${c.name}: nothing pushed`);
    assert.equal(calls.createPr.length, 0, `${c.name}: no PR`);
  }
});

test('a credential in a plugin file stops the share: the refusal names the file, never the value, and nothing is pushed', async () => {
  const original = await readFile(agentMd, 'utf8');
  const live = 'live-push-credential-0123456789abcdef';
  try {
    await writeFile(agentMd, `${original}\nexport GH_TOKEN=ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345\n`);
    let { bare, fork } = await makeMarket();
    let calls = stub({ bare, fork });
    await assert.rejects(exportWorkflowToMarketplace({ workflowId, marketplaceId: 'acme' }),
      (e) => e.code === 'VALIDATION_FAILED' && /plugins\/shared-flow\/agents\/sharedAgent\.md/.test(e.message) && !/ghp_/.test(e.message));
    assert.equal(await remoteTip(bare), '');
    assert.equal(calls.createPr.length, 0);
    await writeFile(agentMd, `${original}\nsecret: ${live}\n`);
    for (const holder of ['read', 'write']) {
      ({ bare, fork } = await makeMarket());
      calls = stub({ bare, fork, over: { gitEnv: async (role) => ({ env: { ...stripHostCredentials(process.env), ...(role === holder && { WORCA_GIT_TOKEN: live }) }, error: null }) } });
      await assert.rejects(exportWorkflowToMarketplace({ workflowId, marketplaceId: 'acme' }),
        (e) => e.code === 'VALIDATION_FAILED' && !e.message.includes(live), `the token of the ${holder} access alone`);
      assert.equal(await remoteTip(bare), '', holder);
    }
  } finally {
    await writeFile(agentMd, original);
  }
});
