import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { createRule, issueEvent, createAutomationEngine } from '../src/core/automations.mjs';
import { downloadIssueImages } from '../src/core/automation-images.mjs';

useTempHome(after, 'automations-triage-');

const REPO = 'example-org/example-repo';
const T0 = Date.parse('2026-10-22T10:00:00Z');
const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const MAP = { 'needs-info': 'status: needs clarification', 'ready-for-dev': 'status: ready', 'size=s': 'size: S', 'size=m': 'size: M', 'size=l': 'size: L' };
const GROUPS = ['status: ', 'size: '];

beforeEach(() => {
  getDb().exec('DELETE FROM automation_rules; DELETE FROM automation_events; DELETE FROM automation_cursors; DELETE FROM automation_deliveries');
});

const issue = (n, over = {}) => ({
  number: n, html_url: `https://github.com/${REPO}/issues/${n}`, title: `Crash ${n}`, body: 'It breaks', state: 'open',
  user: { login: 'alice', type: 'User' }, author_association: 'COLLABORATOR', labels: [], created_at: iso(T0 + MIN),
  updated_at: iso(T0 + MIN), ...over,
});
const rule = (over = {}) => createRule({ projectKey: 'proj-1', projectDir: '/repo', repo: REPO, event: 'issue.opened', action: 'triage',
  workflowId: null, options: { labelMap: MAP, labelGroups: GROUPS }, now: T0, ...over });
const RESULT = 'Thanks for the report. Which version do you run?\n\n```worca-triage\nstatus: needs-info\nsize: M\n```\n';

function harness({ result = RESULT } = {}) {
  const clock = { t: T0 + 2 * MIN };
  const gh = { issues: new Map(), posted: [], added: [], removed: [], created: [], repoLabels: ['bug', 'status: ready', 'size: S'],
    commentFails: 0, addFails: 0, labelLookupFails: false, order: [] };
  const runs = new Map(); const calls = { start: [], notify: [], draft: [] };
  let seq = 0;
  const deps = {
    now: () => clock.t,
    host: {
      listIssues: async () => ({ ok: true, items: [] }),
      getIssue: async ({ number }) => (gh.issues.has(number) ? { ok: true, issue: gh.issues.get(number) } : { ok: false }),
      listComments: async () => ({ ok: true, items: [] }),
      comment: async (a) => { if (gh.commentFails > 0) { gh.commentFails--; return { ok: false, error: 'offline' }; } gh.posted.push(a); return { ok: true }; },
      addLabels: async (a) => { gh.order.push('add'); if (gh.addFails > 0) { gh.addFails--; return { ok: false, error: 'offline' }; } gh.added.push(...a.labels); return { ok: true }; },
      removeLabel: async (a) => { gh.order.push('remove'); gh.removed.push(a.label); return { ok: true }; },
      labelExists: async ({ name }) => (gh.labelLookupFails ? { ok: false, error: 'offline' }
        : { ok: true, exists: gh.repoLabels.some((l) => l.toLowerCase() === name.toLowerCase()) }),
      createLabel: async (a) => { gh.created.push(a.name); return { ok: true }; },
    },
    ownLogins: async () => ['worca-bot'],
    ensureTemplate: async (action) => `wf_tpl_${action}`,
    startRun: async (body, opts) => {
      const runId = `run-${++seq}`;
      calls.start.push({ body, opts });
      runs.set(runId, { pipelineId: `pipe-${seq}`, status: 'running' });
      return { status: 200, body: { runId } };
    },
    pipelineOfRun: (runId) => runs.get(runId)?.pipelineId || null,
    pipelineStatus: (id) => [...runs.values()].find((r) => r.pipelineId === id)?.status || null,
    pipelineCost: () => 0,
    resultText: async () => result,
    planText: async () => 'a plan',
    openDraftPr: async (id) => { calls.draft.push(id); return { ok: true, url: 'x' }; },
    notify: (n) => calls.notify.push(n),
  };
  const engine = createAutomationEngine(deps);
  const finish = (n) => { for (const r of runs.values()) if (r.pipelineId === `pipe-${n}`) r.status = 'done'; };
  return { engine, gh, calls, clock, finish, deps };
}

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const resp = (status, bytes = null, headers = {}) => ({ status, ok: status >= 200 && status < 300,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null }, body: null, arrayBuffer: async () => (bytes || new Uint8Array(0)).buffer });

test('pictures: a redirect to a private address is never followed', async () => {
  const start = 'https://private-user-images.githubusercontent.com/8/hop.png?jwt=x';
  const inside = 'http://169.254.169.254/latest/meta-data';
  const asked = [];
  const likeFetch = async (url, init) => {
    asked.push(url);
    if (url !== start) return resp(200, PNG);
    return init.redirect === 'manual' ? resp(302, null, { location: inside }) : likeFetch(inside, init);
  };
  const out = await downloadIssueImages([{ from: 'the issue', html: `<img src="${start}">` }], { fetch: likeFetch });
  assert.deepEqual(asked, [start]);
  assert.deepEqual([out.images.length, out.skipped.length], [0, 1]);
});

test('security: pictures only from a trusted issue author, trusted commenters and Worca; an outsider\'s are never fetched', async () => {
  const { pictureSources, createGithubIssuePictures } = await import('../src/core/automation-github.mjs');
  const pic = (n) => `<p><img src="https://private-user-images.githubusercontent.com/${n}/p.png?jwt=x"></p>`;
  const issueJson = { number: 7, body_html: pic(1) };
  const comments = [
    { user: { login: 'mallory' }, author_association: 'NONE', body_html: pic(2) },
    { user: { login: 'carol' }, author_association: 'MEMBER', body_html: pic(3) },
    { user: { login: 'worca-bot' }, author_association: 'NONE', body_html: pic(4) },
    { user: { login: 'dave' }, author_association: 'NONE', body_html: '<p>no picture</p>' },
  ];
  const picked = pictureSources({ issue: issueJson, comments, ownLogins: ['worca-bot'], issueTrusted: false });
  assert.deepEqual(picked.sources.map((s) => s.from), ['a comment by @carol']);
  assert.deepEqual(picked.skipped.map((s) => s.from), ['the issue', 'a comment by @mallory']);
  const asked = [];
  const ghApi = async ({ path }) => (path.includes('/comments') ? { ok: true, json: comments } : { ok: true, json: issueJson });
  const get = createGithubIssuePictures({ ghApi, allowHost: () => true,
    fetch: async (url) => { asked.push(url); return resp(200, PNG); } });
  const out = await get({ repo: REPO, number: 7, filter: {}, ownLogins: ['worca-bot'], issueTrusted: true });
  try {
    assert.deepEqual(out.files.map((f) => f.from), ['the issue', 'a comment by @carol'], 'never from Worca\'s own comments');
    assert.ok(!asked.some((u) => u.includes('/2/')), 'the untrusted commenter\'s picture is not fetched');
  } finally { await out.cleanup(); }
  const h = harness();
  let seen = null;
  h.deps.issuePictures = async (a) => { seen = a; return { files: [], skipped: [] }; };
  const engine = createAutomationEngine(h.deps);
  rule({ filter: { allowLogins: ['dave'] } });
  h.gh.issues.set(8, issue(8));
  await engine.handleEvent(issueEvent(REPO, issue(8)));
  assert.deepEqual([seen.issueTrusted, seen.filter.allowLogins, seen.ownLogins], [true, ['dave'], ['worca-bot']]);
});

