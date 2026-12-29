import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QUIESCENCE_WARNING, createScheduler } from '../src/core/graph/dataflow.mjs';
import { flowPorts, ROLE_REVIEW_PORTS } from '../src/shared/graph/ports.mjs';
import { AWAIT_PORT } from '../src/shared/graph/constants.mjs';

const BLOCKING = (title = 'boom') => ({ issues: [{ severity: 'critical', title }] });
const CLEAN = { issues: [{ severity: 'minor', title: 'nit' }] };
const tick = () => new Promise((r) => setTimeout(r, 0));

function deferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const byOrdinal = (...list) => (args) => list[Math.min(args.ordinal, list.length) - 1] ?? {};

const AGENTS = {
  maker: {
    inputs: [{ id: 'task', type: 'md', required: true }],
    outputs: [{ id: 'out', type: 'md', when: 'always' }],
  },
  checker: {
    inputs: [{ id: 'plan', type: 'md', required: true }, { id: 'done', type: 'void', required: false }],
    outputs: [{ id: 'review', type: 'md', when: 'blocking' }, { id: 'pass', type: 'void', when: 'clean' }],
    verdict: { filename: 'check-cycle{cycle}.json' },
  },
  worker: {
    inputs: [
      { id: 'fix', type: 'md', required: false, loop: true },
      { id: 'task', type: 'json', required: false, expands: true },
      { id: 'plan', type: 'md', required: true },
    ],
    outputs: [{ id: 'done', type: 'void', when: 'always' }],
  },
  tightener: {
    inputs: [{ id: 'plan', type: 'md', required: true }, { id: 'findings', type: 'md', required: false }],
    outputs: [{ id: 'plan', type: 'md', when: 'clean' }, { id: 'revise', type: 'md', when: 'blocking' }],
    verdict: { filename: 'tight-cycle{cycle}.json' },
  },
  polisher: {
    inputs: [{ id: 'plan', type: 'md', required: true }, { id: 'revise', type: 'md', required: false, loop: true }],
    outputs: [{ id: 'plan', type: 'md', when: 'clean' }, { id: 'revise', type: 'md', when: 'blocking' }],
    verdict: { filename: 'refine-cycle{cycle}.json' },
  },
  briefed: {
    inputs: [{ id: 'plan', type: 'md', required: true }, { id: 'brief', type: 'md', required: false, extra: true },
      { id: 'fix', type: 'md', required: false, loop: true }],
    outputs: [{ id: 'done', type: 'void', when: 'always' }],
  },
  splitter: {
    inputs: [{ id: 'plan', type: 'md', required: true }],
    outputs: [{ id: 'tasks', type: 'json', when: 'always' }],
  },
  builder: {
    inputs: [{ id: 'task', type: 'md', required: true }, { id: 'fixes', type: 'md', required: false, loop: true }],
    outputs: [{ id: 'built', type: 'md', when: 'always' }],
  },
  gated: {
    inputs: [{ id: 'built', type: 'md', required: true }, { id: 'task', type: 'md', required: true }],
    outputs: [{ id: 'report', type: 'md', when: 'blocking' }, { id: 'pass', type: 'void', when: 'clean' }],
    verdict: { filename: 'gated-cycle{cycle}.json' },
  },
};

const ownPorts = (node) => (node.config?.roleReview === true ? ROLE_REVIEW_PORTS : AGENTS[node.key]);
const portsFn = (node) => (node.kind === 'agent'
  ? {
    inputs: [...(ownPorts(node)?.inputs || []).map((p) => ({ ...p })), { ...AWAIT_PORT }],
    outputs: (ownPorts(node)?.outputs || []).map((p) => ({ ...p })),
    verdict: AGENTS[node.key]?.verdict,
  }
  : flowPorts(node));

const N = (id, kind, key, config = {}) => ({ id, kind, key, x: 0, y: 0, config });
const W = (id, from, to, config) => ({
  id,
  from: { node: from.split('.')[0], port: from.split('.')[1] },
  to: { node: to.split('.')[0], port: to.split('.')[1] },
  ...(config ? { config } : null),
});
const TPL = (nodes, wires) => ({ id: 'wf_t', name: 'T', version: 2, domain: 'coding', nodes, wires });

