// validateRunSequence (plan 05, C15, README S19): several plans in a row, checked as one proposal. Each member is
// checked by validateProposal with the shared settings; a `fromRun` reads the run's plan index (03-4), and the plans
// Sweep left open become the card's amber line (D17, WF23).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRunSequenceValidator, SEQUENCE_PROPOSAL_ERRORS } from '../src/core/ask/sequence-proposal.mjs';
import { GRAPH_BUILD_PLAN_WORKFLOW } from '../src/core/graph/build-plan-workflow.mjs';

const RUN = 'a1b2c3d4';
/** design-spec.md WF25's index as readPlanIndex answers it. */
const INDEX = (open = []) => ({
  ok: true, runId: RUN, runTitle: 'Plan the Team accounts', task: 'Team accounts: roles, invites, billing.',
  plans: [
    { id: 'p1t1', order: 1, title: 'Roles and permissions', file: 'p1t1-plan.md', dependsOn: [], status: 'ready', attachments: [] },
    { id: 'p2t1', order: 2, title: 'Invites', file: 'p2t1-plan.md', dependsOn: ['p1t1'], status: 'ready', attachments: [] },
    { id: 'p2t2', order: 3, title: 'Billing data', file: 'p2t2-plan.md', dependsOn: ['p1t1'], status: 'ready', attachments: [] },
    { id: 'p3t1', order: 4, title: 'Billing page', file: 'p3t1-plan.md', dependsOn: ['p2t2'], status: 'ready', attachments: ['team-accounts.fig'] },
  ].map((p) => (open.includes(p.title) ? { ...p, status: 'open' } : p)),
  sweep: { changed: [], open: [] },
});

/** A stand-in for validateProposal: the card a project proposal gets, built from the input it was handed. */
function fakeValidator({ fail = null, folder = false, warning = null, named = null } = {}) {
  const calls = [];
  const validateProposal = async (inp, opts) => {
    calls.push({ inp, opts });
    if (fail && fail(inp, calls.length)) return { ok: false, errors: [fail(inp, calls.length)] };
    const plan = inp.plan && inp.plan.artifact
      ? { from: 'run', name: inp.plan.artifact.path, run: inp.plan.artifact.run, runTitle: 'Plan the Team accounts', path: inp.plan.artifact.path, files: [...(inp.plan.files || [])] }
      : inp.plan ? { from: 'file', name: 'x.md', path: inp.plan.file, files: [] } : undefined;
    const card = {
      target: 'project', projectKey: inp.projectKey || 'acme', projectName: 'acme-web', projectDir: '/repos/acme-web',
      workspaceId: null, workflowId: inp.workflowId || 'wf_default', workflowName: inp.workflowId === 'wf_build_plan' ? 'Build a plan' : 'Default',
      guardrailsId: inp.guardrailsId || 'normal', title: inp.title, brief: inp.brief || '', sourceBranch: inp.sourceBranch || null,
      featureBranch: 'feat/x', note: inp.note || '', attachments: [],
      ...(folder ? { workMode: 'folder' } : {}), ...(plan ? { plan } : {}),
      ...(inp.engine ? { engine: inp.engine } : {}), ...(inp.execEnv ? { execEnv: inp.execEnv } : {}),
      ...(inp.nodes ? { nodes: inp.nodes } : {}), ...(inp.tags ? { tags: inp.tags } : {}),
      ...(inp.pr && inp.pr.open ? { pr: { open: inp.pr.open } } : {}),
      ...(named ? { named } : {}), ...(warning ? { warning } : {}),
    };
    return { ok: true, card };
  };
  return { validateProposal, calls };
}

function make({ index = INDEX(), validator = fakeValidator() } = {}) {
  const reads = [];
  const { validateRunSequence } = createRunSequenceValidator({
    validateProposal: validator.validateProposal,
    readPlanIndex: async (id) => { reads.push(id); return typeof index === 'function' ? index(id) : index; },
    readWorkflow: async (id) => (id === 'wf_build_plan' ? GRAPH_BUILD_PLAN_WORKFLOW : null),
  });
  return { validateRunSequence, reads, calls: validator.calls };
}

