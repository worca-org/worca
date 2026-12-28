import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commit, inChrome, useAppInChrome } from './helpers/app-in-chrome.mjs';
import { waitFor } from './helpers/wait.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { VIEW_NAMES, SETTINGS_TABS } from '../ui/public/router.mjs';
import { TABS as MARKETPLACE_TABS } from '../ui/public/marketplace/page.mjs';
import { MODELS_PAGE_TABS } from '../ui/public/models/page-tabs.mjs';
import { CX_TABS } from '../ui/public/mcp-servers/connectors-shell.mjs';
import { GROUP_TABS } from '../ui/public/group-page.mjs';
import { GLOBAL_SCOPE, memoryRoot, writeMemory } from '../src/core/memory-store.mjs';

const app = useAppInChrome();
const { home, get, call, addProject, skipSetupGuide } = app;

test('every Delete and Remove asks first, Cancel leaves everything, and yes takes only the thing that was named', inChrome, async () => {
  const { page } = app;
  await skipSetupGuide();
  const mine = await addProject('my own folder');
  const { project: made } = await call('POST', '/api/projects/create', { name: 'made by worca' });
  writeFileSync(join(made.path, 'work.txt'), 'hours of it');
  for (const name of ['habits', 'other']) await writeMemory(memoryRoot(), GLOBAL_SCOPE, name, 'Be brief.\n', { source: 'user', now: new Date().toISOString() });
  for (const name of ['Tight', 'Loose']) await call('POST', '/api/guardrails', { name, settings: { deny: ['Bash(rm *)'] } });
  const chats = [];
  for (const title of ['Old talk', 'Other talk']) chats.push((await call('POST', '/api/ask/threads', { title })).thread.id);
  const run = await seedPipeline(mine.path, { title: 'Finished work', status: 'done', phase: 'done' });
  await seedPipeline(mine.path, { title: 'Other work', status: 'done', phase: 'done' });
  const everything = async () => [
    ...(await get('/api/projects')).projects.map((p) => p.key), ...(await get('/api/memory/global')).files.map((f) => f.name),
    ...(await get('/api/guardrails')).guardrails.map((g) => g.id), ...(await get('/api/ask/threads')).threads.map((c) => c.id),
    ...(await get('/api/history')).pipelines.map((p) => p.id), ...[mine.path, made.path, run.dir].filter(existsSync)].sort();
  const dialog = () => page.run(() => [...document.querySelectorAll('dialog[open], [role=dialog], [role=alertdialog]')].filter((d) => d.getClientRects().length).map((d) => d.innerText).join());

  await page.open();
  for (const { at, first = [], ask, names, yes, gone } of [
    { at: 'settings/memory', first: ['button', 'Open habits.md'], ask: ['button', 'Delete'], names: 'habits', yes: 'Delete', gone: ['habits'] },
    { at: 'settings/guardrails', ask: ['button', 'Delete', ['StaticText', 'Tight']], names: 'Tight', yes: 'Delete', gone: ['gr_tight'] },
    { at: `chat/${chats[0]}`, first: ['button', 'More for Old talk'], ask: ['menuitem', /^Delete/], names: 'Old talk', yes: 'Delete', gone: [chats[0]] },
    { at: 'running', first: ['button', 'More for Finished work'], ask: ['menuitem', /^Delete/], names: '1 run', yes: 'Delete', gone: [run.id, run.dir] },
    { at: `projects/${made.key}`, ask: ['button', 'Remove'], names: made.displayPath, yes: /^Delete folder/, gone: [made.key, made.path] },
    { at: `projects/${mine.key}`, ask: ['button', 'Remove'], names: mine.name, yes: /^Remove project/, gone: [mine.key] },
  ]) {
    const before = await everything();
    await page.go(at);
    for (const answer of ['Cancel', yes]) {
      if (first.length) await page.press(...first);
      await page.press(...ask);
      await waitFor(async () => (await dialog()).includes(names)).catch(async () => assert.fail(`${at} does not name ${names}: ${await dialog()}`));
      assert.deepEqual(await everything(), before, at);
      await page.press('button', answer);
      if (answer === 'Cancel') assert.deepEqual(await everything(), before, at);
    }
    await waitFor(async () => (await everything()).length <= before.length - gone.length).catch(() => {});
    assert.deepEqual(await everything(), before.filter((x) => !gone.includes(x)), at);
  }
});