function harness({ template, script = {}, maxParallel, onAsk, onGate, sliceWorkKept }) {
  const events = []; const snapshots = []; const calls = []; const asks = []; const gates = [];
  let inFlight = 0; let maxInFlight = 0;

  const execute = (args) => {
    calls.push({
      nodeId: args.node.id, executionId: args.executionId, ordinal: args.ordinal,
      bindings: args.bindings, trigger: args.trigger, signal: args.signal,
      composite: args.composite, phase: args.phase, phaseStatus: args.phaseStatus,
      kind: args.kind, slice: args.slice, taskIndex: args.taskIndex, taskTotal: args.taskTotal,
    });
    const isAgent = args.node.kind === 'agent' && !args.composite;
    if (isAgent) { inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight); }
    const release = () => { if (isAgent) inFlight -= 1; };
    const fn = script[args.node.id];
    let out;
    try { out = typeof fn === 'function' ? fn(args) : {}; } catch (err) { release(); throw err; }
    return Promise.resolve(out).then((v) => { release(); return v; }, (e) => { release(); throw e; });
  };

  const logs = []; const skips = [];
  const scheduler = createScheduler({
    template,
    portsFn,
    execute,
    maxParallel,
    onEvent: (name, payload) => events.push({ name, ...payload }),
    onSnapshot: (s) => snapshots.push(s),
    onAsk: onAsk || (async (a) => { asks.push(a); return a.kind === 'gate' ? 'continue' : []; }),
    onGate: onGate || ((g) => gates.push(g)),
    log: (text) => logs.push(String(text)),
    onSliceSkip: (x) => skips.push(x),
    ...(sliceWorkKept ? { sliceWorkKept } : {}),
  });

  return {
    scheduler, events, snapshots, calls, asks, gates, logs, skips,
    maxInFlight: () => maxInFlight,
    execEvents: () => events.filter((e) => e.name === 'exec'),
    tokenEvents: () => events.filter((e) => e.name === 'token'),
    execSeq: () => events.filter((e) => e.name === 'exec' && e.status === 'start')
      .map((e) => `${e.nodeId} c${e.ordinal}`),
    callsFor: (nodeId) => calls.filter((c) => c.nodeId === nodeId),
    last: () => snapshots[snapshots.length - 1],
  };
}

const LOOP_TPL = TPL(
  [N('n_task', 'task'), N('n_make', 'agent', 'maker'), N('n_work', 'agent', 'worker'),
    N('n_check', 'agent', 'checker'), N('n_end', 'end')],
  [W('w1', 'n_task.task', 'n_make.task'), W('w2', 'n_make.out', 'n_work.plan'),
    W('w3', 'n_make.out', 'n_check.plan'), W('w4', 'n_work.done', 'n_check.done'),
    W('w5', 'n_check.review', 'n_work.fix', { maxCycles: 3 }), W('w6', 'n_check.pass', 'n_end.result')],
);

const FLOW_TPL = TPL(
  [N('n_task', 'task'), N('n_a', 'agent', 'maker'), N('n_b', 'agent', 'maker'),
    N('n_and', 'and', null, { arity: 2 }), N('n_or', 'or', null, { arity: 2 }),
    N('n_sink', 'agent', 'worker'), N('n_end', 'end')],
  [W('w1', 'n_task.task', 'n_a.task'), W('w2', 'n_task.task', 'n_b.task'),
    W('w3', 'n_a.out', 'n_or.in1'), W('w4', 'n_b.out', 'n_or.in2'), W('w5', 'n_or.out', 'n_sink.plan'),
    W('w6', 'n_a.out', 'n_and.in1'), W('w7', 'n_b.out', 'n_and.in2'), W('w8', 'n_and.out', 'n_sink.await'),
    W('w9', 'n_sink.done', 'n_end.result')],
);

const md = (p) => ({ outputs: { out: { path: p } } });

test('1 linear + loop: blocking re-fires the consumer, clean reaches End', async () => {
  const h = harness({
    template: LOOP_TPL,
    script: {
      n_make: () => md('/p/plan.md'),
      n_check: byOrdinal({ verdict: BLOCKING(), outputs: { review: { path: '/p/r1.md' } } },
        { verdict: CLEAN, outputs: {} }),
    },
  });
  assert.equal(await h.scheduler.run(), 'done');
  assert.deepEqual(h.execSeq(), [
    'n_task c1', 'n_make c1', 'n_work c1', 'n_check c1', 'n_work c2', 'n_check c2', 'n_end c1',
  ]);
  const st = h.scheduler.getState();
  assert.equal(st.endReached, true);
  assert.deepEqual(st.result, { type: 'void' });
  assert.deepEqual(st.warnings, []);
});

