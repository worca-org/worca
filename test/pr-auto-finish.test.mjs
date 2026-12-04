// test/pr-auto-finish.test.mjs — the PR-when-done step (src/core/pr-auto-finish.mjs) against fakes: when a settled run
// opens a PR, when it does not and why, the account preflight, and the Shaper `each` / `one` modes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrAutoFinisher, accountCheck } from '../src/core/pr-auto-finish.mjs';
import { PR_SEQUENCE_WAITING } from '../src/shared/pr-auto.mjs';
import { sequencePrBody } from '../src/core/run-sequence-pr.mjs';

const OK = { ok: true, url: 'https://github.com/o/r/pull/1', fellBack: false };

/** A fake world: run rows (pr_auto), features, and every server dependency recorded. */
function world({ runs = {}, features = {}, flag = true } = {}) {
  const w = { logs: [], notices: [], notifs: [], opened: [], members: [], ships: [], billed: [], changed: [], runs, features, flag,
    prs: {}, commits: true, accountResult: { ok: true } };
  const link = new Map();
  for (const [fid, f] of Object.entries(features)) for (const p of f.pids || []) link.set(p, { featureId: fid, idx: (f.pids.indexOf(p)) + 1 });
  w.deps = {
    readRunPrAuto: (id) => (runs[id] ? runs[id].pa : null),
    setRunPrOutcome: (id, o) => {
      const pa = runs[id]?.pa;
      if (!pa || pa.outcome?.final) return false;
      pa.outcome = o; return true;
    },
    featurePrSetting: (id) => features[id]?.setting || null,
    setFeaturePrOutcome: (id, o) => {
      const s = features[id]?.setting;
      if (!s || (s.outcome && s.outcome.status !== 'held')) return false;
      s.outcome = o; return true;
    },
    logToRun: (id, level, text) => { w.logs.push({ id, level, text }); },
    featureOfPipeline: (id) => link.get(id) || null,
    smallRunsOfFeature: (id) => features[id]?.marked === true,
    featureView: (id) => features[id]?.view(),
    featureThread: (id) => (features[id]?.thread === false ? null : { threadId: `t-${id}` }),
    featureRootSource: (id) => features[id]?.root || null,
    featureBase: (id) => features[id]?.base || 'main',
    roundOrigin: (id) => runs[id]?.origin || id,
    readPrState: (id) => w.prs[id] || null,
    readState: (id) => w.states?.[id] || null,
    readMemberPrStates: () => ({}),
    sequenceOfPipeline: () => null,
    branchExists: async () => true,
    commitsAhead: async () => (w.commits ? 2 : 0),
    flagEnabled: () => w.flag,
    addNotification: (n) => { w.notifs.push(n); return n; },
    withBillTo: (who, fn) => { w.billed.push(who); return fn(); },
    accountCheck: async (a) => { w.accountArgs = a; return w.accountResult; },
    now: () => '2026-01-01T00:00:00.000Z',
    pushRemoteUrls: async (dirs) => { w.pushDirs = dirs; return ['https://github.com/o/r.git']; },
    live: () => null,
    changed: (k) => w.changed.push(k),
    postNotice: (thread, text) => w.notices.push({ thread, text }),
    openRunPrs: async (id, o) => { w.opened.push({ id, ...o, who: w.billed.at(-1) }); return w.openRunResult ? w.openRunResult(o) : { ...OK, newDraft: !!o.draft }; },
    openMemberPr: async (id, o) => { w.members.push({ id, ...o, who: w.billed.at(-1) }); return w.memberResult ? w.memberResult(id, o) : { ok: true, newDraft: !!o.draft, pr: { url: `https://github.com/o/r/pull/${id}` } }; },
    shipFeatureNow: async (id, mode, o) => { w.ships.push({ id, mode, ...o, who: w.billed.at(-1) }); return w.shipResult ? w.shipResult(o) : { status: 200, body: { ok: true, prUrl: 'https://github.com/o/r/pull/99', newDraft: !!o.draft } }; },
  };
  w.fin = createPrAutoFinisher(w.deps);
  return w;
}
const PA = (over = {}) => ({ open: 'draft', slices: 'each', scope: 'project', source: { open: 'project', slices: 'default' }, ...over });
const st = (over = {}) => ({ id: 'r1', status: 'done', startedBy: 'ann@acme.test', projectDir: '/p', target: 'project',
  branch: { feature: 'feat/x', source: 'main' }, ...over });
const logTexts = (w) => w.logs.map((l) => l.text);
const outcomeOf = (w, id = 'r1') => w.runs[id].pa.outcome;

test('error / stopped: nothing opened, the reason logged, outcome skipped and non-final', async () => {
  for (const status of ['error', 'stopped']) {
    const w = world({ runs: { r1: { pa: PA() } } });
    await w.fin.afterSettled(st({ status }));
    assert.equal(w.opened.length, 0);
    assert.deepEqual([outcomeOf(w).status, outcomeOf(w).final], ['skipped', false]);
    assert.deepEqual(logTexts(w), [`Pull request not opened: the run ended with status ${status}`]);
  }
});

test('error then resumed to done: the second settle opens the PR', async () => {
  const w = world({ runs: { r1: { pa: PA() } } });
  await w.fin.afterSettled(st({ status: 'error' }));
  const o = await w.fin.afterSettled(st());
  assert.equal(w.opened.length, 1);
  assert.deepEqual([o.status, o.final, outcomeOf(w).status], ['opened', true, 'opened']);
});

test('paused: no-op, no outcome', async () => {
  const w = world({ runs: { r1: { pa: PA() } } });
  assert.equal(await w.fin.afterSettled(st({ status: 'paused' })), null);
  assert.equal(outcomeOf(w), undefined);
  assert.deepEqual(w.logs, []);
});

test('done with commitFailed: kept uncommitted work, nothing opened', async () => {
  const w = world({ runs: { r1: { pa: PA() } } });
  await w.fin.afterSettled(st({ branch: { feature: 'f', source: 'main', commitFailed: { step: 'commit' } } }));
  assert.equal(w.opened.length, 0);
  assert.deepEqual(logTexts(w), ['Pull request not opened: the run kept uncommitted work (commit failed at git commit)']);
  assert.equal(outcomeOf(w).final, true);
});

test('done with no commits ahead: nothing opened', async () => {
  const w = world({ runs: { r1: { pa: PA() } } });
  w.commits = false;
  await w.fin.afterSettled(st());
  assert.equal(w.opened.length, 0);
  assert.deepEqual(logTexts(w), ['Pull request not opened: the run committed no work on feat/x']);
});

test('a branch dropped as unchanged (07-3 C14) opens nothing, though a newer run reuses its name with commits', async () => {
  const w = world({ runs: { r1: { pa: PA() } } });   // branchExists and commitsAhead both answer yes: the reused name
  await w.fin.afterSettled(st({ branch: { feature: 'feat/x', source: 'main', branchKept: false, branchDeleted: { reason: 'unchanged', at: 'x' } } }));
  assert.equal(w.opened.length, 0);
  assert.deepEqual(logTexts(w), ['Pull request not opened: the run committed no work on a branch']);
});

test('a branch record whose commitFailed.code is not_written records \'the run committed no work\', and a commit_failed one keeps \'the run kept uncommitted work\'', async () => {
  const notWritten = world({ runs: { r1: { pa: PA() } } });
  notWritten.commits = false;   // the branch never moved: the kept checkout holds it with no commit
  await notWritten.fin.afterSettled(st({ branch: { feature: 'feat/x', source: 'main',
    commitFailed: { code: 'not_written', step: 'not-written', message: 'This run\'s steps do not change the project. 1 changed file was left uncommitted: src/x.js' } } }));
  assert.equal(notWritten.opened.length, 0);
  assert.deepEqual(logTexts(notWritten), ['Pull request not opened: the run committed no work on feat/x']);
  assert.equal(outcomeOf(notWritten).final, true);
  const failed = world({ runs: { r1: { pa: PA() } } });
  await failed.fin.afterSettled(st({ branch: { feature: 'feat/x', source: 'main', commitFailed: { code: 'commit_failed', step: 'commit' } } }));
  assert.equal(failed.opened.length, 0);
  assert.deepEqual(logTexts(failed), ['Pull request not opened: the run kept uncommitted work (commit failed at git commit)']);
});