const PLANS = [
  { title: 'Roles', brief: 'Add roles' },
  { title: 'Invites', brief: 'Add invites', dependsOn: [1] },
];
const OPTS = { cardId: 'card_0000aaaa', attachments: [], timeZone: 'UTC', nowMs: 0 };

test('every error of C15, word for word', async () => {
  const { validateRunSequence } = make();
  const errs = async (input) => { const r = await validateRunSequence({ projectKey: 'acme', ...input }, OPTS); assert.equal(r.ok, false); return r.errors; };
  assert.deepEqual(await errs({ fromRun: RUN, plans: PLANS }), ['give fromRun (a run that left plans.json) or plans, not both']);
  assert.deepEqual(await errs({}), ['give fromRun (a run that left plans.json) or plans, not both']);
  assert.deepEqual(await errs({ plans: [PLANS[0]] }), ['One plan is one run. Use propose_run with plan.']);
  assert.deepEqual(await errs({ plans: Array.from({ length: 21 }, (_, i) => ({ title: `P${i}`, brief: 'x' })) }), ['A run sequence takes at most 20 plans.']);
  assert.deepEqual(await errs({ plans: [PLANS[0], { title: 'B', brief: 'b', plan: { file: 'b.md' } }] }), ['plans[2]: give plan or brief, not both']);
  assert.deepEqual(await errs({ plans: [PLANS[0], { title: 'B' }] }), ['plans[2]: a plan or a brief is required']);
  assert.deepEqual(await errs({ plans: [PLANS[0], { title: 'B', brief: 'b', dependsOn: [2] }] }), ['plans[2]: dependsOn may name only earlier plans']);
  assert.deepEqual(await errs({ plans: [{ ...PLANS[0], dependsOn: [0] }, PLANS[1]] }), ['plans[1]: dependsOn may name only earlier plans']);
  assert.deepEqual(await errs({ projectKey: undefined, workspaceId: 'ws_1', plans: PLANS }), ['A run sequence needs one Git project.']);
  assert.deepEqual(await errs({ projectKey: undefined, noProject: true, plans: PLANS }), ['A run sequence needs one Git project.']);
  for (const k of ['when', 'every', 'after']) {
    assert.deepEqual(await errs({ plans: PLANS, [k]: 'x' }), ['A run sequence starts now: drop when, every and after.'], k);
  }
  assert.deepEqual(await errs({ plans: PLANS, pr: { mode: 'each' } }), ['pr.mode must be "one" or "stacked"']);
  // A Folder project is a project validateProposal accepts: the sequence refuses it (one Git project only, Q8).
  const folder = make({ validator: fakeValidator({ folder: true }) });
  assert.deepEqual((await folder.validateRunSequence({ projectKey: 'acme', plans: PLANS }, OPTS)).errors, ['A run sequence needs one Git project.']);
  assert.equal(SEQUENCE_PROPOSAL_ERRORS.target, 'A run sequence needs one Git project.');
});

test('fromRun reads the index: four members in order with dependsOn [], [1], [1], [3]', async () => {
  const { validateRunSequence, reads, calls } = make();
  const r = await validateRunSequence({ projectKey: 'acme', fromRun: RUN, workflowId: 'wf_build_plan' }, OPTS);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(reads, [RUN]);
  assert.deepEqual(r.card.members.map((m) => [m.position, m.title, m.dependsOn]), [
    [1, 'Roles and permissions', []], [2, 'Invites', [1]], [3, 'Billing data', [1]], [4, 'Billing page', [3]]]);
  // Each member is checked with its own plan (the run's file) and the shared settings, and keeps the card's plan.
  assert.deepEqual(calls.map((c) => c.inp.plan), [1, 2, 3, 4].map((i) => ({ artifact: { run: RUN, path: INDEX().plans[i - 1].file }, files: i === 4 ? ['team-accounts.fig'] : [] })));
  assert.ok(calls.every((c) => c.inp.projectKey === 'acme' && c.inp.workflowId === 'wf_build_plan' && c.opts === OPTS));
  assert.deepEqual(r.card.members[3].plan, { from: 'run', name: 'p3t1-plan.md', run: RUN, runTitle: 'Plan the Team accounts', path: 'p3t1-plan.md', files: ['team-accounts.fig'] });
  assert.equal(r.card.members[0].brief, undefined);
  assert.equal(r.card.title, 'Team accounts: roles, invites, billing.', 'the index task, when the input names no title');
  assert.equal(r.card.fromRun, RUN);
  // A refusal of the index passes through as it is.
  const gone = make({ index: { ok: false, error: `Run ${RUN} left no plan index (plans.json).` } });
  assert.deepEqual((await gone.validateRunSequence({ projectKey: 'acme', fromRun: RUN }, OPTS)).errors, [`Run ${RUN} left no plan index (plans.json).`]);
});

