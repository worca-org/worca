import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { commit, inChrome, useAppInChrome } from './helpers/app-in-chrome.mjs';
import { waitFor } from './helpers/wait.mjs';
import { readPluginConfig } from '../src/core/plugin-config.mjs';
import { listGlobalModels } from '../src/core/settings.mjs';

const app = useAppInChrome();
const { home, get, call, addProject, skipSetupGuide } = app;

test('a plugin shows its rights before it is installed, and again before an update that asks for more', inChrome, async () => {
  const { page } = app;
  await skipSetupGuide();
  const shop = join(home, 'corner-shop');
  const release = (version, more) => commit(shop, { 'plugins/helper-kit/worca-cc-plugin.json': {
    name: 'helper-kit', version, engines: { 'worca-cc-api': '>=5 <6' }, setup: { node: true },
    chatChannels: [{ id: 'main', platform: 'telegram', module: './worker.mjs', capabilities: { inbound: true, outbound: true },
      configSchema: [{ key: 'botToken', type: 'text', label: 'Bot token', secret: true }] }],
    models: [{ id: 'far-model', label: 'Far model', env: { ANTHROPIC_BASE_URL: 'https://models.example.net/v1' } }], ...more } });
  commit(join(home, 'bin'), { npm: '#!/bin/sh\nmkdir -p node_modules\n' });
  chmodSync(join(home, 'bin', 'npm'), 0o755);
  process.env.PATH = join(home, 'bin') + delimiter + process.env.PATH;
  commit(shop, {
    'worca-cc-marketplace.json': { name: 'Corner shop', plugins: ['plugins/helper-kit'] },
    'plugins/helper-kit/worker.mjs': 'export const createChannelWorker = () => ({ start() {}, stop() {}, send() {} });',
    'plugins/helper-kit/package.json': {},
    'plugins/helper-kit/package-lock.json': { lockfileVersion: 3, packages: { '': {} } },
    'plugins/helper-kit/agents/fixer.md': '---\nname: fixer\ndescription: fixes\ntools: Read, Bash\n---\nFix it.\n',
    'plugins/helper-kit/agents/fixer.meta.json': { metaVersion: 2, key: 'fixer', displayName: 'Fixer', agentFile: 'fixer.md', runnerType: 'producer',
      inputs: [{ id: 'task', type: 'md' }], outputs: [{ id: 'notes', type: 'md', filename: 'notes.md' }] },
  });
  const first = release('0.1.0');
  const { marketplace } = await call('POST', '/api/marketplaces', { url: shop });
  const installed = async () => (await get('/api/plugins')).plugins.find((p) => p.name === 'helper-kit')?.pinnedSha;

  await page.open(`marketplace/browse/${marketplace.id}/helper-kit`);
  for (const right of ['inbound', 'botToken', 'npm ci --prefix', 'Bash', 'https://models.example.net/v1', first.slice(0, 7)]) await page.sees(right);
  await page.press('button', 'Cancel');
  assert.equal(await installed(), undefined);
  await page.press('button', /^helper-kit/);
  await page.press('button', 'Install');
  await waitFor(installed);
  assert.equal(await installed(), first);

  const asksMore = { modelSecrets: [{ key: 'farKey', label: 'Far key' }], mcpServers: { lookout: { type: 'stdio', command: 'lookout-mcp', args: ['--all'] } },
    models: [{ id: 'far-model', label: 'Far model', env: { ANTHROPIC_AUTH_TOKEN: { secret: 'farKey' } } }] };
  const shown = release('0.2.0', asksMore);
  await page.go('projects');
  await page.go('marketplace/installed/helper-kit');
  await page.press('button', 'Review update');
  for (const right of ['farKey', 'lookout', shown.slice(0, 7)]) await page.sees(right);
  const isOff = async () => (await page.find('button', 'Update helper-kit')).properties.some((p) => p.name === 'disabled' && p.value.value);
  assert.equal(await isOff(), true);
  const newer = release('0.3.0', asksMore);
  await page.press('checkbox', "I've reviewed these changes");
  await page.press('button', 'Update helper-kit');
  await page.sees(newer.slice(0, 7));
  assert.equal(await installed(), first);
  assert.equal(await isOff(), true);
  await page.press('checkbox', "I've reviewed these changes");
  await page.press('button', 'Update helper-kit');
  await waitFor(async () => (await installed()) !== first);
  assert.equal(await installed(), newer);
});