test('already has a PR: nothing opened (a closed one does not count)', async () => {
  const w = world({ runs: { r1: { pa: PA() } } });
  w.prs.r1 = { url: 'https://github.com/o/r/pull/5', state: 'OPEN' };
  await w.fin.afterSettled(st());
  assert.equal(w.opened.length, 0);
  assert.deepEqual(logTexts(w), ['Pull request not opened: the run already has one (https://github.com/o/r/pull/5)']);
  const closed = world({ runs: { r1: { pa: PA() } } });
  closed.prs.r1 = { url: 'https://github.com/o/r/pull/5', state: 'CLOSED' };
  await closed.fin.afterSettled(st());
  assert.equal(closed.opened.length, 1);
});

test('open none: nothing opened, no log line', async () => {
  const w = world({ runs: { r1: { pa: PA({ open: 'none' }) } } });
  await w.fin.afterSettled(st());
  assert.equal(w.opened.length, 0);
  assert.deepEqual(w.logs, []);
  assert.equal(outcomeOf(w).status, 'skipped');
});

test('automation / pr-watch exemptions: nothing opened; a round re-checks its feature', async () => {
  for (const exempt of ['automation', 'pr-watch', 'resolve', 'no-work', 'same-as-source']) {
    const w = world({ runs: { r1: { pa: PA({ open: 'none', exempt }) } } });
    await w.fin.afterSettled(st());
    assert.equal(w.opened.length + w.members.length + w.ships.length, 0, exempt);
    assert.equal(outcomeOf(w).status, 'skipped', exempt);
  }
  const view = (ready) => () => ({ id: 'f1', title: 'T', ship: { ready, mode: null }, slices: [{ index: 1 }] });
  const w = world({
    runs: { r1: { pa: PA({ open: 'none', exempt: 'round' }), origin: 's1' }, s1: { pa: PA() } },
    features: { f1: { pids: ['s1'], setting: { open: 'draft', slices: 'one', source: {}, outcome: null, createdBy: 'ann@acme.test', projectDir: '/p' }, view: view(true) } },
  });
  await w.fin.afterSettled(st());
  assert.equal(w.ships.length, 1, 'the round settle ships the feature a live round was holding');
  assert.equal(outcomeOf(w).status, 'skipped');
});

test('pre-v86 run (pr_auto null): nothing at all', async () => {
  const w = world({ runs: {} });
  assert.equal(await w.fin.afterSettled(st()), null);
  assert.deepEqual([w.opened, w.logs, w.notifs], [[], [], []]);
});

test('final outcome already set: a second settle does nothing', async () => {
  const w = world({ runs: { r1: { pa: PA() } } });
  await w.fin.afterSettled(st());
  await w.fin.afterSettled(st());
  assert.equal(w.opened.length, 1);
});

test('done and committed: openRunPrs called once with draft true and actor = startedBy inside withBillTo(startedBy)', async () => {
  const w = world({ runs: { r1: { pa: PA() } } });
  const o = await w.fin.afterSettled(st());
  assert.equal(w.opened.length, 1);
  assert.deepEqual([w.opened[0].draft, w.opened[0].actor, w.opened[0].who], [true, 'ann@acme.test', 'ann@acme.test']);
  assert.deepEqual([o.status, o.draft, o.urls], ['opened', true, ['https://github.com/o/r/pull/1']]);
  assert.deepEqual(logTexts(w), ['Opened a draft pull request: https://github.com/o/r/pull/1']);
  assert.ok(w.changed.includes('pipelines-changed'));
});

test('ready: draft false', async () => {
  const w = world({ runs: { r1: { pa: PA({ open: 'ready' }) } } });
  await w.fin.afterSettled(st());
  assert.equal(w.opened[0].draft, false);
  assert.deepEqual(logTexts(w), ['Opened a pull request ready for review: https://github.com/o/r/pull/1']);
});

test('a PR a person opened during the gate is skipped, not recorded as an auto-opened draft', async () => {
  const w = world({ runs: { r1: { pa: PA() } } });
  w.openRunResult = () => ({ ...OK, existed: true, newDraft: false });
  const o = await w.fin.afterSettled(st());
  assert.deepEqual([o.status, o.final], ['skipped', true]);
  assert.match(o.reason, /^the run already has one \(https:\/\/github\.com\/o\/r\/pull\/1\)/);
  assert.deepEqual(logTexts(w), [`Pull request not opened: ${o.reason}`]);
});

test('draft refused: opened ready and a run-log line says so', async () => {
  const w = world({ runs: { r1: { pa: PA() } } });
  w.openRunResult = (o) => { o.onDraftFallback({ memberKey: null, error: 'drafts are off' }); return { ...OK, fellBack: true }; };
  const o = await w.fin.afterSettled(st());
  assert.deepEqual([o.draft, o.fellBack], [false, true]);
  assert.deepEqual(logTexts(w), [
    'Draft pull requests are not available for this repository (drafts are off): opened it ready for review instead.',
    'Opened a pull request ready for review: https://github.com/o/r/pull/1']);
});

const wsState = (over = {}) => st({ target: 'workspace', projectDir: '/a', branch: null, projects: [
  { projectKey: 'a', projectName: 'a', projectDir: '/a' }, { projectKey: 'b', projectName: 'b', projectDir: '/b' }],
  branches: { a: { feature: 'f-a', source: 'main' }, b: { feature: 'f-b', source: 'main' } }, ...over });

test('workspace: member PRs reported; any member with commitFailed opens nothing', async () => {
  const w = world({ runs: { r1: { pa: PA({ scope: 'workspace', slices: null }) } } });
  w.openRunResult = () => ({ ok: true, url: 'u1', prs: [{ name: 'a', url: 'u1' }, { name: 'b', url: null, error: 'push denied' }], fellBack: false, newDraft: true });
  const o = await w.fin.afterSettled(wsState());
  assert.deepEqual(o.urls, ['u1']);
  assert.deepEqual(w.pushDirs, ['/a', '/b']);
  assert.deepEqual(logTexts(w), ['Opened a draft pull request: u1', 'Pull request not opened for b: push denied']);
  const kept = world({ runs: { r1: { pa: PA({ scope: 'workspace', slices: null }) } } });
  await kept.fin.afterSettled(wsState({ branches: { a: { feature: 'f-a', source: 'main' }, b: { feature: 'f-b', source: 'main', commitFailed: { step: 'add' } } } }));
  assert.equal(kept.opened.length, 0);
  assert.match(logTexts(kept)[0], /kept uncommitted work \(commit failed at git add\)/);
  const none = world({ runs: { r1: { pa: PA({ scope: 'workspace', slices: null }) } } });
  none.openRunResult = () => ({ ok: false, error: 'the run changed no repository' });
  assert.equal((await none.fin.afterSettled(wsState())).status, 'skipped');
});

test('as-person mode, starter with no GitHub: failed with the reason recorded, notification, the run\'s status untouched, no opener call', async () => {
  const w = world({ runs: { r1: { pa: PA() } } });
  const env = { WORCA_BROKER_URL: 'http://127.0.0.1:1', WORCA_GH_AS_PERSON: 'prefer' };
  w.deps.accountCheck = (a) => accountCheck({ ...a, env, personGithubToken: async () => { throw new Error('not connected'); } });
  const fin = createPrAutoFinisher(w.deps);
  const s = st();
  const o = await fin.afterSettled(s);
  assert.equal(w.opened.length, 0);
  assert.equal(o.status, 'failed');
  assert.match(o.reason, /ann@acme.test has no usable GitHub account for pushes \(not connected\)/);
  assert.equal(w.notifs.length, 1);
  assert.deepEqual([w.notifs[0].kind, w.notifs[0].pipelineId], ['pr_auto', 'r1']);
  assert.equal(s.status, 'done');
  assert.match(logTexts(w)[0], /^Pull request not opened: ann@acme.test has no usable/);
});

test('accountCheck: the starter is normalised like the push (lower-cased) before the token is asked for', async () => {
  const asked = [];
  const env = { WORCA_BROKER_URL: 'http://x', WORCA_GH_AS_PERSON: 'required' };
  await accountCheck({ startedBy: ' Ann@Acme.test ', repoUrls: ['git@github.com:o/r.git'], env, personGithubToken: async (who) => { asked.push(who); return {}; } });
  assert.deepEqual(asked, ['ann@acme.test']);
});