test("a member's plan error reads plans[2]: …", async () => {
  const validator = fakeValidator({ fail: (inp) => (inp.title === 'Invites' ? 'workflow "wf_default" does not take a plan' : null) });
  const { validateRunSequence } = make({ validator });
  const r = await validateRunSequence({ projectKey: 'acme', fromRun: RUN }, OPTS);
  assert.deepEqual(r, { ok: false, errors: ['plans[2]: workflow "wf_default" does not take a plan'] });
});

test('the card has the named values (S19) and steps [Implementer, Reviewer]', async () => {
  const validator = fakeValidator({ named: ['engine', 'guardrails', 'models', 'pr', 'tags'] });
  const { validateRunSequence } = make({ validator });
  const nodes = { n_impl: { model: 'claude-opus-5-5' } };
  const r = await validateRunSequence({ projectKey: 'acme', title: 'Team accounts', workflowId: 'wf_build_plan', sourceBranch: 'dev',
    plans: [{ title: 'Roles', brief: 'Add roles' }, { title: 'Invites', plan: { file: 'docs/invites.md' }, dependsOn: [1], workflowId: 'wf_x' }],
    pr: { open: 'draft', mode: 'stacked' }, guardrailsId: 'secure', engine: 'claude', nodes, tags: ['team:web'], note: 'Two parts.' }, OPTS);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.card, {
    type: 'run-sequence', title: 'Team accounts', projectKey: 'acme', projectName: 'acme-web', projectDir: '/repos/acme-web',
    workflowId: 'wf_build_plan', workflowName: 'Build a plan', steps: ['Implementer', 'Reviewer'], sourceBranch: 'dev',
    pr: { open: 'draft', mode: 'stacked' }, named: ['engine', 'guardrails', 'models', 'pr', 'tags'], note: 'Two parts.',
    guardrailsId: 'secure', engine: 'claude', nodes, tags: ['team:web'],
    members: [
      { position: 1, title: 'Roles', brief: 'Add roles', dependsOn: [] },
      { position: 2, title: 'Invites', plan: { from: 'file', name: 'x.md', path: 'docs/invites.md', files: [] }, dependsOn: [1], workflowId: 'wf_x' },
    ],
  });
  // Nothing named: no value keys, the PR left to the project, one PR at the end, and a title from the members.
  const plain = await make().validateRunSequence({ projectKey: 'acme', plans: [...PLANS, { title: 'Billing', brief: 'b' }] }, OPTS);
  assert.equal(plain.card.title, 'Roles and 2 more');
  assert.deepEqual(plain.card.pr, { open: null, mode: 'one' });
  assert.deepEqual(plain.card.named, []);
  for (const k of ['guardrailsId', 'engine', 'execEnv', 'nodes', 'tags', 'note', 'warning', 'fromRun']) assert.ok(!(k in plain.card), k);
  assert.equal(plain.card.sourceBranch, null);
});

test('open plans: two, one, or none (member 1\'s warning or none)', async () => {
  const two = await make({ index: INDEX(['Invites', 'Billing page']) }).validateRunSequence({ projectKey: 'acme', fromRun: RUN }, OPTS);
  assert.equal(two.card.warning, '2 plans still have open points: Invites, Billing page.');
  const one = await make({ index: INDEX(['Invites']), validator: fakeValidator({ warning: 'Implementer uses Claude Opus 5.5: premium.' }) })
    .validateRunSequence({ projectKey: 'acme', fromRun: RUN }, OPTS);
  assert.equal(one.card.warning, '1 plan still has open points: Invites.', 'the open plans take the place of the pick warning');
  const pick = await make({ validator: fakeValidator({ warning: 'Implementer uses Claude Opus 5.5: premium.' }) })
    .validateRunSequence({ projectKey: 'acme', fromRun: RUN }, OPTS);
  assert.equal(pick.card.warning, 'Implementer uses Claude Opus 5.5: premium.');
  const none = await make().validateRunSequence({ projectKey: 'acme', fromRun: RUN }, OPTS);
  assert.ok(!('warning' in none.card));
});

