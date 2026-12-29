import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { ok, fail, DETAIL, ROW, diffDetail, diffResults } from './helpers/history-detail-boot.mjs';
import { waitFor } from './helpers/wait.mjs';

const KEY = 'shop-0a1b2c3d';
const NODES = [{ id: 'n_task', kind: 'task', x: 60, y: 200, config: {} }, { id: 'n_end', kind: 'end', x: 960, y: 200, config: {} }];
const FLOW = { id: 'wf_g', name: 'Graph one', version: 2, domain: 'coding', nodes: NODES, wires: [] };
const WORDS = { one: 'words of the first', two: 'words of the second' };
const SPEC = { goal: { text: '', measure: '' }, actors: [], flow: [], edgeCases: [], rules: [], outOfScope: [], criteria: [], assumptions: [], openQuestions: [], edited: {} };
const seqOf = { one: 1, two: 2 };
const EMPTY = { lines: [], removed: [], max: 40, left: [], damaged: null };
const memoryOf = (project, ...texts) => ({ project, text: texts.join('\n'), size: { lines: texts.length, tokens: 4 }, projects: [], hindsight: { sizes: [10, 20, 50, 100], preselected: 50, waiting: 0 },
  lists: { project: { ...EMPTY, lines: texts.map((text) => ({ id: text, rev: 'r1', text, from: 'you', at: '2026-12-01', runs: [], proof: [] })) }, everywhere: EMPTY } });

const PAGES = [
  { name: 'a connector set', at: (x) => `connectors/sets/${x}`, path: (x) => `/api/mcp/sets/${x}`,
    body: (x) => ({ set: { id: x, name: WORDS[x], group: 'user', usedBy: [] }, members: [], skills: [] }) },
  { name: 'a script', at: (x) => `workflows/scripts/${x}`, path: (x) => `/api/scripts/${x}`,
    body: (x) => ({ meta: { key: x, displayName: WORDS[x], origin: 'user', runtime: 'node', metaVersion: 2, inputs: [], outputs: [] }, source: `// ${WORDS[x]}` }) },
  { name: 'the memory of a project', at: (x) => `projects/${x}/memory`, path: (x) => `/api/memory?project=${x}`, body: (x) => memoryOf(x, WORDS[x]) },
  { name: 'a feature', at: (x) => `requirements/feature/${seqOf[x]}`, path: (x) => `/api/requirements/${seqOf[x]}`,
    body: (x) => ({ turns: [], feature: { seq: seqOf[x], id: `FEAT-${seqOf[x]}`, scopeType: 'project', scopeKey: KEY, title: WORDS[x], status: 'your_turn', state: 'your_turn', rounds: 1, costUsd: 0, spec: SPEC,
      readiness: { ok: false, passed: 0, total: 0, checks: [], overridable: false }, starts: [], unaskedRejections: [], changedSinceStart: [], pending: null } }) },
  { name: 'a finished run', at: (x) => `history/${KEY}/${x}`, path: (x) => `/api/history/${KEY}/${x}`, body: (x) => ({ ...DETAIL, state: { ...DETAIL.state, id: x, title: WORDS[x], prompt: WORDS[x], branch: { ...DETAIL.state.branch, feature: WORDS[x], source: WORDS[x] } } }) },
  { name: 'a test example', at: (x) => `workflows/wf_g/tests/${seqOf[x]}`, path: (x) => `/api/workflows/wf_g/tests/examples/${seqOf[x]}`,
    body: (x) => ({ example: { id: seqOf[x], name: WORDS[x], request: WORDS[x], answers: [], otherwise: 'pick', basics: {}, checks: [], tries: 3, files: [], note: null, project: null } }) },
  { name: 'the map of a workspace', at: (x) => `workspaces/${x}/map`, path: (x) => `/api/workspaces/${x}/map`, no: true },
  { name: 'a team policy', at: (x) => `team-policy/project:${x}`, path: (x) => `/api/policy?scope=project%3A${x}`, no: true },
];
const LISTS = {
  '/api/projects': { projects: [['shop', KEY], ['one', 'one'], ['two', 'two']].map(([name, key]) => ({ name, key, path: `/repos/${name}`, exists: true })) },
  '/api/workspaces': { workspaces: ['one', 'two'].map((id) => ({ id, name: id, projects: [] })) },
  '/api/team-metrics/scopes': { workspaces: [], projects: [] },
  '/api/policy/scopes': { workspaces: [], projects: [], scopes: { workspaces: [], projects: ['one', 'two'].map((id) => ({ id: `project:${id}`, name: id })) } },
  '/api/mcp/sets': { sets: [] },
  '/api/scripts': { scripts: [] },
  '/api/scripts/runtimes': {},
  '/api/requirements': { features: [] },
  '/api/history': { pipelines: ['one', 'two'].map((id) => ({ ...ROW, id, projectKey: KEY, title: id, branch: '', sourceBranch: '' })), ghAvailable: false },
  '/api/workflows': { workflows: [FLOW] },
  '/api/workflows/wf_g': FLOW,
  '/api/workflows/wf_g/tests': { name: 'Graph one', examples: [], ctx: {}, pastRuns: [] },
};
const RUN = `history/${KEY}/r1`;
const added = (path) => ({ path, status: 'A', added: 1, removed: 0 });
const PATCH = ['one', 'two'].map((x) => `diff --git a/${x}.js b/${x}.js\n--- /dev/null\n+++ b/${x}.js\n@@ -0,0 +1,1 @@\n+${WORDS[x]}\n`).join('');
const WITH_RUN = { ...LISTS,
  '/api/history': { pipelines: [{ ...ROW, id: 'r1', projectKey: KEY }], ghAvailable: false },
  [`/api/${RUN}`]: { ...diffDetail(diffResults({ summary: {}, results: { newFiles: [added('one.js'), added('two.js')], changedFiles: [] } })), state: { ...DETAIL.state, id: 'r1' } } };