test('2 first execution waits for every wired non-loop input, the await port included', async () => {
  const gate = deferred();
  const h = harness({
    template: FLOW_TPL,
    script: { n_a: () => md('/p/a.md'), n_b: () => gate.promise.then(() => md('/p/b.md')) },
  });
  const run = h.scheduler.run();
  await tick(); await tick();
  assert.deepEqual(h.callsFor('n_sink'), [], 'the worker has no await token yet');
  gate.resolve();
  assert.equal(await run, 'done');
  const sink = h.callsFor('n_sink');
  assert.equal(sink.length, 1);
  assert.equal(sink[0].bindings.plan.path, '/p/b.md', 'the OR bound the freshest payload');
});

test('7 OR re-emits once per arriving payload across drains; AND emits a void token', async () => {
  const late = deferred();
  const h = harness({
    template: FLOW_TPL,
    script: { n_a: () => md('/p/a.md'), n_b: () => late.promise.then(() => md('/p/b.md')) },
  });
  const run = h.scheduler.run();
  await tick(); await tick();
  late.resolve();
  assert.equal(await run, 'done');
  assert.equal(h.callsFor('n_or').length, 2, 'one emission per arriving payload');
  const andTok = h.tokenEvents().find((e) => e.from.node === 'n_and');
  assert.equal(andTok.type, 'void');
  assert.equal(andTok.path, null, 'the AND discards payloads');
  assert.equal(h.callsFor('n_and').length, 1, 'AND fires only when ALL inputs are fresh');
});

test('10 quiescence without an End token resolves done with the warning', async () => {
  const tpl = TPL(
    [N('n_task', 'task'), N('n_make', 'agent', 'maker'), N('n_check', 'agent', 'checker'), N('n_end', 'end')],
    [W('w1', 'n_task.task', 'n_make.task'), W('w2', 'n_make.out', 'n_check.plan'),
      W('w3', 'n_check.review', 'n_end.result')],
  );
  const h = harness({ template: tpl, script: { n_make: () => md('/p/p.md'), n_check: () => ({ verdict: CLEAN }) } });
  assert.equal(await h.scheduler.run(), 'done');
  const st = h.scheduler.getState();
  assert.equal(st.endReached, false);
  assert.equal(st.result, null);
  assert.ok(st.warnings.includes(QUIESCENCE_WARNING));
});

test('11 fail-fast: the first error aborts in-flight siblings and errors the run', async () => {
  let sibling = null;
  const tpl = TPL(
    [N('n_task', 'task'), N('n_bad', 'agent', 'maker'), N('n_ok', 'agent', 'maker'), N('n_end', 'end')],
    [W('w1', 'n_task.task', 'n_bad.task'), W('w2', 'n_task.task', 'n_ok.task'),
      W('w3', 'n_bad.out', 'n_end.result')],
  );
  const h = harness({
    template: tpl,
    script: {
      n_ok: (a) => { sibling = a.signal; return new Promise((_r, rej) => a.signal.addEventListener('abort', () => rej(a.signal.reason), { once: true })); },
      n_bad: () => { throw new Error('kaboom'); },
    },
  });
  const result = await h.scheduler.run();
  assert.equal(result, 'error');
  assert.equal(sibling.aborted, true, 'the in-flight sibling was aborted');
  const err = h.execEvents().find((e) => e.status === 'error');
  assert.equal(err.nodeId, 'n_bad');
});

test('12 maxParallel caps agent executions; flow cards bypass the semaphore', async () => {
  const gates = [deferred(), deferred(), deferred()];
  const tpl = TPL(
    [N('n_task', 'task'), N('n_1', 'agent', 'maker'), N('n_2', 'agent', 'maker'), N('n_3', 'agent', 'maker'),
      N('n_and', 'and', null, { arity: 3 }), N('n_end', 'end')],
    [W('w1', 'n_task.task', 'n_1.task'), W('w2', 'n_task.task', 'n_2.task'), W('w3', 'n_task.task', 'n_3.task'),
      W('w4', 'n_1.out', 'n_and.in1'), W('w5', 'n_2.out', 'n_and.in2'), W('w6', 'n_3.out', 'n_and.in3'),
      W('w7', 'n_and.out', 'n_end.result')],
  );
  const h = harness({
    template: tpl,
    maxParallel: 2,
    script: {
      n_1: () => gates[0].promise.then(() => md('/p/1.md')),
      n_2: () => gates[1].promise.then(() => md('/p/2.md')),
      n_3: () => gates[2].promise.then(() => md('/p/3.md')),
    },
  });
  const run = h.scheduler.run();
  await tick(); await tick();
  assert.equal(h.callsFor('n_3').length, 0, 'the third agent waits for a slot');
  gates[0].resolve(); gates[1].resolve(); gates[2].resolve();
  assert.equal(await run, 'done');
  assert.equal(h.maxInFlight(), 2);
  assert.equal(h.callsFor('n_and').length, 1);
});