test('limits saved in Settings hold, and a refused or lost save says so and changes nothing', inChrome, async () => {
  const { page } = app;
  await skipSetupGuide();
  const ONE_RUN = 'Per-pipeline cost limit (USD)'; const ALL_RUNS = 'Total cost limit (USD)';
  const save = () => page.press('button', 'Save', ['spinbutton', ALL_RUNS]);
  const others = ({ pipelineCostLimitUsd, totalCostLimitUsd, ...rest }) => rest;
  const limits = async () => { const s = await get('/api/settings'); return [s.pipelineCostLimitUsd, s.totalCostLimitUsd]; };
  const before = await get('/api/settings');
  await page.open('settings/runs');
  await page.type('spinbutton', ONE_RUN, '12.5');
  await page.type('spinbutton', ALL_RUNS, '80');
  await save();
  assert.deepEqual(await limits(), [12.5, 80]);
  assert.deepEqual(others(await get('/api/settings')), others(before));
  await page.open('settings/runs');
  assert.deepEqual([await page.valueOf('spinbutton', ONE_RUN), await page.valueOf('spinbutton', ALL_RUNS)], [12.5, 80]);
  const offline = (off) => page.send('Network.emulateNetworkConditions', { offline: off, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  for (const { typed, lost = false } of [{ typed: '-5' }, { typed: '500', lost: true }]) {
    await page.type('spinbutton', ONE_RUN, typed);
    await offline(lost);
    await save();
    await offline(false);
    const isMarked = (field) => field.properties.some((p) => p.name === 'invalid' && p.value.value === 'true');
    await waitFor(async () => isMarked(await page.find('spinbutton', ONE_RUN)) || (await page.look('alert')).length)
      .catch(() => assert.fail(`${typed}: the page does not say that it was not saved`));
    assert.ok(!/\bSaved\b/.test(await page.text()), typed);
    assert.equal(await page.valueOf('spinbutton', ONE_RUN), Number(typed));
    assert.deepEqual(await limits(), [12.5, 80], typed);
  }

  const saveAway = async () => { await page.press('button', 'Save', ['checkbox', 'No cap']); return (await get('/api/settings')).nightMode; };
  await page.press('DisclosureTriangle', 'Limits');
  await page.press('radio', 'All runs');
  assert.ok(!('spendCapUsd' in await saveAway()));
  await page.go('projects');
  await page.go('settings/runs');
  await page.press('DisclosureTriangle', 'Limits');
  await page.press('checkbox', 'No cap');
  assert.equal((await saveAway()).spendCapUsd, null);

  const project = await addProject('with its own limit');
  const own = `/api/projects/${project.key}/settings`;
  const cap = async () => (await get(own)).effective.pipelineCostLimitUsd.value;
  await call('PATCH', own, { pipelineCostLimitUsd: 3 });
  assert.equal(await cap(), 3);
  await page.go(`projects/${project.key}/settings`);
  await page.type('spinbutton', /^\$12\.50/, '');
  await page.press('button', 'Save', ['spinbutton', /^\$12\.50/]);
  assert.equal(await cap(), 12.5);
});

function leavesThatDiffer(one, two, at = '') {
  if (at.endsWith('updatedAt') || JSON.stringify(one) === JSON.stringify(two)) return [];
  if (!one || !two || typeof one !== 'object' || typeof two !== 'object') return [at];
  return [...new Set([...Object.keys(one), ...Object.keys(two)])].flatMap((k) => leavesThatDiffer(one[k], two[k], `${at}/${k}`));
}

test('a saved thing renamed in its editor changes its name and nothing else', inChrome, async () => {
  const { page } = app;
  await skipSetupGuide();
  const project = await addProject('renames');
  const actions = `/api/projects/${project.key}/actions`;
  await call('POST', '/api/models', { id: 'priced', label: 'Old name', efforts: ['high'], cost: { perMtok: { input: 0.5, output: 1.5, cacheWrite1h: 3 } }, env: { TEAM: 'blue-4321' },
    upstream: { provider: 'openai', api: 'openai-chat', model: 'gpt-x', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-stored-1234', headers: { 'X-Team': 'a' },
      capabilities: { toolCalls: true, vision: false, reasoning: true, reasoningEfforts: ['low', 'high'], maxPromptTokens: 65536 } } });
  await call('POST', '/api/guardrails', { name: 'Old name', settings: { honorProjectSettings: true, envScrub: true, envAllowlist: ['CI'], protectedPaths: ['.env'], deny: ['Bash(rm *)'] } });
  await call('POST', '/api/presets', { name: 'Old name', scope: { kind: 'project', projectDir: project.path },
    setup: { workflowId: 'wf_default', engine: 'claude', guardrailsId: 'gr_old-name', humanInLoop: false, sourceBranch: 'main', syncBeforeStart: false, tags: ['x'] } });
  await call('PUT', actions, { setup: 'npm ci', builtins: { editor: false, terminal: true, fileManager: false, copyCommand: false }, actions: [
    { id: 'web', label: 'Old name', kind: 'service', cmd: 'vite', cmdWin32: 'vite.cmd', cwd: 'web', openUrl: 'http://localhost:{PORT}',
      env: [{ name: 'PORT', type: 'port', value: 5173 }, { name: 'MODE', type: 'text', value: 'dev' }], ready: { kind: 'output', text: 'ready in', timeoutMs: 30000 } },
    { id: 'test', label: 'Test', kind: 'task', cmd: 'npm test', cmdWin32: 'npm.cmd test', cwd: '.', env: [], openUrl: null, ready: { kind: 'immediate' } }] });
  const tracker = join(home, 'tracker');
  const asked = [{ key: 'site', type: 'text', label: 'Site' }, { key: 'token', type: 'text', label: 'Token', secret: true }, { key: 'board', type: 'text', label: 'Board' }];
  commit(tracker, { 'index.mjs': 'export default {};', 'worca-cc-plugin.json': { name: 'tracker', version: '1.0.0', engines: { 'worca-cc-api': '>=3 <4' },
    taskSources: [{ id: 'main', displayName: 'Tracker', module: './index.mjs', inputs: [{ key: 'task', type: 'task-browser', label: 'Task' }], configSchema: asked }] } });
  await call('POST', '/api/plugins/link', { dir: tracker });
  await call('PUT', '/api/plugins/tracker/config', { values: { site: 'Old name', token: 'tok-5678', board: 'B7' } });

  const editors = [
    { what: 'model', at: 'models/model/priced', first: 'Edit', field: 'Name', read: () => listGlobalModels().find((m) => m.id === 'priced') },
    { what: 'guardrail set', at: 'settings/guardrails/gr_old-name', field: 'Set name', read: () => get('/api/guardrails/gr_old-name') },
    { what: 'run preset', at: 'settings/presets', first: 'Rename', field: 'Name', read: async () => (await get('/api/presets')).presets[0] },
    { what: 'project action', at: `projects/${project.key}/actions`, field: 'Label', read: () => get(actions) },
    { what: 'plugin settings', at: 'marketplace/installed/tracker/settings', field: 'Site', read: () => readPluginConfig('tracker', asked) },
  ];
  await page.open();
  for (const { what, at, first, field, read } of editors) {
    const before = await read();
    assert.ok(JSON.stringify(before).includes('"Old name"'), what);
    await page.go(at);
    if (first) await page.press('button', first);
    await page.type('textbox', field, 'New name');
    await page.press('button', 'Save', ['textbox', field]);
    const after = await read();
    assert.equal(leavesThatDiffer(before, after).length, 1, `${what}: ${leavesThatDiffer(before, after)}`);
    assert.equal(JSON.stringify(after).replace('"New name"', '"Old name"').length, JSON.stringify(before).length, what);
    await page.key('Escape');
  }
});
