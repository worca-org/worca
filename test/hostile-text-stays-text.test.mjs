import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { waitFor } from './helpers/wait.mjs';

const askMarkdown = async () => ({ marked: (await import('marked')).marked, createDOMPurify: (await import('dompurify')).default });
const hostile = (what) => `${what} <img src=x onerror=alert(1) data-made><script data-made>alert(2)</script>[a](javascript:alert(3))`;
const hostileFile = (what) => `${what} <img src=x onerror=alert(1) data-made>.md`;
const KEY = 'shop-0a1b2c3d';
const DIR = '/repos/shop';
const ID = 'fcec04e8';
const NOW = '2026-12-01T10:00:00Z';

const AGENT = { key: 'evil:helper', origin: 'plugin:evil', displayName: hostile('agent'), description: hostile('description'), icon: '<image href=x onerror=alert(5) data-made>', color: 'red', domain: 'coding', metaVersion: 2,
  inputs: [{ id: 'task', type: 'md', required: true }], outputs: [{ id: 'out', type: 'md', when: 'always' }] };
const FLOW = { id: 'wf_evil', name: hostile('workflow'), version: 2, domain: 'coding', nodes: [{ id: 'n_task', kind: 'task', x: 60, y: 200, config: {} }, { id: 'n_evil', kind: 'agent', key: AGENT.key, x: 400, y: 200, config: {} }, { id: 'n_end', kind: 'end', x: 800, y: 200, config: {} }],
  wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_evil', port: 'task' } }] };
const STEPPER = { version: 1, steps: [{ kind: 'preflight', nodes: [{ id: 'preflight', label: 'Preflight' }] }, { kind: 'agents', nodes: [{ id: 'n_evil', key: AGENT.key, uiPhase: 'implement', label: hostile('stage') }] }, { kind: 'done', nodes: [{ id: 'done', label: 'Done' }] }], feedbacks: [] };
const QUESTIONS = [{ id: 'q1', question: hostile('question'), options: [hostile('option'), 'Other'], allowFreeText: true }];
const PR = { url: 'https://forge.test/pull/7', number: 7, state: 'OPEN', title: hostile('pull') };
const RUN = { title: hostile('title'), projectDir: DIR, projectKey: KEY, projectName: hostile('project'), kind: 'run', startedAt: NOW, startedBy: hostile('person'), labels: [hostile('label')] };
const STATE = { ...RUN, prompt: hostile('prompt'), stepper: STEPPER, steps: [{ key: 'n_evil#1', nodeId: 'n_evil', cycle: 1, status: 'start' }], branch: { source: hostile('source'), feature: hostile('branch'), worktreeDir: `/tmp/${hostile('folder')}` },
  subAgents: [{ id: 'a1', label: hostile('helper'), nodeId: 'n_evil', cycle: 1, status: 'running', subagentType: hostile('type') }] };
const FILE = { path: hostileFile('file'), status: 'M', added: 1, removed: 1 };
const ARTIFACT = { kind: 'plan', relPath: hostileFile('artifact'), nodeId: 'n_evil', cycle: 1 };
const DETAIL = { state: { ...STATE, id: ID, status: 'error' }, clarify: { questions: QUESTIONS, answers: [{ id: 'q1', choice: hostile('answer') }] }, stepQuestions: [], overview: null, reviews: [], artifacts: [ARTIFACT],
  results: { summary: { filesNew: 0, filesChanged: 1, filesDeleted: 0, linesAdded: 1, linesRemoved: 1, blockingIssues: 1, nitpicks: 1 }, newFiles: [], changedFiles: [FILE], keyThingsToCheck: [{ title: hostile('check'), detail: hostile('detail'), location: hostile('place'), severity: 'major' }], nitpicks: [] } };
const ROW = { ...RUN, id: ID, status: 'error', branch: hostile('branch'), sourceBranch: hostile('source'), pr: PR, mtime: Date.parse(NOW), survived: true, added: 1, removed: 1 };
const GROUP = { id: 'g_1', kind: 'user', title: hostile('group'), projectKey: KEY, members: [{ position: 1, title: hostile('title'), pipelineId: ID, status: 'error', pr: PR, ticket: null, adhoc: false }], cost: { usd: 0, byPipeline: {} } };
const SCHEDULE = { id: 'sch_1', title: hostile('schedule'), status: 'active', projectDir: DIR, projectKey: KEY, projectName: hostile('project'), createdBy: hostile('person'), nextAt: '2026-12-30T10:00:00Z', recurrence: { freq: 'daily', time: '10:00' }, tz: 'UTC', payload: { title: hostile('schedule'), prompt: hostile('prompt') } };
const PATCH = `diff --git a/x b/x\n--- a/${hostileFile('file')}\n+++ b/${hostileFile('file')}\n@@ -1 +1 @@\n-old\n+${hostile('line')}\n`;
const ANSWERS = {
  '/api/whoami': { shared: true, name: 'Someone', source: 'proxy' },
  '/api/projects': { projects: [{ name: hostile('project'), key: KEY, path: DIR, exists: true }] },
  '/api/history': { pipelines: [ROW], ghAvailable: true },
  [`/api/history/${KEY}/${ID}`]: DETAIL,
  [`/api/history/${KEY}/${ID}/diff`]: { patch: PATCH, diff: PATCH },
  [`/api/runs/${ID}/artifacts`]: { artifacts: [ARTIFACT] },
  [`/api/runs/${ID}/artifact`]: { text: hostile('document') },
  '/api/run-groups': { groups: [GROUP] },
  '/api/schedules': { schedules: [SCHEDULE], tickets: [], counts: {} },
  '/api/workflows': { workflows: [FLOW] },
  '/api/workflows/wf_evil': FLOW,
  '/api/agents': { agents: [AGENT] },
};
const app = useSharedApp({ before, beforeEach, after }, { level: 'expert', hooks: { askMarkdown }, fetchHandler: async (url) => {
  const path = new URL(url, 'http://localhost').pathname;
  const body = ANSWERS[path] ?? { config: { steps: {}, customModels: [] }, models: [], efforts: [] };
  return { ok: true, status: 200, headers: new Headers(), json: async () => structuredClone(body), text: async () => PATCH };
} });
const all = (sel) => [...app.document.querySelectorAll(sel)];
const view = 'main > .view:not(.hidden)';
const LINKS = new Set(['href', 'xlink:href', 'src', 'action', 'formaction', 'srcdoc']);
function nothingCameAlive(where = 'body') {
  const alive = all(`${where} *`).flatMap((n) => n.getAttributeNames()
    .filter((a) => a === 'data-made' || a.startsWith('on') || (LINKS.has(a) && /^\s*javascript:/i.test(n.getAttribute(a)))).map((a) => `${n.tagName} ${a}=${n.getAttribute(a)}`));
  assert.deepEqual(alive, [], 'an element, a handler or a link is made out of a text');
}
const RUN_TABS = ['stage', 'helper', 'type', 'log'];
const SAVED_TABS = ['line', 'question', 'answer', 'helper', 'type'];
const PAGES = [
  { hash: 'runs', texts: ['title'] },
  { hash: 'running/live-1', texts: ['title', 'person', 'source', 'branch', 'question', 'option'], tabs: RUN_TABS },
  { hash: 'running/live-2', texts: ['title', 'error'] },
  { hash: `history/${KEY}/${ID}`, texts: ['title', 'person', 'branch', 'check', 'detail', 'place'], tabs: SAVED_TABS, files: ['file', 'artifact'] },
  { hash: 'group/g_1', texts: ['group', 'title', 'label'] },
  { hash: 'schedules', texts: ['schedule'] },
  { hash: 'workflows/wf_evil', texts: ['workflow', 'agent'] },
];

test('a text of an agent, a repository or a plugin stays text on every page around a run', async () => {
  const live = (runId, more) => ({ ...STATE, runId, status: 'running', pendingQuestion: null, ...more });
  const paused = live('live-2', { pipelineId: 'p2', status: 'paused', pauseReason: 'error', pauseDetail: hostile('error') });
  app.recv({ type: 'hello', runs: [live('live-1'), paused] });
  app.recv({ type: 'state', ...live('live-1') });
  app.recv({ type: 'state', ...paused });
  app.recv({ type: 'question', runId: 'live-1', id: 'q', kind: 'clarify', questions: QUESTIONS });
  app.recv({ type: 'log', runId: 'live-1', source: hostile('log'), level: 'error', text: hostile('log'), ts: 0, stepIndex: 0, cycle: 1 });
  await checkRows(PAGES.map(({ hash, texts, tabs = [], files = [] }) => ({ name: hash, run: async () => {
    app.go(`#${hash}`);
    const page = () => all(hash === 'runs' ? `${view}, #side-runs` : view).map((n) => n.textContent).join();
    const unread = () => [...texts, ...tabs].filter((t) => !page().includes(hostile(t))).concat(files.filter((f) => !page().includes(hostileFile(f))));
    await waitFor(() => texts.every((t) => page().includes(hostile(t))), { timeout: 3000 }).catch(() => {});
    for (const tab of tabs.length ? all(`${view} [role=tab]`) : []) { tab.click(); await app.settle(8); }
    nothingCameAlive();
    assert.deepEqual(unread(), [], 'the text is readable as it was written');
  } })));
  app.go(`#history/${KEY}/${ID}/details/artifacts`); await app.settle(10);
  all('#hist-detail button').find((b) => b.textContent.includes(hostileFile('artifact'))).click();
  await waitFor(() => all('[role=dialog]').some((d) => d.textContent.includes('document ')));
  nothingCameAlive();
});