const withMaxCycles = (template, wireId, maxCycles) => {
  const clone = structuredClone(template);
  const w = clone.wires.find((x) => x.id === wireId);
  w.config = { ...(w.config || {}), maxCycles };
  return clone;
};

const SELF_LOOP = TPL(
  [N('n_task', 'task'), N('n_pol', 'agent', 'polisher'), N('n_end', 'end')],
  [W('w1', 'n_task.task', 'n_pol.plan'), W('w2', 'n_pol.revise', 'n_pol.revise', { maxCycles: 2 }),
    W('w3', 'n_pol.plan', 'n_end.result')],
);

const blockingRevise = (p) => ({ verdict: BLOCKING(), outputs: { revise: { path: p } } });

test('18 A1: maxCycles caps TOTAL source firings; the gate fires at the would-be Nth delivery', { timeout: 60000 }, async () => {
  const h = harness({
    template: withMaxCycles(LOOP_TPL, 'w5', 3),
    script: {
      n_make: () => md('/p/plan.md'),
      n_check: (a) => ({ verdict: BLOCKING(), outputs: { review: { path: `/p/r${a.ordinal}.md` } } }),
    },
  });
  assert.equal(await h.scheduler.run(), 'done');
  assert.equal(h.callsFor('n_check').length, 3, 'maxCycles 3 ⇒ three source firings, then the gate');
  assert.equal(h.callsFor('n_work').length, 3);
  assert.equal(h.asks.length, 1, 'exactly one gate ask');
  assert.equal(h.asks[0].deliveryNo, 3);
  assert.deepEqual(h.asks[0].issues, [{ severity: 'critical', title: 'boom' }]);
  assert.equal(h.scheduler.getState().wireDeliveries.w5, 2);
});

test('20 gate "continue": A4 force-fires the source clean side with the held payload', { timeout: 60000 }, async () => {
  const h = harness({
    template: SELF_LOOP,
    script: { n_pol: (a) => blockingRevise(`/p/rev${a.ordinal}.md`) },
  });
  assert.equal(await h.scheduler.run(), 'done');
  assert.equal(h.callsFor('n_pol').length, 2, 'maxCycles 2 ⇒ two firings');
  const forced = h.tokenEvents().find((e) => e.forced === true);
  assert.deepEqual(forced.from, { node: 'n_pol', port: 'plan' }, 'the CLEAN side force-fires');
  assert.equal(forced.path, '/p/rev2.md', 'A4: same type ⇒ the held blocking payload is reused');
  assert.equal(h.scheduler.getState().endReached, true);
  const end = h.callsFor('n_end')[0];
  assert.equal(end.bindings.result.path, '/p/rev2.md');
  assert.deepEqual(end.bindings.result.meta, { issues: [{ severity: 'critical', title: 'boom' }] });
  assert.equal(end.bindings.result.forced, true);
});

test('20d 2.1: a rejected gate ask or an unrecognised answer FAILS the run — never a silent continue', { timeout: 60000 }, async () => {
  for (const onAsk of [async () => { throw new Error('ask failed'); }, async () => 'yes', async () => undefined, async () => 'Another']) {
    const h = harness({ template: SELF_LOOP, script: { n_pol: (a) => blockingRevise(`/p/rev${a.ordinal}.md`) }, onAsk });
    assert.equal(await h.scheduler.run(), 'error', String(onAsk));
    assert.equal(h.scheduler.getState().endReached, false, 'End was never reached');
  }
});

