import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { inChrome, useAppInChrome } from './helpers/app-in-chrome.mjs';
import { waitFor } from './helpers/wait.mjs';
import { _testing as mock } from '../src/core/engines/mock.mjs';

const app = useAppInChrome();
const { get, call, addProject, skipSetupGuide, cutConnections } = app;

test('a new person gets from an empty home through the setup guide to a connected model and a first answer', inChrome, async () => {
  const { page } = app;
  const KEY = 'sk-first-start-4242';
  const keysSeen = [];
  const models = http.createServer((req, res) => {
    keysSeen.push(req.headers.authorization);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'tiny-1', object: 'model' }, { id: 'tiny-2', object: 'model' }] }));
  });
  await new Promise((done) => { models.listen(0, '127.0.0.1', done); });
  after(() => models.close());
  const before = await get('/api/settings');

  await page.open();
  await page.press('button', 'Start');
  await page.press('button', 'Models');
  await page.press('button', /^Add a provider/);
  await page.press('button', /^OpenAI-compatible/);
  await page.type('textbox', 'Address', `http://127.0.0.1:${models.address().port}/v1`);
  await page.type('textbox', 'API key', KEY);
  await page.press('button', 'Find models');
  await page.press('checkbox', 'tiny-1');
  await page.press('button', 'Roles');
  await page.press('radio', /^Choose for each job/);
  await page.press('button', /^Quick jobs model/);
  await page.press('menuitem', 'tiny-1');
  await page.press('button', 'Preferences');
  await page.press('button', 'Set a limit');
  await page.type('spinbutton', 'Per run ($)', '7');
  await page.press('button', 'Review');
  await page.press('switch', 'Test models after applying');
  await page.press('button', 'Apply');
  await page.press('button', 'Finish');

  const { models: [added] } = await get('/api/models');
  const saved = await get('/api/settings');
  const chosen = ({ pipelineCostLimitUsd, totalCostLimitUsd, uiLevel, runEngine, askEngine, networkProxy }) => ({ pipelineCostLimitUsd, totalCostLimitUsd, uiLevel, runEngine, askEngine, networkProxy });
  assert.deepEqual(chosen(saved), { ...chosen(before), pipelineCostLimitUsd: 7 });
  assert.equal(added.upstream.model, 'tiny-1');
  assert.equal(saved.modelRoles.claude.quick.model, added.id);

  await page.type('textbox', 'Message Chat', 'Good morning');
  await page.press('button', 'Send');
  await page.sees('[mock] Good morning');
  await page.open();
  await page.find('textbox', 'Message Chat');
  assert.deepEqual(await page.look('button', 'Start'), []);

  await page.go('models/jobs');
  await page.press('button', /^Quick jobs: tiny-1/);
  await page.press('menuitem', 'Anthropic Haiku 5.5');
  await page.press('button', 'Save');
  const { modelRoles } = await get('/api/settings');
  assert.deepEqual([modelRoles.claude.quick.model, modelRoles.claude.deep], ['claude-haiku-5-5', saved.modelRoles.claude.deep]);
  keysSeen.length = 0;
  await call('POST', '/api/providers/openai/test', {});
  assert.deepEqual([...new Set(keysSeen)], [`Bearer ${KEY}`]);
  for (const at of ['models/providers', 'models/model/' + added.id]) {
    await page.go(at);
    assert.ok(!(await page.run(() => document.documentElement.outerHTML + [...document.querySelectorAll('input')].map((i) => i.value))).includes(KEY), at);
  }
  assert.ok(page.apiReads.size > 10);
  for (const url of page.apiReads) assert.ok(!(await (await fetch(url)).text()).includes(KEY), url);
});

const times = (text, words) => text.split(words).length - 1;

test('a chat message gets its answer once, also over a cut connection and a reload, and can start a run', inChrome, async () => {
  const { page } = app;
  await skipSetupGuide();
  const project = await addProject('greetings');
  const field = ['textbox', /^Message/];
  await page.open('chat');
  await page.type(...field, 'Good evening');
  await page.key('Enter');
  await page.sees('[mock] Good evening');
  assert.equal(await page.valueOf(...field), '');

  let release; let answering;
  mock.holdFrame = () => { answering = true; return new Promise((go) => { release = go; }); };
  await page.type(...field, 'MOCK_SLOW the seven seas');
  await page.key('Enter');
  await waitFor(() => answering);
  cutConnections();
  mock.holdFrame = null;
  release();
  await page.sees('[mock] MOCK_SLOW the seven seas');
  const id = await page.run(() => location.hash.split('/')[1]);
  const { messages } = await waitFor(async () => { const chat = await get(`/api/ask/threads/${id}`); return chat.messages.at(-1).text && chat; });
  assert.deepEqual(messages.map((m) => [m.role, m.text]), [['user', 'Good evening'], ['assistant', '[mock] Good evening'], ['user', 'MOCK_SLOW the seven seas'], ['assistant', '[mock] MOCK_SLOW the seven seas']]);
  const onceEach = async () => { const text = await page.text(); assert.deepEqual([times(text, '[mock] Good evening'), times(text, 'the seven seas')], [1, 2]); };
  await onceEach();
  await page.open(`chat/${id}`);
  await page.sees('[mock] MOCK_SLOW the seven seas');
  await onceEach();

  await page.press('button', /^Chat scope/);
  await page.press('menuitemradio', /greetings/);
  await page.type(...field, 'Start a run that adds a greeting');
  await page.key('Enter');
  const runs = async () => (await get(`/api/runs?projectDir=${encodeURIComponent(project.path)}`)).live;
  await waitFor(async () => (await runs()).length, { timeout: 30_000 });
  const [run] = await runs();
  await page.open(`chat/${id}`);
  await page.sees(run.title);
  assert.deepEqual((await runs()).map((r) => r.runId), [run.runId]);
  await call('POST', '/api/stop', { runId: run.runId });
});