test('accountCheck: off → ok; a non-GitHub remote needs no preflight; a non-person starter is refused', async () => {
  let asked = 0;
  const token = async () => { asked++; return { token: 't' }; };
  const env = { WORCA_BROKER_URL: 'http://x', WORCA_GH_AS_PERSON: 'required' };
  assert.deepEqual(await accountCheck({ startedBy: 'local', repoUrls: ['https://github.com/o/r.git'], env: {}, personGithubToken: token }), { ok: true });
  assert.deepEqual(await accountCheck({ startedBy: 'ann@acme.test', repoUrls: ['https://gitlab.com/o/r.git'], env, personGithubToken: token }), { ok: true });
  assert.equal(asked, 0);
  const local = await accountCheck({ startedBy: 'local', repoUrls: ['git@github.com:o/r.git'], env, personGithubToken: token });
  assert.equal(local.ok, false);
  assert.match(local.reason, /go out as the person who started the run, and local is not a signed-in person/);
  assert.deepEqual(await accountCheck({ startedBy: 'ann@acme.test', repoUrls: ['git@github.com:o/r.git'], env, personGithubToken: token }), { ok: true });
  assert.equal(asked, 1);
});

test('an opener that throws → failed, never rejects', async () => {
  const w = world({ runs: { r1: { pa: PA() } } });
  w.deps.openRunPrs = async () => { throw new Error('boom'); };
  const fin = createPrAutoFinisher(w.deps);
  const o = await fin.afterSettled(st());
  assert.deepEqual([o.status, o.final], ['failed', true]);
  assert.match(o.reason, /boom/);
});

// ── Shaper slices ─────────────────────────────────────────────────────────────────────────────────────────────
const SETTING = (over = {}) => ({ open: 'draft', slices: 'one', source: { open: 'team', slices: 'team' }, outcome: null, createdBy: 'ann@acme.test', projectDir: '/p', ...over });
const feature = ({ pids = ['s1', 's2'], setting = SETTING(), ready = () => true, kinds = [], acceptance = null, mode = null, title = 'Charts', ...rest } = {}) => ({
  pids, setting, root: null, ...rest,
  view: () => ({ id: 'f1', title, ship: { ready: ready(), mode, ...(acceptance ? { acceptance: acceptance() } : {}) },
    slices: pids.map((p, i) => ({ index: i + 1, pipelineId: p, kind: kinds[i] || null })) }),
});
const sliceWorld = (f, extra = {}) => world({ runs: { s1: { pa: PA() }, s2: { pa: PA() }, ...extra }, features: { f1: f } });
const slice = (id, over = {}) => st({ id, ...over });

test('each: every done slice calls openMemberPr with draft and the starter', async () => {
  const w = sliceWorld(feature({ setting: SETTING({ slices: 'each' }) }));
  await w.fin.afterSettled(slice('s1'));
  await w.fin.afterSettled(slice('s2'));
  assert.deepEqual(w.members.map((m) => [m.id, m.draft, m.actor, m.who]), [['s1', true, 'ann@acme.test', 'ann@acme.test'], ['s2', true, 'ann@acme.test', 'ann@acme.test']]);
  assert.equal(w.opened.length, 0);
  assert.deepEqual(w.runs.s1.pa.outcome.urls, ['https://github.com/o/r/pull/s1']);
});

test('each: a PR a person opened during the gate (found on the forge, r.pr.existed) is skipped, not recorded as opened', async () => {
  const w = sliceWorld(feature({ setting: SETTING({ slices: 'each' }) }));
  w.memberResult = () => ({ ok: true, pr: { url: 'https://github.com/o/r/pull/7', existed: true }, newDraft: false });
  await w.fin.afterSettled(slice('s1'));
  const o = w.runs.s1.pa.outcome;
  assert.deepEqual([o.status, o.final], ['skipped', true]);
  assert.match(o.reason, /^the run already has one \(https:\/\/github\.com\/o\/r\/pull\/7\)/);
  assert.deepEqual(logTexts(w), [`Pull request not opened: ${o.reason}`]);
});

test('workspace: member PRs that already existed are neither logged nor recorded as opened', async () => {
  const w = world({ runs: { r1: { pa: PA({ scope: 'workspace', slices: null }) } } });
  w.openRunResult = () => ({ ok: true, url: 'u-new', prs: [{ name: 'a', url: 'u-old', existed: true }, { name: 'b', url: 'u-new', draft: true }], fellBack: false, existed: false, newDraft: true });
  const o = await w.fin.afterSettled(wsState());
  assert.deepEqual([o.status, o.urls], ['opened', ['u-new']]);
  assert.deepEqual(logTexts(w), ['Opened a draft pull request: u-new']);
});

test('one: a slice opens nothing (waiting) and maybeShipOne ships when ship.ready', async () => {
  let ready = false;
  const w = sliceWorld(feature({ ready: () => ready }));
  await w.fin.afterSettled(slice('s1'));
  assert.deepEqual([w.members.length, w.ships.length, w.runs.s1.pa.outcome.status, w.runs.s1.pa.outcome.final], [0, 0, 'waiting', true]);
  assert.match(logTexts(w)[0], /^This slice opens no PR of its own/);
  ready = true;
  await w.fin.afterSettled(slice('s2'));
  assert.equal(w.ships.length, 1);
  assert.deepEqual([w.ships[0].id, w.ships[0].mode, w.ships[0].draft, w.ships[0].watch, w.ships[0].actor, w.ships[0].who, w.ships[0].base],
    ['f1', 'one', true, true, 'ann@acme.test', 'ann@acme.test', null]);
  assert.deepEqual(w.features.f1.setting.outcome.urls, ['https://github.com/o/r/pull/99']);
  assert.equal(w.features.f1.setting.outcome.status, 'opened');
  assert.ok(logTexts(w).includes('Opened a draft pull request: https://github.com/o/r/pull/99'));
});

test('one: a slice that errored then resumed to done triggers the ship', async () => {
  const w = sliceWorld(feature());
  await w.fin.afterSettled(slice('s2', { status: 'error' }));
  assert.deepEqual([w.ships.length, w.runs.s2.pa.outcome.status, w.runs.s2.pa.outcome.final], [0, 'waiting', false]);
  await w.fin.afterSettled(slice('s2'));
  assert.equal(w.ships.length, 1);
});

test('one: not ready while an extra slice is planned; ships when the extra slice is done (never on idx === total)', async () => {
  let ready = false;
  const w = sliceWorld(feature({ pids: ['s1', 's2', 's3'], ready: () => ready }), { s3: { pa: PA() } });
  await w.fin.afterSettled(slice('s2'));
  assert.equal(w.ships.length, 0, 'slice 2 of 2 settled, but the extra run 3 is planned');
  ready = true;
  await w.fin.afterSettled(slice('s3'));
  assert.equal(w.ships.length, 1);
});

test('one: a follow-up blocks it: no ship call, one feature notice, a notification, even when the follow-up settles last', async () => {
  const w = sliceWorld(feature({ pids: ['s1', 's2'], kinds: [null, 'follow-up'] }));
  await w.fin.afterSettled(slice('s1'));
  await w.fin.afterSettled(slice('s2'));
  assert.equal(w.ships.length, 0);
  assert.equal(w.notices.length, 1);
  assert.equal(w.notices[0].text, 'One pull request for "Charts" was not opened: run 2 is a follow-up that starts from main, so the last run\'s branch does not hold every run\'s work. Ship the feature from the Ship card.');
  assert.equal(w.notifs.length, 1);
  assert.equal(w.features.f1.setting.outcome.status, 'blocked');
  await w.fin.afterSettled(slice('s2'));
  assert.equal(w.notices.length, 1, 'a later trigger does not notify again');
});

test('one: a re-planned feature: the old feature never ships, the new one ships with base = featureRootSource', async () => {
  const w = world({ runs: { s1: { pa: PA() }, n1: { pa: PA() } }, features: {
    f1: feature({ pids: ['s1'], ready: () => false }),
    f2: { ...feature({ pids: ['n1'] }), root: 'main', base: 'feat/old-last' },
  } });
  w.deps.featureView = (id) => w.features[id].view();
  await w.fin.afterSettled(slice('s1'));
  assert.equal(w.ships.length, 0, 'the replanned feature is not ship.ready');
  w.features.f2.view = () => ({ id: 'f2', title: 'Charts', ship: { ready: true, mode: null }, slices: [{ index: 1, pipelineId: 'n1' }] });
  await w.fin.afterSettled(slice('n1'));
  assert.deepEqual([w.ships.length, w.ships[0].id, w.ships[0].base], [1, 'f2', 'main']);
});