test('while a gate waits for its answer, a newer blocking review does not take its place: the answer goes to the findings the person saw', { timeout: 60000 }, async () => {
  const template = TPL(
    [N('n_task', 'task'), N('n_a', 'agent', 'maker'), N('n_b', 'agent', 'maker'), N('n_or', 'or', null, { arity: 2 }),
      N('n_work', 'agent', 'worker'), N('n_check', 'agent', 'checker'), N('n_end', 'end')],
    [W('w1', 'n_task.task', 'n_a.task'), W('w2', 'n_task.task', 'n_b.task'), W('w3', 'n_a.out', 'n_or.in1'), W('w4', 'n_b.out', 'n_or.in2'),
      W('w5', 'n_or.out', 'n_check.plan'), W('w6', 'n_task.task', 'n_work.plan'), W('w7', 'n_work.done', 'n_check.done'),
      W('w8', 'n_check.review', 'n_work.fix', { maxCycles: 1 }), W('w9', 'n_check.pass', 'n_end.result')],
  );
  const late = deferred(); const answer = deferred(); const seen = [];
  const review = (n) => ({ verdict: BLOCKING(`finding ${n}`), outputs: { review: { path: `/p/r${n}.md` } } });
  const h = harness({
    template,
    script: { n_a: () => md('/p/a.md'), n_b: () => late.promise, n_check: byOrdinal(review(1), review(2), { verdict: CLEAN }) },
    onAsk: (a) => { seen.push(a.issues[0].title); return answer.promise; },
  });
  const run = h.scheduler.run();
  await tick(); await tick();
  late.resolve(md('/p/b.md'));
  await tick(); await tick();
  assert.equal(h.callsFor('n_check').length, 2, 'the second review came while the gate waits');
  answer.resolve('another');
  assert.equal(await run, 'done');
  assert.deepEqual(seen, ['finding 1']);
  assert.equal(h.callsFor('n_work').at(-1).bindings.fix.path, '/p/r1.md');
});

const FANOUT = TPL(
  [N('n_task', 'task'), N('n_make', 'agent', 'maker'), N('n_split', 'agent', 'splitter'),
    N('n_work', 'agent', 'worker'), N('n_check', 'agent', 'checker'), N('n_end', 'end')],
  [W('w1', 'n_task.task', 'n_make.task'), W('w2', 'n_make.out', 'n_split.plan'),
    W('w3', 'n_make.out', 'n_work.plan'), W('w4', 'n_split.tasks', 'n_work.task'),
    W('w5', 'n_make.out', 'n_check.plan'), W('w6', 'n_work.done', 'n_check.done'),
    W('w7', 'n_check.review', 'n_work.fix', { maxCycles: 3 }), W('w8', 'n_check.pass', 'n_end.result')],
);

const PHASES = [
  { ordinal: 1, tasks: [
    { id: 'p1t1', title: 'One', file: 'tasks/p1-t1.md', path: '/p/tasks/p1-t1.md' },
    { id: 'p1t2', title: 'Two', file: 'tasks/p1-t2.md', path: '/p/tasks/p1-t2.md' },
  ] },
  { ordinal: 2, tasks: [{ id: 'p2t1', title: 'Three', file: 'tasks/p2-t1.md', path: '/p/tasks/p2-t1.md' }] },
];

const manifest = () => ({ outputs: { tasks: { path: '/p/decomposition.json' } } });

const compositeWorker = ({ phases = PHASES, onSlice = () => ({}) } = {}) => (args) => {
  if (args.composite === 'expand') return { phases };
  if (args.composite === 'phase') return {};
  if (args.composite === 'finish') return { outputs: {} };
  if (args.kind === 'task') return onSlice(args);
  return {};
};

test('23 composite: expand → phases → parallel slices with siblings → finish, ONE publish', async () => {
  const h = harness({
    template: FANOUT,
    script: {
      n_make: () => md('/p/plan.md'),
      n_split: manifest,
      n_work: compositeWorker(),
      n_check: () => ({ verdict: CLEAN }),
    },
  });
  assert.equal(await h.scheduler.run(), 'done');
  const c = h.callsFor('n_work');
  assert.deepEqual(
    c.map((x) => x.composite ? `${x.composite}${x.phase ? `:${x.phase}:${x.phaseStatus}` : ''}` : `slice:${x.slice.id}`),
    ['expand', 'phase:1:running', 'slice:p1t1', 'slice:p1t2', 'phase:1:done',
      'phase:2:running', 'slice:p2t1', 'phase:2:done', 'finish'],
  );
  const slice = c.find((x) => x.slice?.id === 'p1t1');
  assert.deepEqual(slice.slice, {
    id: 'p1t1', title: 'One', phase: 1, path: '/p/tasks/p1-t1.md', role: null, index: 0,
    siblings: [{ id: 'p1t2', title: 'Two', file: 'tasks/p1-t2.md' }],
  });
  assert.equal(slice.executionId, 'x:n_work:1:p1t1');
  assert.equal(slice.bindings.task.path, '/p/tasks/p1-t1.md', 'the expands input is rebound to the slice file');
  assert.deepEqual(c.find((x) => x.slice?.id === 'p2t1').slice.siblings, [], 'a solo task has no siblings');
  assert.equal(h.tokenEvents().filter((e) => e.from.node === 'n_work').length, 1, 'the node publishes ONCE');
});