test('every page and every settings tab opens without an error, also when saved names hold markup', inChrome, async () => {
  const { page } = app;
  await skipSetupGuide();
  const NAME = '<img src=x onerror="window.__ran=1">';
  const one = await addProject(NAME);
  const two = await addProject('plain');
  const { workspace } = await call('POST', '/api/workspaces', { name: NAME, projectPaths: [one.path, two.path] });
  const { thread } = await call('POST', '/api/ask/threads', { title: NAME });
  const done = await seedPipeline(one.path, { title: NAME, status: 'done', phase: 'done' });
  const { flags } = await get('/api/settings');
  await call('POST', '/api/settings', { flags: Object.fromEntries(Object.keys(flags).map((key) => [key, true])) });
  await call('PUT', `/api/runs/${done.id}/labels`, { labels: ['<b>tag</b>'] });
  const start = (more) => call('POST', '/api/run', { projectDir: one.path, prompt: NAME, title: NAME, workflowId: 'wf_default', mock: true, ...more });
  const live = await start();
  await start({ scheduledFor: new Date(Date.now() + 864e5).toISOString() });
  const { nodes, wires } = await get('/api/workflows/wf_default');
  const { workflow } = await call('POST', '/api/workflows', { name: NAME, version: 2, domain: 'general', nodes, wires });
  await writeMemory(memoryRoot(), GLOBAL_SCOPE, 'marked', `${NAME}\n`, { source: 'user', now: new Date().toISOString() });
  await call('POST', '/api/models', { id: 'marked', label: NAME, upstream: { provider: 'openai', api: 'openai-chat', model: 'x', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k' } });
  const source = join(home, 'marked-source');
  commit(source, { 'worca-cc-marketplace.json': { name: NAME, plugins: ['p'] }, 'p/worca-cc-plugin.json': { name: 'marked-kit', description: NAME, version: '1.0.0', engines: { 'worca-cc-api': '>=5 <6' } } });
  const { marketplace } = await call('POST', '/api/marketplaces', { url: source });
  const { group } = await call('POST', '/api/run-groups', { name: NAME, pipelineIds: [done.id] });

  const project = `projects/${one.key}`; const space = `workspaces/${workspace.id}`;
  const named = [project, space, 'projects', 'workspaces', 'running', 'schedules', 'marketplace/marketplaces', 'settings/memory', 'models/model/marked',
    `workflows/${workflow.id}`, `chat/${thread.id}`, `history/${done.key}/${done.id}`, `running/${live.runId}`, `group/${group.id}`];
  const under = (parent, tabs) => tabs.map((tab) => `${parent}/${tab}`);
  const all = new Set([...named, ...VIEW_NAMES, ...under('settings', SETTINGS_TABS), ...under('marketplace', MARKETPLACE_TABS), ...under('models', MODELS_PAGE_TABS), ...under(`group/${group.id}`, GROUP_TABS.map(([x]) => x)),
    ...CX_TABS.map(([, , route]) => route), ...under(project, ['team', 'memory', 'settings', 'mcp', 'actions', 'automations']), ...under(space, ['map', 'team', 'actions', 'automations']),
    'settings/runs/actions', 'settings/general/network-proxy', 'models/jobs/helpers', 'models/providers/openai', 'new/schedule', `marketplace/browse/${marketplace.id}/marked-kit`,
    'plugins', 'guardrails/gr_strict', 'settings/plugins', 'settings/mcp', 'settings/models', 'settings/providers', 'providers', 'composer', 'agents', 'scripts', 'agent-create']);
  const shown = () => page.run(() => ({
    headings: [...document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role=heading]')].filter((h) => h.checkVisibility()).length,
    text: [...document.querySelectorAll('main, [role=dialog]')].map((x) => x.innerText + [...x.querySelectorAll('input')].map((i) => i.value)).join(),
  }));
  page.faults.length = 0;
  await page.open();
  for (const at of all) {
    await page.go(at);
    await waitFor(async () => { const { headings, text } = await shown(); return headings && text.length > 100 && (!named.includes(at) || text.includes(NAME)); })
      .catch(async () => assert.fail(`${at} is empty, or does not show ${named.includes(at) ? NAME : 'anything'} as text: ${JSON.stringify(await shown()).slice(0, 1000)}`));
    assert.equal(await page.run(() => window.__ran), undefined, at);
    assert.deepEqual(page.faults, [], at);
  }
  await call('POST', '/api/stop', { runId: live.runId });
});
