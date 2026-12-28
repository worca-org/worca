import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountCheck, createPrAutoFinisher } from '../src/core/pr-auto-finish.mjs';

const OK = { ok: true, url: 'https://github.com/o/r/pull/1', fellBack: false };

function world({ runs = {} } = {}) {
  const w = { logs: [], notices: [], notifs: [], opened: [], members: [], billed: [], changed: [], runs,
    prs: {}, commits: true, accountResult: { ok: true } };
  w.deps = {
    readRunPrAuto: (id) => (runs[id] ? runs[id].pa : null),
    setRunPrOutcome: (id, o) => {
      const pa = runs[id]?.pa;
      if (!pa || pa.outcome?.final) return false;
      pa.outcome = o; return true;
    },
    logToRun: (id, level, text) => { w.logs.push({ id, level, text }); },
    readPrState: (id) => w.prs[id] || null,
    readState: (id) => w.states?.[id] || null,
    readMemberPrStates: () => w.memberPrs || {},
    sequenceOfPipeline: () => null,
    branchExists: async () => true,
    commitsAhead: async () => (w.commits ? 2 : 0),
    addNotification: (n) => { w.notifs.push(n); return n; },
    withBillTo: (who, fn) => { w.billed.push(who); return fn(); },
    accountCheck: async (a) => { w.accountArgs = a; return w.accountResult; },
    now: () => '2026-01-01T00:00:00.000Z',
    pushRemoteUrls: async (dirs) => { w.pushDirs = dirs; return ['https://github.com/o/r.git']; },
    changed: (k) => w.changed.push(k),
    postNotice: (thread, text) => w.notices.push({ thread, text }),
    openRunPrs: async (id, o) => { w.opened.push({ id, ...o, who: w.billed.at(-1) }); return w.openRunResult ? w.openRunResult(o) : { ...OK, newDraft: !!o.draft }; },
    openMemberPr: async (id, o) => { w.members.push({ id, ...o, who: w.billed.at(-1) }); return w.memberResult ? w.memberResult(id, o) : { ok: true, newDraft: !!o.draft, pr: { url: `https://github.com/o/r/pull/${id}` } }; },
  };
  w.fin = createPrAutoFinisher(w.deps);
  return w;
}
const PA = (over = {}) => ({ open: 'draft', scope: 'project', source: { open: 'project' }, ...over });
const st = (over = {}) => ({ id: 'r1', status: 'done', startedBy: 'ann@acme.test', projectDir: '/p', target: 'project',
  branch: { feature: 'feat/x', source: 'main' }, ...over });
const outcomeOf = (w, id = 'r1') => w.runs[id].pa.outcome;

test('done with commitFailed: kept uncommitted work, nothing opened', async () => {
  const w = world({ runs: { r1: { pa: PA() } } });
  await w.fin.afterSettled(st({ branch: { feature: 'f', source: 'main', commitFailed: { step: 'commit' } } }));
  assert.equal(w.opened.length, 0);
  assert.equal(w.logs.length, 1, 'the run says so');
  assert.equal(outcomeOf(w).final, true);
});