const THREE_UP = [{ ordinal: 1, tasks: [
  { id: 'p1t1', title: 'One', file: 'tasks/p1-t1.md', path: '/p/tasks/p1-t1.md' },
  { id: 'p1t2', title: 'Two', file: 'tasks/p1-t2.md', path: '/p/tasks/p1-t2.md' },
  { id: 'p1t3', title: 'Three', file: 'tasks/p1-t3.md', path: '/p/tasks/p1-t3.md' },
] }];

test('24 sibling failure aborts phase-mates, never launches a queued slice, and fails the run', { timeout: 60000 }, async () => {
  let mateSignal = null;
  const h = harness({
    template: FANOUT,
    maxParallel: 2,
    script: {
      n_make: () => md('/p/plan.md'),
      n_split: manifest,
      n_work: compositeWorker({
        phases: THREE_UP,
        onSlice: (a) => {
          if (a.slice.id === 'p1t1') { mateSignal = a.signal; return new Promise(() => {}); }
          if (a.slice.id === 'p1t2') throw new Error('slice exploded');
          return {};
        },
      }),
    },
  });
  assert.equal(await h.scheduler.run(), 'error');
  assert.equal(mateSignal.aborted, true, 'the phase-mate was aborted');
  assert.equal(h.callsFor('n_work').some((x) => x.slice?.id === 'p1t3'), false,
    'the slice queued behind the semaphore never launches once its phase has failed');
  assert.equal(h.execEvents().some((e) => e.executionId === 'x:n_work:1:p1t3'), false, 'and gets no ledger row');
  assert.ok(h.callsFor('n_work').every((x) => x.composite !== 'finish'), 'finish never runs');
});

test('25 an empty decomposition downgrades to ONE ordinary execution with the port unbound', async () => {
  const h = harness({
    template: FANOUT,
    script: {
      n_make: () => md('/p/plan.md'),
      n_split: manifest,
      n_work: compositeWorker({ phases: [] }),
      n_check: () => ({ verdict: CLEAN }),
    },
  });
  assert.equal(await h.scheduler.run(), 'done');
  const c = h.callsFor('n_work');
  assert.equal(c.length, 2, 'the expand probe, then one ordinary execution');
  assert.equal(c[1].composite, undefined);
  assert.equal(c[1].bindings.task, undefined, 'the expands binding is stripped');
  assert.deepEqual(c[1].trigger.freshPorts, ['plan'], 'and so is its freshness (no slice directive)');
});

test('26 A3: a fresh loop token beats the expands port — the fix re-fire is one normal execution', async () => {
  const h = harness({
    template: FANOUT,
    script: {
      n_make: () => md('/p/plan.md'),
      n_split: manifest,
      n_work: compositeWorker(),
      n_check: byOrdinal({ verdict: BLOCKING(), outputs: { review: { path: '/p/r.md' } } }, { verdict: CLEAN }),
    },
  });
  assert.equal(await h.scheduler.run(), 'done');
  const second = h.callsFor('n_work').filter((x) => x.ordinal === 2);
  assert.equal(second.length, 1, 'ordinal 2 is a single plain call');
  assert.equal(second[0].composite, undefined);
  assert.deepEqual(second[0].trigger.freshPorts, ['fix']);
  assert.equal(second[0].bindings.task.path, '/p/decomposition.json', 'the latched manifest is still bound');
});

test('a finished slice is on record while its phase-mate still runs, so a crash does not make a resume run it again', async () => {
  const hold = deferred();
  const h = harness({
    template: FANOUT,
    script: {
      n_make: () => md('/p/plan.md'),
      n_split: manifest,
      n_work: compositeWorker({ onSlice: (a) => (a.slice.id === 'p1t1' ? hold.promise : {}) }),
      n_check: () => ({ verdict: CLEAN }),
    },
  });
  const run = h.scheduler.run();
  await tick(); await tick();
  const status = (id) => h.last().execs.find((e) => e.executionId === `x:n_work:1:${id}`)?.status;
  assert.deepEqual([status('p1t1'), status('p1t2')], ['start', 'done']);
  hold.resolve({});
  assert.equal(await run, 'done');
});