test('one: requirements unmarked → held, one notice; onAcceptanceChanged ships when marked; a second held does not notify again', async () => {
  let left = 2;
  const acceptance = () => ({ ready: left === 0, items: [{ id: 'a', pass: left < 2 }, { id: 'b', pass: left < 1 }].filter((i) => !i.pass).concat(left === 0 ? [{ id: 'z', pass: true }] : []) });
  const w = sliceWorld(feature({ acceptance }));
  await w.fin.afterSettled(slice('s2'));
  assert.equal(w.ships.length, 0);
  assert.equal(w.features.f1.setting.outcome.status, 'held');
  assert.equal(w.notices.length, 1);
  assert.match(w.notices[0].text, /waits for every agreed requirement to be marked \(2 left\)\. It opens when the last one is marked/);
  left = 1;
  await w.fin.onAcceptanceChanged('f1');
  assert.equal(w.ships.length, 0);
  assert.equal(w.notices.length, 1, 'still held: no second notice');
  assert.equal(w.features.f1.setting.outcome.left, 1);
  left = 0;
  await w.fin.onAcceptanceChanged('f1');
  assert.equal(w.ships.length, 1);
  assert.equal(w.features.f1.setting.outcome.status, 'opened');
  await w.fin.onAcceptanceChanged('f1');
  assert.equal(w.ships.length, 1, 'an opened feature is not shipped again');
});

test('one: 409 already shipping is a no-op; a 409 ACCEPTANCE_INCOMPLETE is held; any other 409 is blocked', async () => {
  const w = sliceWorld(feature());
  w.shipResult = () => ({ status: 409, body: { code: 'SHIPPING', error: 'this feature is already shipping' } });
  await w.fin.afterSettled(slice('s2'));
  assert.deepEqual([w.features.f1.setting.outcome, w.notices.length, w.notifs.length], [null, 0, 0]);
  w.shipResult = () => ({ status: 409, body: { error: 'x', code: 'ACCEPTANCE_INCOMPLETE', missing: ['a'] } });
  await w.fin.maybeShipOne('f1');
  assert.equal(w.features.f1.setting.outcome.status, 'held');
  w.shipResult = () => ({ status: 409, body: { code: 'HAS_SLICE_PR', error: 'a run in this feature already has a PR: create one PR per run' } });
  await w.fin.maybeShipOne('f1');
  const o = w.features.f1.setting.outcome;
  assert.deepEqual([o.status, o.reason], ['blocked', 'a run in this feature already has a PR: create one PR per run']);
  assert.equal(w.notifs.length, 1);
});

test('one: a not-ready 409 (a round or extra run began during the account check, or the flag turned off) records nothing and the next settle ships', async () => {
  for (const code of ['ROUND_LIVE', 'NOT_READY', 'STACKED_ONLY']) {
    const w = sliceWorld(feature());
    w.shipResult = () => ({ status: 409, body: { code, error: 'still going' } });
    await w.fin.afterSettled(slice('s2'));
    assert.deepEqual([w.features.f1.setting.outcome, w.notices.length, w.notifs.length], [null, 0, 0], code);
    w.shipResult = null;
    await w.fin.maybeShipOne('f1');
    assert.equal(w.features.f1.setting.outcome.status, 'opened', code);
  }
});

test('one: the feature is re-read after the account check: not ready then, or shipped meanwhile, ships nothing', async () => {
  let calls = 0;
  const w = sliceWorld(feature({ ready: () => ++calls === 1 }));
  await w.fin.afterSettled(slice('s2'));
  assert.deepEqual([w.ships.length, w.features.f1.setting.outcome], [0, null]);
  const shipped = sliceWorld(feature());
  let n = 0;
  const base = shipped.features.f1.view;
  shipped.features.f1.view = () => { const v = base(); return ++n >= 2 ? { ...v, ship: { ...v.ship, mode: 'one' } } : v; };
  await shipped.fin.afterSettled(slice('s2'));
  assert.equal(shipped.ships.length, 0);
  assert.deepEqual([shipped.features.f1.setting.outcome.status, shipped.notices.length, shipped.notifs.length], ['skipped', 0, 0]);
});

test('one: an ALREADY_SHIPPED 409 is a quiet skipped', async () => {
  const w = sliceWorld(feature());
  w.shipResult = () => ({ status: 409, body: { code: 'ALREADY_SHIPPED', error: 'this feature was already shipped as one PR' } });
  await w.fin.afterSettled(slice('s2'));
  assert.deepEqual([w.features.f1.setting.outcome.status, w.notices.length, w.notifs.length], ['skipped', 0, 0]);
});

test('one: a slice that kept uncommitted work is skipped, and the feature is blocked with a notice naming the run (never a partial PR)', async () => {
  const w = sliceWorld(feature());
  w.states = { s1: { branch: { feature: 'f', source: 'main', commitFailed: { step: 'commit' } } }, s2: {} };
  await w.fin.afterSettled(slice('s1', { branch: { feature: 'f', source: 'main', commitFailed: { step: 'commit' } } }));
  assert.deepEqual([w.runs.s1.pa.outcome.status, w.runs.s1.pa.outcome.final], ['skipped', true]);
  assert.match(w.runs.s1.pa.outcome.reason, /kept uncommitted work \(commit failed at git commit\)/);
  await w.fin.afterSettled(slice('s2'));
  assert.equal(w.ships.length, 0);
  const o = w.features.f1.setting.outcome;
  assert.equal(o.status, 'blocked');
  assert.match(o.reason, /run 1 kept uncommitted work/);
  assert.equal(w.notices.length, 1);
});

test('one: a manual ship settles a held feature; the finisher\'s own ship is left to write its outcome', async () => {
  const w = sliceWorld(feature({ setting: SETTING({ outcome: { status: 'held', final: false } }) }));
  w.fin.onShipped('f1');
  assert.equal(w.features.f1.setting.outcome.status, 'skipped');
  const done = sliceWorld(feature({ setting: SETTING({ outcome: { status: 'opened', final: true } }) }));
  done.fin.onShipped('f1');
  assert.equal(done.features.f1.setting.outcome.status, 'opened');
  const none = sliceWorld(feature());
  none.fin.onShipped('f1');
  assert.equal(none.features.f1.setting.outcome.status, 'skipped', 'a feature whose auto attempt recorded nothing is settled too');
  const off = sliceWorld(feature({ setting: SETTING({ open: 'none' }) }));
  off.fin.onShipped('f1');
  assert.equal(off.features.f1.setting.outcome, null);
});

test('one: an exempt round that ends in error still releases the ship (its own outcome stays open); a Watch PR round does too', async () => {
  const w = world({ runs: { s1: { pa: PA() }, s2: { pa: PA() }, rd: { pa: PA({ open: 'none', exempt: 'round' }), origin: 's2' }, pw: { pa: PA({ open: 'none', exempt: 'pr-watch' }), origin: 's2' } },
    features: { f1: feature() } });
  await w.fin.afterSettled(st({ id: 'rd', status: 'error' }));
  assert.deepEqual([w.ships.length, w.runs.rd.pa.outcome.final], [1, false]);
  const other = world({ runs: { s1: { pa: PA() }, s2: { pa: PA() }, pw: { pa: PA({ open: 'none', exempt: 'pr-watch' }), origin: 's2' } },
    features: { f1: feature() } });
  await other.fin.afterSettled(st({ id: 'pw' }));
  assert.equal(other.ships.length, 1);
});

test('one: a resumed errored slice that settles after the ship notifies once', async () => {
  const w = sliceWorld(feature({ mode: 'one' }));
  await w.fin.afterSettled(slice('s2', { status: 'error' }));
  assert.equal(w.notices.length, 0, 'not final: no notice');
  await w.fin.afterSettled(slice('s2'));
  assert.equal(w.notices.length, 1);
});

test('one: failed is not retried by a later trigger', async () => {
  const w = sliceWorld(feature());
  w.shipResult = () => ({ status: 500, body: { error: 'could not create the PR: boom' } });
  await w.fin.afterSettled(slice('s2'));
  assert.equal(w.features.f1.setting.outcome.status, 'failed');
  assert.equal(w.notifs.length, 1);
  await w.fin.maybeShipOne('f1');
  await w.fin.afterSettled(slice('s1'));
  assert.equal(w.ships.length, 1);
});

test('one: a live round holds it until the round run settles', async () => {
  let ready = false;
  const w = world({ runs: { s1: { pa: PA() }, s2: { pa: PA() }, rd: { pa: PA({ open: 'none', exempt: 'round' }), origin: 's2' } },
    features: { f1: feature({ ready: () => ready }) } });
  await w.fin.afterSettled(slice('s2'));
  assert.equal(w.ships.length, 0);
  ready = true;
  await w.fin.afterSettled(st({ id: 'rd' }));
  assert.equal(w.ships.length, 1);
});