test('no second pull request goes out, and none for a run that did not end well', async () => {
  const pr = (state) => ({ url: `https://github.com/o/r/pull/${state}`, state });
  const rows = [
    ['its own is open', { prs: { r1: pr('OPEN') } }, {}, 'skipped', true],
    ['its own is merged', { prs: { r1: pr('MERGED') } }, {}, 'skipped', true],
    ['one of a repository of the workspace is open', { memberPrs: { api: pr('CLOSED'), web: pr('OPEN') } }, {}, 'skipped', true],
    ['one of a repository of the workspace is merged', { memberPrs: { web: pr('MERGED') } }, {}, 'skipped', true],
    ['nothing was committed', { commits: false }, {}, 'skipped', true],
    ['the run was stopped', {}, { status: 'stopped' }, 'skipped', false],
    ['the person has no account to push with', { accountResult: { ok: false, reason: 'connect one' } }, {}, 'failed', true],
    ['the ones there are closed', { prs: { r1: pr('CLOSED') }, memberPrs: { web: pr('CLOSED') } }, {}, 'opened', true],
  ];
  for (const [name, facts, run, status, final] of rows) {
    const w = Object.assign(world({ runs: { r1: { pa: PA() } } }), facts);
    await w.fin.afterSettled(st(run));
    const o = outcomeOf(w);
    assert.deepEqual([o.status, o.final, w.opened.length, w.logs.length], [status, final, status === 'opened' ? 1 : 0, 1], name);
  }

  const env = { WORCA_GH_AS_PERSON: 'required', WORCA_BROKER_URL: 'https://broker.test' };
  const repoUrls = ['https://github.com/o/r.git'];
  const asked = [];
  const has = async (who) => { asked.push(who); return { token: 't' }; };
  const hasNone = async () => { throw new Error('not connected'); };
  const okOf = async (more) => (await accountCheck({ startedBy: 'ann@acme.test', repoUrls, env, personGithubToken: has, ...more })).ok;
  assert.deepEqual([await okOf(), await okOf({ personGithubToken: hasNone }), await okOf({ startedBy: 'local' }), await okOf({ startedBy: null }),
    await okOf({ env: {}, personGithubToken: hasNone }), await okOf({ repoUrls: ['https://dev.azure.com/o/p/_git/r'], personGithubToken: hasNone })],
  [true, false, false, false, true, true]);
  assert.deepEqual(asked, ['ann@acme.test']);
});

test('done and committed: openRunPrs called once with draft true and actor = startedBy inside withBillTo(startedBy)', async () => {
  const w = world({ runs: { r1: { pa: PA() } } });
  const o = await w.fin.afterSettled(st());
  assert.equal(w.opened.length, 1);
  assert.deepEqual([w.opened[0].draft, w.opened[0].actor, w.opened[0].who], [true, 'ann@acme.test', 'ann@acme.test']);
  assert.deepEqual([o.status, o.draft, o.urls], ['opened', true, ['https://github.com/o/r/pull/1']]);
});

const SEQ = 'seq_0123456789ab';
const FOUR = ['Roles and permissions', 'Invites', 'Billing data', 'Billing page'];
const MEMBER_PIDS = FOUR.map((_, i) => `m${i + 1}`);
const NO_RUN = new Set(['waiting', 'canceled']);
function seqView(w) {
  const s = w.seq;
  const members = FOUR.map((title, i) => ({ position: i + 1, title, state: s.states[i], run: NO_RUN.has(s.states[i]) ? null : MEMBER_PIDS[i], dependsOn: [], attempts: 0 }));
  const state = s.canceledAt ? 'canceled' : members.every((m) => m.state === 'done' || m.state === 'skipped') ? 'done' : 'working';
  return { id: SEQ, title: 'Team accounts', state, done: members.filter((m) => m.state === 'done').length, total: 4, members,
    pr: { open: s.open, mode: s.mode, url: s.url }, sourceBranch: 'main', projectKey: 'k', askThreadId: null, askCardId: null, stop: null,
    canceledAt: s.canceledAt, endedAt: null, createdAt: '2026-01-01T00:00:00.000Z' };
}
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
  assert.deepEqual([w.opened.length, w.members.length, w.seqOpened.length], [0, 0, 0]);
  assert.equal(w.noted, 4, 'every member settle reads the sequences\' states (the last member has no dependents to nudge a tick)');
  await Promise.all([w.fin.onSequenceEnded(SEQ), w.fin.onSequenceEnded(SEQ)]);
  await w.fin.onSequenceEnded(SEQ);
  assert.equal(w.seqOpened.length, 1);
  const call = w.seqOpened[0];
  assert.deepEqual([call.view.id, call.view.sourceBranch, call.actor, call.draft, call.who], [SEQ, 'main', 'ana@acme.test', true, 'ana@acme.test']);
  assert.deepEqual([w.accountArgs.startedBy, w.pushDirs], ['ana@acme.test', ['/p']]);
  assert.equal(w.seq.url, 'https://github.com/o/r/pull/77');
  assert.deepEqual(seqOutcomes(w), [['opened', true], ['opened', true], ['opened', true], ['opened', true]]);
  assert.deepEqual(w.runs.m1.pa.outcome.urls, ['https://github.com/o/r/pull/77']);
});