test('a node gated on await does not re-fire on a fresh payload from inside the loop', async () => {
  const template = TPL(
    [
      N('n_task', 'task'), N('n_build', 'agent', 'builder'), N('n_check', 'agent', 'checker'),
      N('n_gate', 'agent', 'gated'), N('n_or', 'or', undefined, { arity: 2 }), N('n_end', 'end'),
    ],
    [
      W('w1', 'n_task.task', 'n_build.task'),
      W('w2', 'n_task.task', 'n_gate.task'),
      W('w3', 'n_build.built', 'n_check.plan'),
      W('w4', 'n_check.pass', 'n_gate.await'),
      W('w5', 'n_build.built', 'n_gate.built'),
      W('w6', 'n_check.review', 'n_or.in1', { maxCycles: 4 }),
      W('w7', 'n_gate.report', 'n_or.in2', { maxCycles: 4 }),
      W('w8', 'n_or.out', 'n_build.fixes'),
      W('w9', 'n_gate.pass', 'n_end.result'),
    ],
  );
  const h = harness({
    template,
    script: {
      n_check: byOrdinal({ verdict: BLOCKING('audit') }, { verdict: CLEAN }),
      n_gate: byOrdinal({ verdict: BLOCKING('no renderer') }, { verdict: CLEAN }),
    },
  });
  await h.scheduler.run();

  const trace = h.calls.map((c) => `${c.nodeId}#${c.ordinal}`).join(' → ');
  assert.equal(h.maxInFlight(), 1, `nothing in this graph may overlap: ${trace}`);
  const gates = h.calls.filter((c) => c.nodeId === 'n_gate').length;
  const checks = h.calls.filter((c) => c.nodeId === 'n_check').length;
  assert.equal(checks, 3, trace);
  assert.equal(gates, 2, `one gate run per release, not one per fresh payload: ${trace}`);
  assert.match(trace, /n_gate#2 → n_end#1$/, trace);
});

const ROLE_TPL = TPL(
  [N('n_task', 'task'), N('n_make', 'agent', 'maker'), N('n_roles', 'agent', 'checker', { roleReview: true }),
    N('n_ref', 'agent', 'tightener', { awaitAll: true }), N('n_end', 'end')],
  [W('w1', 'n_task.task', 'n_make.task'), W('w4', 'n_make.out', 'n_roles.plan'),
    W('w17', 'n_roles.plan', 'n_ref.plan'), W('w18', 'n_roles.findings', 'n_ref.findings'),
    W('w5', 'n_ref.revise', 'n_roles.revise', { maxCycles: 2, onExhausted: 'clean' }), W('w6', 'n_ref.plan', 'n_end.result')],
);

const ROLE_PHASE = [{ ordinal: 1, tasks: [
  { id: 'role-ux', role: 'ux', title: 'UX', file: null, path: null },
  { id: 'role-qa', role: 'qa', title: 'QA', file: null, path: null },
] }];

const roleNode = ({ phases = () => ROLE_PHASE, onSlice = () => ({}) } = {}) => (args) => {
  if (args.composite === 'expand') return { phases: phases(args) };
  if (args.composite === 'phase') return {};
  if (args.composite === 'finish') {
    return { outputs: { findings: { path: `/p/f${args.ordinal}.md` }, plan: { path: (args.bindings.revise || args.bindings.plan).path } } };
  }
  if (args.kind === 'task') return onSlice(args);
  return {};
};
const refAt = (...blocking) => (a) => (blocking.includes(a.ordinal)
  ? { verdict: BLOCKING(), outputs: { revise: { path: `/p/v${a.ordinal + 1}.md` } } }
  : { verdict: CLEAN, outputs: { plan: { path: `/p/v${a.ordinal + 1}.md` } } });

test('R3 a spent onExhausted:\'clean\' wire force-fires the clean side with the open issues — no gate ask, no hold', async () => {
  const h = harness({
    template: ROLE_TPL,
    script: { n_make: () => md('/p/plan.md'), n_roles: roleNode(), n_ref: refAt(1, 2, 3) },
  });
  assert.equal(await h.scheduler.run(), 'done');
  assert.equal(h.callsFor('n_roles').filter((x) => x.composite === 'expand').length, 2, 'two rounds, never three');
  assert.equal(h.callsFor('n_ref').length, 2);
  assert.deepEqual(h.asks.filter((a) => a.kind === 'gate'), []);
  const forced = h.tokenEvents().find((e) => e.forced === true);
  assert.deepEqual(forced.from, { node: 'n_ref', port: 'plan' });
  assert.equal(forced.path, '/p/v3.md');
  const end = h.callsFor('n_end')[0];
  assert.equal(end.bindings.result.forced, true);
  assert.deepEqual(end.bindings.result.meta, { issues: [{ severity: 'critical', title: 'boom' }] });
  assert.equal(h.scheduler.getState().gate, null);
});

test('4.1: a failure waits for still-running siblings to settle (bounded) before the run resolves', { timeout: 60000 }, async () => {
  const PAR = TPL(
    [N('n_task', 'task'), N('n_a', 'agent', 'maker'), N('n_b', 'agent', 'maker'), N('n_end', 'end')],
    [W('w1', 'n_task.task', 'n_a.task'), W('w2', 'n_task.task', 'n_b.task'), W('w3', 'n_a.out', 'n_end.result')],
  );
  let bSettled = false;
  const h = harness({
    template: PAR,
    script: {
      n_a: () => new Promise((_r, rej) => setTimeout(() => rej(new Error('a failed')), 5)),
      n_b: (args) => new Promise((_r, rej) => args.signal.addEventListener('abort', () => setTimeout(() => {
        bSettled = true; rej(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      }, 60), { once: true })),
    },
  });
  assert.equal(await h.scheduler.run(), 'error');
  assert.equal(bSettled, true, 'the sibling finished its shutdown before the run resolved (teardown cannot race it)');
});

const STOPPING = (reason = 'the plan said stop') => ({ verdict: { ...BLOCKING(), stopped: { reason } } });

test('31 a stopped verdict beats blocking issues: no token, no fix cycle, no End; the run resolves "stopped"', async () => {
  const h = harness({
    template: LOOP_TPL,
    script: { n_make: () => md('/p/plan.md'), n_check: () => STOPPING('base check failed') },
  });
  assert.equal(await h.scheduler.run(), 'stopped');
  assert.equal(h.callsFor('n_work').length, 1, 'no fix cycle');
  assert.equal(h.callsFor('n_check').length, 1);
  assert.equal(h.tokenEvents().some((t) => t.nodeId === 'n_check'), false, 'no output token from the stopping node');
  assert.deepEqual(h.gates.filter((g) => g.state === 'held'), []);
  const st = h.scheduler.getState();
  assert.equal(st.endReached, false);
  assert.deepEqual(st.stopped, { nodeId: 'n_check', executionId: 'x:n_check:1', reason: 'base check failed' });
});

test('a run that goes on from any of its saved states ends as it would have ended: the rounds it has used, what a review left open, what came out', { timeout: 60000 }, async () => {
  const blocks = (a) => ({ verdict: BLOCKING(`round ${a.ordinal}`), outputs: { review: { path: `/p/r${a.ordinal}.md` } } });
  const RUNS = {
    'a loop that is passed on with its findings': { template: LOOP_TPL, script: { n_make: () => md('/p/plan.md'), n_check: blocks } },
    'one more round, then clean': { template: withMaxCycles(LOOP_TPL, 'w5', 2), script: { n_make: () => md('/p/plan.md'), n_check: byOrdinal(blocks({ ordinal: 1 }), blocks({ ordinal: 2 }), { verdict: CLEAN }) }, onAsk: async () => 'another' },
    'parallel tasks and a fix round': { template: FANOUT, script: { n_make: () => md('/p/plan.md'), n_split: manifest, n_work: compositeWorker(), n_check: byOrdinal(blocks({ ordinal: 1 }), { verdict: CLEAN }) } },
  };
  const noClock = (_key, value) => (_key === 'firedAt' ? undefined : value);
  const endOf = ({ scheduler }) => JSON.parse(JSON.stringify(scheduler.getState(), noClock));
  for (const [name, opts] of Object.entries(RUNS)) {
    const whole = harness(opts);
    assert.equal(await whole.scheduler.run(), 'done', name);
    const saved = whole.snapshots.map((s) => JSON.stringify(s));
    assert.ok(saved.length > 6, name);
    for (const [at, state] of saved.entries()) {
      const rest = harness(opts);
      rest.scheduler.reattach(JSON.parse(state));
      assert.equal(await rest.scheduler.run(), 'done', `${name}, state ${at}`);
      assert.deepEqual(endOf(rest), endOf(whole), `${name}, state ${at}`);
    }
  }
});