test('one: a slice settled after the feature shipped is skipped with a feature notice', async () => {
  const w = sliceWorld(feature({ mode: 'one' }));
  await w.fin.afterSettled(slice('s2'));
  assert.equal(w.ships.length, 0);
  assert.equal(w.runs.s2.pa.outcome.status, 'skipped');
  assert.match(w.runs.s2.pa.outcome.reason, /^the feature already shipped as one PR; this run's work is not in it/);
  assert.equal(w.notices.length, 1);
});

test('a feature whose open is none, or that is unknown, opens nothing and logs nothing', async () => {
  const w = sliceWorld(feature({ setting: SETTING({ open: 'none' }) }));
  await w.fin.afterSettled(slice('s1'));
  assert.deepEqual([w.members.length, w.ships.length, w.logs.length, w.runs.s1.pa.outcome.status], [0, 0, 0, 'skipped']);
});

test('a thread-less feature falls back to a notification', async () => {
  const w = sliceWorld(feature({ pids: ['s1', 's2'], kinds: [null, 'follow-up'], thread: false }));
  await w.fin.afterSettled(slice('s2'));
  assert.deepEqual([w.notices.length, w.notifs.length], [0, 1], 'one notification, not two');
});

test('a resumed run whose in-memory state has no starter takes it from the row', async () => {
  const w = world({ runs: { r1: { pa: PA() } } });
  w.states = { r1: { startedBy: 'bob@acme.test' } };
  await w.fin.afterSettled(st({ startedBy: null }));
  assert.deepEqual([w.opened[0].actor, w.opened[0].who], ['bob@acme.test', 'bob@acme.test']);
  const none = world({ runs: { r1: { pa: PA() } } });
  await none.fin.afterSettled(st({ startedBy: null }));
  assert.equal(none.opened[0].actor, 'worca', 'no starter anywhere: worca opens it');
});

test('small runs C5: a verify-exempt settle records "skipped" and calls the one-PR ship for its feature once', async () => {
  let ready = false;
  const w = world({ runs: { s1: { pa: PA() }, s2: { pa: PA() }, vr: { pa: PA({ open: 'none', exempt: 'verify' }) } },
    features: { f1: feature({ ready: () => ready }) } });
  w.deps.verifyCheckOfPipeline = (id) => (id === 'vr' ? { featureId: 'f1', round: 1 } : null);
  w.fin = createPrAutoFinisher(w.deps);
  await w.fin.afterSettled(slice('s2'));
  assert.equal(w.ships.length, 0, 'the Verifier is still checking');
  ready = true;
  await w.fin.afterSettled(st({ id: 'vr' }));
  assert.equal(w.ships.length, 1);
  assert.equal(w.runs.vr.pa.outcome.status, 'skipped');
  assert.equal(w.runs.vr.pa.outcome.reason, 'The Verifier checks the feature; it opens no PR of its own');
  await w.fin.afterSettled(st({ id: 'vr' }));
  assert.equal(w.ships.length, 1, 'once');
});

// ── A feature planned in small runs ships as one pull request (R-arch-1) ──────────────────────────────────────────
const FIVE = ['s1', 's2', 's3', 's4', 's5'];
const PER_RUN = 'small runs ship a PR per run';   // the flag-off reason, word for word as before
/** A marked 5-run feature set to `slices`, with the finisher's small-runs flag `on`. `done.ready`/`done.mode` drive its view. */
function markedWorld({ on = true, slices: mode = 'one', setting = {} } = {}) {
  const done = { ready: false, mode: null };
  const f = feature({ pids: FIVE, marked: true, setting: SETTING({ slices: mode, ...setting }) });
  f.view = () => ({ id: 'f1', title: 'Charts', ship: { ready: done.ready, mode: done.mode },
    slices: FIVE.map((p, i) => ({ index: i + 1, pipelineId: p, kind: null })) });
  const w = world({ runs: Object.fromEntries(FIVE.map((p) => [p, { pa: PA() }])), features: { f1: f } });
  w.deps.smallRunsOn = () => on;
  w.fin = createPrAutoFinisher(w.deps);
  return { w, done };
}
const outcomes = (w) => FIVE.map((id) => w.runs[id].pa.outcome);

test('a marked feature with slices one, flag on: no per-run PR, one ship, one feature outcome', async () => {
  const { w, done } = markedWorld();
  for (const id of FIVE.slice(0, 4)) await w.fin.afterSettled(slice(id));
  assert.deepEqual(outcomes(w).slice(0, 4).map((o) => o.status), ['waiting', 'waiting', 'waiting', 'waiting']);
  assert.equal(w.ships.length, 0, 'not every run is done');
  done.ready = true;
  await w.fin.afterSettled(slice('s5'));
  assert.deepEqual(outcomes(w).map((o) => o.status), FIVE.map(() => 'waiting'), 'no run records a PR of its own');
  assert.equal(w.members.length, 0, 'openMemberPr is never called');
  assert.equal(w.opened.length, 0);
  assert.deepEqual(w.ships.map((s) => [s.id, s.mode]), [['f1', 'one']]);
  const o = w.features.f1.setting.outcome;
  assert.deepEqual([o.status, o.final, o.urls], ['opened', true, ['https://github.com/o/r/pull/99']]);
  // Shipped as One: neither a second look at the feature nor a run settling again opens anything.
  done.mode = 'one'; done.ready = false;
  await w.fin.maybeShipOne('f1');
  delete w.runs.s1.pa.outcome;
  await w.fin.afterSettled(slice('s1'));
  assert.equal(w.ships.length, 1);
  assert.equal(w.members.length, 0);
  assert.match(w.runs.s1.pa.outcome.reason, /^the feature already shipped as one PR/);
});

test('a marked feature with slices one, flag off, records skipped with the reason as before and calls shipFeatureNow 0 times', async () => {
  const { w, done } = markedWorld({ on: false });
  done.ready = true;
  for (const id of FIVE) await w.fin.afterSettled(slice(id));
  assert.deepEqual(outcomes(w).map((o) => [o.status, o.reason]), FIVE.map(() => ['skipped', PER_RUN]));
  assert.deepEqual(w.logs, [], 'quiet: no log line, never the one-PR waiting text');
  await w.fin.maybeShipOne('f1');
  assert.equal(w.ships.length, 0);
  assert.equal(w.members.length, 0);
  assert.deepEqual([w.features.f1.setting.outcome.status, w.features.f1.setting.outcome.reason], ['skipped', PER_RUN]);
  assert.deepEqual([w.notices, w.notifs, w.logs], [[], [], []]);
});

test('a marked feature with slices each still opens a PR per run', async () => {
  const { w } = markedWorld({ slices: 'each' });
  for (const id of FIVE) await w.fin.afterSettled(slice(id));
  assert.deepEqual(w.members.map((m) => m.id), FIVE);
  assert.equal(w.ships.length, 0);
});

test('a feature outcome recorded skipped under the old rule stays settled and is not rewritten', async () => {
  const stored = { status: 'skipped', final: true, reason: 'small runs ship a PR per run', at: '2026-03-01T00:00:00.000Z' };
  const { w, done } = markedWorld({ setting: { outcome: { ...stored } } });
  done.ready = true;
  await w.fin.maybeShipOne('f1');
  assert.equal(w.ships.length, 0);
  assert.deepEqual(w.features.f1.setting.outcome, stored);
});

// ── Slice 9 (R-po-4): an unacknowledged Verifier note holds the feature's one PR; only a person clears it ─────
const notesRefusal = (n) => ({ error: `Acknowledge the Verifier's note${n === 1 ? '' : 's'} to ship`, code: 'FINDINGS_UNACKNOWLEDGED',
  missing: [], notes: Array.from({ length: n }, (_, i) => `note-${i + 1}`) });
const NOTES_HELD = (n) => `The feature's pull request waits for you to acknowledge the Verifier's note${n === 1 ? '' : 's'}. It opens once you do, or ship it from the Ship card.`;

test('one: a FINDINGS_UNACKNOWLEDGED refusal is held with reason findings, ships nothing, notices once, and ships once acknowledged', async () => {
  for (const n of [1, 2]) {
    let open = n;
    const w = sliceWorld(feature());
    w.deps.acceptanceRefusal = () => (open ? notesRefusal(open) : null);
    w.fin = createPrAutoFinisher(w.deps);
    await w.fin.afterSettled(slice('s2'));
    assert.equal(w.ships.length, 0, 'shipFeatureNow is never called');
    const o = w.features.f1.setting.outcome;
    assert.deepEqual([o.status, o.final, o.reason, o.left], ['held', false, 'findings', n]);
    assert.deepEqual(w.notices.map((x) => x.text), [NOTES_HELD(n)]);
    assert.ok(logTexts(w).includes(NOTES_HELD(n)), logTexts(w).join('\n'));
    await w.fin.maybeShipOne('f1');
    assert.deepEqual([w.ships.length, w.notices.length], [0, 1], 'still held: no second notice');
    open = 0;
    await w.fin.onAcceptanceChanged('f1');
    assert.deepEqual([w.ships.length, w.features.f1.setting.outcome.status], [1, 'opened']);
  }
});

test('one: a 409 FINDINGS_UNACKNOWLEDGED ship answer is held with reason findings, not blocked', async () => {
  const w = sliceWorld(feature());
  w.shipResult = () => ({ status: 409, body: notesRefusal(2) });
  await w.fin.afterSettled(slice('s2'));
  const o = w.features.f1.setting.outcome;
  assert.deepEqual([o.status, o.final, o.reason, o.left], ['held', false, 'findings', 2]);
  assert.deepEqual(w.notices.map((x) => x.text), [NOTES_HELD(2)]);
  assert.equal(w.notifs.length, 0, 'no problem notification');
});

// ── Slice 15 (R-arch-4): with the small-runs flag on, the notes hold names each waiting note by its position ──────
const ANSWER_HELD = (which) => `The feature's pull request waits for your answer to the Verifier's ${which} (Accept as it is, Fix before shipping or Follow up later). It opens once you answer, or ship it from the Ship card.`;
const NOTE_IDS = ['note-1', 'note-2', 'note-3'];
/** An unmarked-feature world whose view lists three notes, with the finisher's small-runs flag `on`. */
function answerWorld({ on = true } = {}) {
  const f = feature();
  const view = f.view;
  f.view = () => { const v = view(); return { ...v, ship: { ...v.ship, smallRuns: { findings: { items: NOTE_IDS.map((id) => ({ id, text: id, ack: null })) } } } }; };
  const w = sliceWorld(f);
  w.deps.smallRunsOn = () => on;
  return w;
}
const refusalOf = (notes) => ({ ...notesRefusal(notes.length), notes });

test('s15 one: flag on, the notes hold names the waiting notes by position, on the gate and on a 409 ship answer', async () => {
  for (const [notes, which] of [[['note-2'], 'note 2'], [['note-1', 'note-3'], 'notes 1 and 3'], [NOTE_IDS, 'notes 1, 2 and 3']]) {
    for (const path of ['gate', 'ship']) {
      const w = answerWorld();
      if (path === 'gate') w.deps.acceptanceRefusal = () => refusalOf(notes);
      else w.shipResult = () => ({ status: 409, body: refusalOf(notes) });
      w.fin = createPrAutoFinisher(w.deps);
      await w.fin.afterSettled(slice('s2'));
      const o = w.features.f1.setting.outcome;
      assert.deepEqual([o.status, o.final, o.reason, o.left], ['held', false, 'findings', notes.length], `${path} ${which}`);
      assert.deepEqual(w.notices.map((x) => x.text), [ANSWER_HELD(which)], `${path} ${which}`);
      assert.ok(logTexts(w).includes(ANSWER_HELD(which)), logTexts(w).join('\n'));
    }
  }
});

test('s15 one: a note id the view does not list is dropped from the text; with none listed it reads as before', async () => {
  const run = async (notes) => {
    const w = answerWorld();
    w.deps.acceptanceRefusal = () => refusalOf(notes);
    w.fin = createPrAutoFinisher(w.deps);
    await w.fin.afterSettled(slice('s2'));
    return w.notices.map((x) => x.text);
  };
  assert.deepEqual(await run(['note-9', 'note-3']), [ANSWER_HELD('note 3')], 'no position 0 or -1 reaches the text');
  assert.deepEqual(await run(['note-9']), [NOTES_HELD(1)]);
});

test('s15 one: flag off, the notes hold reads byte for byte as before', async () => {
  const w = answerWorld({ on: false });
  w.deps.acceptanceRefusal = () => refusalOf(['note-2']);
  w.fin = createPrAutoFinisher(w.deps);
  await w.fin.afterSettled(slice('s2'));
  assert.deepEqual(w.notices.map((x) => x.text), [NOTES_HELD(1)]);
});

// ── Slice 16 (R-arch-5): a Fix now note with no run holds the one PR; the text names the run still to add ───────
const FIX_HELD = (what) => `The feature's pull request waits for you to add ${what}. Add it from the Ship card; the Verifier checks again once it is built.`;
/** As answerWorld, with the view's items carrying their answers: note-1 and note-3 on `answers`. */
function fixWorld(answers, { on = true } = {}) {
  const f = feature();
  const view = f.view;
  const items = NOTE_IDS.map((id) => ({ id, text: id, ack: null, answer: null, ...(answers[id] || {}) }));
  f.view = () => { const v = view(); return { ...v, ship: { ...v.ship, smallRuns: { findings: { items } } } }; };
  const w = sliceWorld(f);
  w.deps.smallRunsOn = () => on;
  return w;
}
const holdOf = async (w, notes, path) => {
  if (path === 'gate') w.deps.acceptanceRefusal = () => refusalOf(notes);
  else w.shipResult = () => ({ status: 409, body: refusalOf(notes) });
  w.fin = createPrAutoFinisher(w.deps);
  await w.fin.afterSettled(slice('s2'));
  return { outcome: w.features.f1.setting.outcome, texts: w.notices.map((x) => x.text) };
};

test('R-qa-9: one Fix now note with no run: the hold names "the fix run of the Verifier\'s note 1", on the gate and on a 409', async () => {
  for (const path of ['gate', 'ship']) {
    const w = fixWorld({ 'note-1': { answer: 'fix' } });
    const { outcome, texts } = await holdOf(w, ['note-1'], path);
    assert.deepEqual([outcome.status, outcome.final, outcome.reason, outcome.left], ['held', false, 'findings', 1], path);
    assert.deepEqual(texts, [FIX_HELD("the fix run of the Verifier's note 1")], path);
    assert.ok(logTexts(w).includes(texts[0]), logTexts(w).join('\n'));
    assert.equal(w.ships.length, path === 'gate' ? 0 : 1, path);
  }
});

test('s16: two Fix now notes with no run are named together', async () => {
  const w = fixWorld({ 'note-1': { answer: 'fix' }, 'note-3': { answer: 'fix' } });
  const { texts } = await holdOf(w, ['note-1', 'note-3'], 'gate');
  assert.equal(texts.length, 1);
  assert.match(texts[0], /^The feature's pull request waits for you to add the fix runs of the Verifier's notes 1 and 3\. /);
  assert.doesNotMatch(texts[0], /your answer/, 'the person already answered them');
});

test('s16: an unanswered note and a Fix now note: both sentences, the answer first, joined by one space', async () => {
  const w = fixWorld({ 'note-1': { answer: 'fix' } });
  const { outcome, texts } = await holdOf(w, ['note-1', 'note-2'], 'gate');
  assert.equal(outcome.left, 2);
  assert.deepEqual(texts, [`${ANSWER_HELD('note 2')} ${FIX_HELD("the fix run of the Verifier's note 1")}`]);
});

test('s16: flag off, a stored Fix now note reads byte for byte as before', async () => {
  const w = fixWorld({ 'note-1': { answer: 'fix' } }, { on: false });
  const { texts } = await holdOf(w, ['note-1'], 'gate');
  assert.deepEqual(texts, [NOTES_HELD(1)]);
});

// ── Shaper slice 12 (Step 6): the held notice of a marked feature with the flag on says "criterion" ──────────────────
test('slice 12: one, a marked feature with the flag on: the held notice waits for every agreed criterion; unmarked keeps "requirement"', async () => {
  const noticeOf = async (marked) => {
    const acceptance = () => ({ ready: false, items: [{ id: 'a', pass: false }, { id: 'b', pass: false }] });
    const w = sliceWorld(feature({ acceptance, marked }));
    w.deps.smallRunsOn = () => true;
    w.fin = createPrAutoFinisher(w.deps);
    await w.fin.afterSettled(slice('s2'));
    assert.equal(w.features.f1.setting.outcome.status, 'held');
    assert.equal(w.notices.length, 1);
    return w.notices[0].text;
  };
  const tail = 'to be marked (2 left). It opens when the last one is marked, or ship it from the Ship card.';
  assert.equal(await noticeOf(true), `The feature's pull request waits for every agreed criterion ${tail}`);
  assert.equal(await noticeOf(false), `The feature's pull request waits for every agreed requirement ${tail}`);
});

// ── Run sequences (plan 04 C11, README S18, 04-4): the sequence owns the pull request ──────────────────────────────────

const SEQ = 'seq_0123456789ab';
const FOUR = ['Roles and permissions', 'Invites', 'Billing data', 'Billing page'];
const MEMBER_PIDS = FOUR.map((_, i) => `m${i + 1}`);
const NO_RUN = new Set(['waiting', 'canceled']);
/** The sequence's view as readRunSequence answers it, from the world's sequence. */
function seqView(w) {
  const s = w.seq;
  const members = FOUR.map((title, i) => ({ position: i + 1, title, state: s.states[i], run: NO_RUN.has(s.states[i]) ? null : MEMBER_PIDS[i], dependsOn: [], attempts: 0 }));
  const state = s.canceledAt ? 'canceled' : members.every((m) => m.state === 'done' || m.state === 'skipped') ? 'done' : 'working';
  return { id: SEQ, title: 'Team accounts', state, done: members.filter((m) => m.state === 'done').length, total: 4, members,
    pr: { open: s.open, mode: s.mode, url: s.url }, sourceBranch: 'main', projectKey: 'k', askThreadId: null, askCardId: null, stop: null,
    canceledAt: s.canceledAt, endedAt: null, createdAt: '2026-01-01T00:00:00.000Z' };
}
/** A world with one four-member sequence whose members are runs m1..m4, each with its own pr_auto. */
function seqWorld({ mode = 'one', open = 'draft', canceledAt = null, states = ['done', 'done', 'done', 'done'], pa = () => PA() } = {}) {
  const w = world({ runs: Object.fromEntries(MEMBER_PIDS.map((p) => [p, { pa: pa(p) }])) });
  w.seq = { mode, open, canceledAt, url: null, states: [...states] };
  w.seqOpened = []; w.noted = 0;
  w.states = Object.fromEntries(MEMBER_PIDS.map((p) => [p, st({ id: p, branch: { feature: `feat/${p}`, source: 'main' } })]));
  Object.assign(w.deps, {
    sequenceOfPipeline: (id) => (MEMBER_PIDS.includes(id) ? { id: SEQ, title: 'Team accounts', position: MEMBER_PIDS.indexOf(id) + 1, total: 4 } : null),
    readRunSequence: (id) => (id === SEQ ? seqView(w) : null),
    sequenceOwner: (id) => (id === SEQ ? { createdBy: 'ana@acme.test', projectDir: '/p' } : null),
    setSequencePrUrl: (id, url) => { w.seq.url = url; return true; },
    noteSequenceStates: async () => { w.noted++; },
    openSequencePr: async (view, o) => {
      w.seqOpened.push({ view, ...o, who: w.billed.at(-1) });
      return w.seqResult ? w.seqResult(view, o) : { ok: true, url: 'https://github.com/o/r/pull/77', newDraft: !!o.draft };
    },
  });
  w.fin = createPrAutoFinisher(w.deps);
  return w;
}
const member = (k, over = {}) => st({ id: `m${k}`, branch: { feature: `feat/m${k}`, source: 'main' }, ...over });
const seqOutcomes = (w) => MEMBER_PIDS.map((p) => (w.runs[p].pa.outcome ? [w.runs[p].pa.outcome.status, w.runs[p].pa.outcome.final] : null));

test('sequence, one: each member records waiting; the ended event opens one PR from the last finished member into the source branch', async () => {
  const w = seqWorld();
  for (const k of [1, 2, 3, 4]) await w.fin.afterSettled(member(k));
  assert.deepEqual(seqOutcomes(w), [['waiting', false], ['waiting', false], ['waiting', false], ['waiting', false]]);
  assert.equal(w.runs.m2.pa.outcome.reason, PR_SEQUENCE_WAITING);
  assert.equal(PR_SEQUENCE_WAITING, 'This run opens no PR of its own: the run sequence opens one pull request when every run is done.');
  assert.deepEqual(logTexts(w), MEMBER_PIDS.map(() => PR_SEQUENCE_WAITING));
  assert.deepEqual([w.opened.length, w.members.length, w.seqOpened.length], [0, 0, 0]);
  assert.equal(w.noted, 4, 'every member settle reads the sequences\' states (the last member has no dependents to nudge a tick)');
  // The ended event, twice at once: one pull request (the busy guard), then none (the URL is stored).
  await Promise.all([w.fin.onSequenceEnded(SEQ), w.fin.onSequenceEnded(SEQ)]);
  await w.fin.onSequenceEnded(SEQ);
  assert.equal(w.seqOpened.length, 1);
  const call = w.seqOpened[0];
  assert.deepEqual([call.view.id, call.view.sourceBranch, call.actor, call.draft, call.who], [SEQ, 'main', 'ana@acme.test', true, 'ana@acme.test']);
  assert.equal(typeof call.onDraftFallback, 'function');
  assert.deepEqual([w.accountArgs.startedBy, w.pushDirs], ['ana@acme.test', ['/p']]);
  assert.equal(w.seq.url, 'https://github.com/o/r/pull/77');
  assert.deepEqual(seqOutcomes(w), [['opened', true], ['opened', true], ['opened', true], ['opened', true]]);
  assert.deepEqual(w.runs.m1.pa.outcome.urls, ['https://github.com/o/r/pull/77']);
  assert.equal(logTexts(w).at(-1), 'Opened a draft pull request: https://github.com/o/r/pull/77');
  assert.equal(w.logs.at(-1).id, 'm4', 'the opened line is on the last finished member');
  assert.ok(w.changed.includes('pipelines-changed'));
});

test('sequence, one: a member that did not end well records skipped, not final, and still reads the states', async () => {
  const w = seqWorld({ states: ['done', 'failed', 'waiting', 'waiting'] });
  await w.fin.afterSettled(member(2, { status: 'error' }));
  assert.deepEqual(seqOutcomes(w)[1], ['skipped', false]);
  assert.equal(w.runs.m2.pa.outcome.reason, 'the run ended with status error');
  assert.equal(w.noted, 1);
  await w.fin.onSequenceEnded(SEQ);   // not done: nothing
  assert.equal(w.seqOpened.length, 0);
});

test('sequence, one: a skipped last member still ends the sequence and the PR opens; the body says Skipped.', async () => {
  const w = seqWorld({ states: ['done', 'done', 'done', 'skipped'] });
  w.seqResult = (view) => { w.body = sequencePrBody(view, {}); return { ok: true, url: 'https://github.com/o/r/pull/78', newDraft: true }; };
  for (const k of [1, 2, 3]) await w.fin.afterSettled(member(k));
  await w.fin.onSequenceEnded(SEQ);
  assert.equal(w.seqOpened.length, 1);
  assert.ok(w.body.endsWith('## 4. Billing page\n\nSkipped.'), w.body);
  assert.deepEqual(seqOutcomes(w), [['opened', true], ['opened', true], ['opened', true], null]);
});

test('sequence, stacked: each member opens its own PR as it settles', async () => {
  const w = seqWorld({ mode: 'stacked', open: 'ready' });
  for (const k of [1, 2]) await w.fin.afterSettled(member(k));
  assert.deepEqual(w.members.map((m) => [m.id, m.draft, m.actor, m.who]), [['m1', false, 'ann@acme.test', 'ann@acme.test'], ['m2', false, 'ann@acme.test', 'ann@acme.test']]);
  assert.equal(typeof w.members[0].onDraftFallback, 'function');
  assert.deepEqual(seqOutcomes(w).slice(0, 2), [['opened', true], ['opened', true]]);
  assert.deepEqual(w.runs.m2.pa.outcome.urls, ['https://github.com/o/r/pull/m2']);
  assert.equal(w.noted, 2);
  await w.fin.onSequenceEnded(SEQ);
  assert.equal(w.seqOpened.length, 0, 'stacked opens no one PR at the end');
  // The gate still holds: no work, no PR.
  const none = seqWorld({ mode: 'stacked' });
  none.commits = false;
  await none.fin.afterSettled(member(1));
  assert.equal(none.members.length, 0);
  assert.deepEqual(seqOutcomes(none)[0], ['skipped', true]);
});

test('sequence, none: no PR, no log line', async () => {
  const w = seqWorld({ open: 'none' });
  for (const k of [1, 2, 3, 4]) await w.fin.afterSettled(member(k));
  assert.deepEqual([w.opened.length, w.members.length], [0, 0]);
  assert.deepEqual(w.logs, []);
  assert.deepEqual(seqOutcomes(w), [['skipped', true], ['skipped', true], ['skipped', true], ['skipped', true]]);
  assert.equal(w.runs.m1.pa.outcome.reason, "the run sequence's setting is Don't create a PR");
  await w.fin.onSequenceEnded(SEQ);
  assert.equal(w.seqOpened.length, 0);
});

test('sequence, one: a member with a failed commit blocks the PR with its notice', async () => {
  const w = seqWorld();
  w.states.m2 = member(2, { branch: { feature: 'feat/m2', source: 'main', commitFailed: { step: 'commit' } } });
  for (const k of [1, 2, 3, 4]) await w.fin.afterSettled(member(k));
  await w.fin.onSequenceEnded(SEQ);
  assert.equal(w.seqOpened.length, 0);
  const text = 'One pull request for “Team accounts” was not opened: run 2 kept uncommitted work, so the last branch does not hold every run\'s work. Create each run\'s PR from its page.';
  assert.deepEqual(w.notifs.map((n) => [n.kind, n.pipelineId, n.message]), [['pr_auto', 'm2', text]]);
  assert.deepEqual(w.logs.filter((l) => l.text === text).map((l) => l.id), ['m2']);
  assert.deepEqual(seqOutcomes(w), [['skipped', true], ['skipped', true], ['skipped', true], ['skipped', true]], 'Δ3: no member waits forever');
});

test('a sequence whose member is kept for not_written still refuses its one pull request', async () => {
  const w = seqWorld();
  w.states.m2 = member(2, { branch: { feature: 'feat/m2', source: 'main', commitFailed: { code: 'not_written', step: 'not-written' } } });
  for (const k of [1, 2, 3, 4]) await w.fin.afterSettled(member(k));
  await w.fin.onSequenceEnded(SEQ);
  assert.equal(w.seqOpened.length, 0, 'never the member\'s empty branch as the head of the one PR');
  const text = 'One pull request for “Team accounts” was not opened: run 2 kept uncommitted work, so the last branch does not hold every run\'s work. Create each run\'s PR from its page.';
  assert.deepEqual(w.notifs.map((n) => [n.kind, n.pipelineId, n.message]), [['pr_auto', 'm2', text]]);
});

test('one: the working member ends after Cancel the rest and no pull request opens', async () => {
  const w = seqWorld({ states: ['done', 'working', 'waiting', 'waiting'] });
  await w.fin.afterSettled(member(1));
  assert.deepEqual(seqOutcomes(w)[0], ['waiting', false]);
  // Cancel the rest: the route tells the finisher, and the done member's wait ends (Δ3).
  w.seq.canceledAt = '2026-01-01T00:00:00.000Z';
  w.seq.states = ['done', 'working', 'canceled', 'canceled'];
  await w.fin.onSequenceEnded(SEQ);
  assert.deepEqual(seqOutcomes(w)[0], ['skipped', true]);
  assert.equal(w.runs.m1.pa.outcome.reason, 'the run sequence was canceled');
  // The working member ends well later: skipped, final, quiet.
  w.seq.states[1] = 'done';
  await w.fin.afterSettled(member(2));
  assert.deepEqual(seqOutcomes(w).slice(0, 2), [['skipped', true], ['skipped', true]]);
  assert.equal(w.runs.m2.pa.outcome.reason, 'the run sequence was canceled');
  assert.deepEqual([w.seqOpened.length, w.members.length, w.opened.length], [0, 0, 0]);
  assert.ok(!logTexts(w).some((t) => t.includes('canceled')), 'quiet');
});

test('stacked: the working member ends well after Cancel the rest and its own pull request opens', async () => {
  const w = seqWorld({ mode: 'stacked', canceledAt: '2026-01-01T00:00:00.000Z', states: ['done', 'done', 'canceled', 'canceled'] });
  await w.fin.afterSettled(member(2));
  assert.deepEqual(w.members.map((m) => m.id), ['m2']);
  assert.deepEqual(seqOutcomes(w)[1], ['opened', true]);
  await w.fin.onSequenceEnded(SEQ);
  assert.equal(w.seqOpened.length, 0);
});

test('a member never opens its own PR, whatever its run\'s pr setting', async () => {
  // Its run says ready, the sequence says one: no PR of the run's own.
  const one = seqWorld({ pa: () => PA({ open: 'ready' }) });
  await one.fin.afterSettled(member(1));
  assert.deepEqual([one.opened.length, one.members.length], [0, 0]);
  assert.deepEqual(seqOutcomes(one)[0], ['waiting', false]);
  // Its run says none, the sequence says stacked draft: the sequence's PR opens, as a draft.
  const stacked = seqWorld({ mode: 'stacked', pa: () => PA({ open: 'none' }) });
  await stacked.fin.afterSettled(member(1));
  assert.deepEqual([stacked.opened.length, stacked.members.length, stacked.members[0].draft], [0, 1, true]);
  // An exempt run that is a member still follows its sequence.
  const exempt = seqWorld({ pa: () => PA({ exempt: 'automation' }) });
  await exempt.fin.afterSettled(member(1));
  assert.deepEqual(seqOutcomes(exempt)[0], ['waiting', false]);
});

test('Δ3: every ended arm that opens no PR gives each done member a final outcome with its reason', async () => {
  const done = async (w) => { for (const k of [1, 2, 3, 4]) await w.fin.afterSettled(member(k)); await w.fin.onSequenceEnded(SEQ); return w; };
  // The account check fails.
  const account = seqWorld();
  account.accountResult = { ok: false, reason: 'ana has no usable GitHub account' };
  await done(account);
  assert.equal(account.seqOpened.length, 0);
  assert.deepEqual(seqOutcomes(account), [['failed', true], ['failed', true], ['failed', true], ['failed', true]]);
  assert.equal(account.runs.m3.pa.outcome.reason, 'ana has no usable GitHub account');
  assert.deepEqual(account.notifs.map((n) => n.message), ['Pull request not opened for “Team accounts”: ana has no usable GitHub account']);
  // The PR is refused.
  const refused = seqWorld();
  refused.seqResult = () => ({ ok: false, error: 'This project has no git remote' });
  await done(refused);
  assert.deepEqual(seqOutcomes(refused), [['failed', true], ['failed', true], ['failed', true], ['failed', true]]);
  assert.deepEqual(refused.notifs.map((n) => [n.kind, n.message]), [['pr_auto', 'Pull request not opened for “Team accounts”: This project has no git remote']]);
  assert.equal(refused.seq.url, null);
  // No run committed work: skipped, no notification.
  const empty = seqWorld();
  empty.seqResult = () => ({ ok: false, error: 'the runs committed no work' });
  await done(empty);
  assert.deepEqual(seqOutcomes(empty), [['skipped', true], ['skipped', true], ['skipped', true], ['skipped', true]]);
  assert.equal(empty.runs.m1.pa.outcome.reason, 'the runs committed no work');
  assert.deepEqual(empty.notifs, []);
});

test('Δ6: onSequenceEnded never rejects; a throwing openSequencePr gives the members a failed outcome', async () => {
  const w = seqWorld();
  for (const k of [1, 2, 3, 4]) await w.fin.afterSettled(member(k));
  w.seqResult = () => { throw new Error('boom'); };
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  const errors = [];
  const was = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    assert.doesNotThrow(() => { void w.fin.onSequenceEnded(SEQ); });
    await w.fin.onSequenceEnded(SEQ);   // the busy guard answers the second at once
    await new Promise((r) => setTimeout(r, 20));
  } finally { console.error = was; process.off('unhandledRejection', onUnhandled); }
  assert.deepEqual(unhandled, []);
  assert.deepEqual(seqOutcomes(w), [['failed', true], ['failed', true], ['failed', true], ['failed', true]]);
  assert.match(w.runs.m1.pa.outcome.reason, /boom/);
  assert.ok(errors.some((e) => e.includes('boom')));
});

test('Δ7: a draft the host refuses falls back to ready: the fallback is logged and recorded', async () => {
  const w = seqWorld();
  for (const k of [1, 2, 3, 4]) await w.fin.afterSettled(member(k));
  w.seqResult = (_view, o) => { o.onDraftFallback({ memberKey: null, error: 'draft PRs are not supported' }); return { ok: true, url: 'https://github.com/o/r/pull/79', fellBack: true }; };
  await w.fin.onSequenceEnded(SEQ);
  assert.ok(logTexts(w).includes('Draft pull requests are not available for “Team accounts” (draft PRs are not supported): opened it ready for review instead.'));
  assert.equal(w.runs.m1.pa.outcome.fellBack, true);
  assert.equal(w.runs.m1.pa.outcome.draft, false);
  assert.equal(logTexts(w).at(-1), 'Opened a pull request ready for review: https://github.com/o/r/pull/79');
});