test('plans written out carry no open-plans line', async () => {
  const { validateRunSequence, reads } = make({ index: INDEX(['Invites']) });
  const r = await validateRunSequence({ projectKey: 'acme', plans: PLANS }, OPTS);
  assert.equal(r.ok, true);
  assert.deepEqual(reads, [], 'no index is read');
  assert.ok(!('warning' in r.card));
  assert.ok(!('fromRun' in r.card));
});

test('M9: member titles are one line within the door\'s 120 characters; a blank one takes the checked title; a non-string is refused', async () => {
  const { validateRunSequence } = make({ validator: fakeValidator() });
  const long = 'L'.repeat(130);
  const r = await validateRunSequence({ projectKey: 'acme', title: 'Team\naccounts', plans: [
    { title: long, brief: 'Add roles' },
    { title: '   ', brief: 'Add invites', dependsOn: [1] },
    { title: 'Billing\r\n  data', brief: 'Store billing' },
  ] }, OPTS);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.card.title, 'Team accounts', 'the sequence title is one line too');
  const [m1, m2, m3] = r.card.members.map((m) => m.title);
  assert.equal(m1.length, 120);
  assert.ok(m1.endsWith('…'));
  assert.equal(m2, 'Run 2', 'a blank title and a blank checked title: never empty');
  assert.equal(m3, 'Billing data');
  const { validateRunSequence: v2 } = make({ validator: fakeValidator() });
  assert.deepEqual((await v2({ projectKey: 'acme', plans: [PLANS[0], { title: { x: 1 }, brief: 'b' }] }, OPTS)).errors, ['plans[2]: title must be a string']);
  assert.deepEqual((await v2({ projectKey: 'acme', title: ['x'], plans: PLANS }, OPTS)).errors, ['title must be a string']);
  // A plan index title of 150 characters (C10 allows 200) fits the door's rule.
  const idx = INDEX();
  idx.plans[0] = { ...idx.plans[0], title: 'P'.repeat(150) };
  const { validateRunSequence: v3 } = make({ index: idx });
  const f = await v3({ projectKey: 'acme', fromRun: RUN }, OPTS);
  assert.equal(f.ok, true, JSON.stringify(f));
  assert.equal(f.card.members[0].title.length, 120);
});

test('M9: every card the validator answers starts at the door: card → sequenceInputFromCard → prepareRunSequence', async () => {
  const { sequenceInputFromCard } = await import('../src/core/run-sequence-card.mjs');
  const { prepareRunSequence } = await import('../src/core/run-sequences.mjs');
  const { validateRunSequence } = make({ validator: fakeValidator() });
  const r = await validateRunSequence({ projectKey: 'acme', title: 'T'.repeat(300), plans: [
    { title: 'x'.repeat(500), brief: 'Add roles' }, { title: ' \n ', brief: 'Add invites', dependsOn: [1] },
  ] }, OPTS);
  assert.equal(r.ok, true, JSON.stringify(r));
  const input = sequenceInputFromCard(r.card, { threadId: 'ask_00000001', cardId: 'card_00000001', actor: 'ana', sourceBranch: 'main' });
  const p = await prepareRunSequence(input, {
    projectDirOf: async () => '/repos/acme-web', workModeOf: async () => 'git', currentBranch: async () => 'main',
    branchExists: async () => true, readWorkflow: async (id) => ({ id, name: 'Default', nodes: [] }), scopePrOpen: async () => 'none',
  });
  assert.equal(p.ok, true, JSON.stringify(p));
  assert.deepEqual(p.prepared.members.map((m) => m.title.length), [120, 'Run 2'.length]);
});