const app = useSharedApp({ before, beforeEach, after }, { level: 'expert', flags: { workflowTests: true, requirements: true } });

const shown = () => {
  const view = app.document.querySelector('main > .view:not(.hidden)');
  return [view.textContent, ...[...view.querySelectorAll('input, textarea')].map((i) => i.value)].join(' ');
};

test('a page opened after a slow one shows its own words, whenever and however the slow answer comes', async () => {
  await checkRows(PAGES.flatMap((page) => ['late', 'too early', 'refused'].map((how) => ({ name: `${page.name}: ${how}`, run: async () => {
    const out = {};
    const until = (x) => new Promise((resolve) => { (out[x] ||= []).push(resolve); });
    const release = (x) => { for (const go of out[x] || []) go(); delete out[x]; };
    await app.fresh({ fetchHandler: (url) => {
      const { pathname } = new URL(url, 'http://localhost');
      const x = ['one', 'two'].find((id) => [pathname, url].includes(page.path(id)));
      if (x) return until(x).then(() => (x === 'one' && how === 'refused' ? fail(500, { error: 'refused for the first' }) : page.no ? fail(500, { error: WORDS[x] }) : ok(page.body(x))));
      return LISTS[pathname] ? ok(LISTS[pathname]) : null;
    } });
    app.go(`#${page.at('one')}`);
    await waitFor(() => out.one);
    app.go(`#${page.at('two')}`);
    await waitFor(() => out.two);
    const order = how === 'too early' ? ['one', 'two'] : ['two', 'one'];
    for (const x of order) {
      release(x);
      await app.settle(12);
      app.recv({ type: 'pipelines-changed' });
      await app.settle(6);
      const said = `${shown()} ${app.document.querySelector('#toasts').textContent}`;
      assert.ok(!said.includes(WORDS.one) && !said.includes('refused for the first'), `after the answer for ${x} the page of the second shows the first`);
    }
    assert.ok(shown().includes(WORDS.two), 'the page shows what was opened');
    assert.equal(app.window.location.hash, `#${page.at('two')}`);
  } }))).concat([
    { name: 'a file of a diff, chosen while the diff still loads', run: async () => {
      const diff = Promise.withResolvers();
      await app.fresh({ fetchHandler: (url) => {
        const { pathname } = new URL(url, 'http://localhost');
        if (pathname === `/api/${RUN}/diff`) return diff.promise;
        return WITH_RUN[pathname] ? ok(WITH_RUN[pathname]) : null;
      } });
      app.go(`#${RUN}/details/diff`);
      await waitFor(() => app.document.querySelector('.hd-diff-file[data-path="two.js"]'));
      app.document.querySelector('.hd-diff-file[data-path="two.js"]').click();
      diff.resolve({ ok: true, status: 200, text: async () => PATCH });
      await app.settle(12);
      assert.deepEqual([...app.document.querySelectorAll('#hist-detail .hd-dl-code')].map((n) => n.textContent.replace(/^\+/, '')), [WORDS.two]);
    } },
    { name: 'a line of the memory, saved while an older list is still on its way', run: async () => {
      const [old, now] = [memoryOf(KEY, WORDS.one), memoryOf(KEY, WORDS.one, WORDS.two)];
      const late = Promise.withResolvers();
      let isSaved = false, isHeld = false, isWaiting = false;
      const memory = () => { isWaiting ||= isHeld; return isSaved ? ok(now) : isHeld ? late.promise : ok(old); };
      await app.fresh({ fetchHandler: (url) => {
        const { pathname } = new URL(url, 'http://localhost');
        if (pathname === '/api/memory') return memory();
        if (pathname === '/api/memory/lines') { isSaved = true; return ok({ list: now.lists.project, line: now.lists.project.lines[1], undo: [] }); }
        return LISTS[pathname] ? ok(LISTS[pathname]) : null;
      } });
      app.go(`#projects/${KEY}/memory`);
      await waitFor(() => shown().includes(WORDS.one));
      isHeld = true;
      app.recv({ type: 'memory-changed', scope: KEY });
      await waitFor(() => isWaiting);
      app.document.querySelector('[data-act="add"]').click();
      const field = app.document.querySelector('.memory-edit textarea');
      field.value = WORDS.two;
      field.dispatchEvent(new app.window.Event('input', { bubbles: true }));
      app.document.querySelector('.memory-edit [data-act="save"]').click();
      await waitFor(() => !app.document.querySelector('.memory-edit'));
      late.resolve(await ok(old));
      await app.settle(12);
      assert.ok(shown().includes(WORDS.two), 'the saved line stays');
    } },
    { name: 'Run again, left for another page before the earlier run is read', run: async () => {
      const setup = Promise.withResolvers();
      await app.fresh({ fetchHandler: (url) => {
        const { pathname } = new URL(url, 'http://localhost');
        if (pathname === '/api/pipelines/r1/rerun') return setup.promise;
        return WITH_RUN[pathname] ? ok(WITH_RUN[pathname]) : null;
      } });
      app.go(`#${RUN}`);
      await app.settle(12);
      app.document.querySelector('.hd-rerun').click();
      app.go('#schedules');
      await app.settle(6);
      setup.resolve(await ok({ prompt: WORDS.one, extras: [], broken: [], setup: null }));
      await app.settle(12);
      assert.equal(app.window.location.hash, '#schedules');
    } },
  ]));
});
