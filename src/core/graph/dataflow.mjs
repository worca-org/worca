import { FLOW_KINDS, KEYED_KINDS, DEFAULT_MAX_CYCLES, AWAIT_PORT } from '../../shared/graph/constants.mjs';
import { classifyLoops } from '../../shared/graph/loops.mjs';
import { firedOutputs, resolveOrOutType } from '../../shared/graph/ports.mjs';
import { blockingIssues, hasBlocking, isStopped, normalizeSeverity } from '../../shared/graph/verdict.mjs';
import { roleReviewOf } from '../../shared/graph/role-review-step.mjs';
import { isAbort } from '../async-util.mjs';

const TERMINAL = new Set(['done', 'error', 'skipped']);
const AWAIT_ID = AWAIT_PORT.id;
export const QUIESCENCE_WARNING = 'finished at quiescence: End not reached';

export const quiescenceDeadEnd = (ids) =>
  `dead-ended output${ids.length === 1 ? '' : 's'}: ${ids.join(', ')}: fired with no wire`;

function defaultMaxParallel() {
  const n = Number(process.env.WORCA_MAX_PARALLEL);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 4;
}
function defaultMaxParallelScripts() {
  const n = Number(process.env.WORCA_MAX_PARALLEL_SCRIPTS);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 2;
}

const defaultAsk = async (ask) => (ask?.kind === 'gate' ? 'continue' : []);

export function sliceExecutionId(parentExecutionId, taskId) {
  return `${parentExecutionId}:${taskId}`;
}

function raceAbort(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

export function createScheduler(opts) {
  const {
    template,
    portsFn,
    execute,
    loops = classifyLoops(template, portsFn),
    onEvent = () => {},
    onSnapshot = () => {},
    onGate = () => {},
    onAsk = defaultAsk,
    maxParallel = defaultMaxParallel(),
    maxParallelScripts = defaultMaxParallelScripts(),
    log = () => {},
    onSliceSkip = () => {},
    sliceWorkKept = async () => true,
    settleGraceMs = 7000,
  } = opts || {};

  const nodes = Array.isArray(template?.nodes) ? template.nodes : [];
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const wires = (Array.isArray(template?.wires) ? template.wires : [])
    .filter((w) => nodeById.has(w?.from?.node) && nodeById.has(w?.to?.node));
  const wireById = new Map(wires.map((w) => [w.id, w]));
  const loopWireIds = new Set(loops?.loopWireIds || []);
  const loopInputs = new Set(loops?.loopInputs || []);
  const order = Array.isArray(loops?.launchOrder) && loops.launchOrder.length
    ? loops.launchOrder.filter((id) => nodeById.has(id))
    : nodes.map((n) => n.id);

  const wiredIn = new Map(nodes.map((n) => [n.id, new Map()]));
  const outWires = new Map();
  for (const w of wires) {
    wiredIn.get(w.to.node).set(w.to.port, w.id);
    const key = `${w.from.node}.${w.from.port}`;
    if (!outWires.has(key)) outWires.set(key, []);
    outWires.get(key).push(w);
  }

  let seq = 0;
  const tokens = new Map();
  const outputs = new Map();
  const consumed = new Map();
  const ordinals = new Map();
  const wireState = new Map();
  const deadEnds = new Set();
  const openIssues = new Map();
  const execs = new Map();
  const held = new Map();
  const outstanding = new Set();
  const running = new Map();
  const completions = [];
  const warnings = [];
  const scopeNotices = [];
  const controller = new AbortController();
  let ended = null;
  let stopped = null;
  let gate = null;
  let failure = null;
  let pauseRequested = false;
  let abortRequested = false;
  let settled = false;

  function initialAllowance(id) {
    const raw = Number(wireById.get(id)?.config?.maxCycles ?? DEFAULT_MAX_CYCLES);
    const maxCycles = Number.isFinite(raw) && raw >= 1 ? raw : DEFAULT_MAX_CYCLES;
    return maxCycles - 1;
  }

  for (const id of loopWireIds) {
    wireState.set(id, { deliveries: 0, allowance: initialAllowance(id) });
  }

  let signalled = false;
  let waiter = null;
  function wake() {
    signalled = true;
    if (waiter) { const w = waiter; waiter = null; w(); }
  }
  async function waitForChange() {
    if (signalled) { signalled = false; return; }
    await new Promise((res) => { waiter = res; });
    signalled = false;
  }

  const pools = {
    agent: { active: 0, max: maxParallel, queue: [] },
    script: { active: 0, max: maxParallelScripts, queue: [] },
  };
  const poolOf = (node) => (node.kind === 'script' ? 'script' : 'agent');
  function takeSlot(pool = 'agent') {
    const p = pools[pool];
    if (p.active < p.max) { p.active += 1; return Promise.resolve(); }
    return new Promise((resolve) => { p.queue.push(resolve); });
  }
  function freeSlot(pool = 'agent') {
    const p = pools[pool];
    const next = p.queue.shift();
    // Why: The waiter takes over this slot; lowering the count here would start more agents than the cap.
    if (next) { next(); return; }
    p.active -= 1;
    wake();
  }

  const portsOfNode = (node) => (typeof portsFn === 'function' ? portsFn(node) : null) || {};
  const isFlow = (node) => FLOW_KINDS.includes(node.kind);
  const isRoleReview = (node) => !isFlow(node) && roleReviewOf(node?.config) !== null;
  const spentOf = (nodeId) => consumed.get(nodeId) || new Map();

  const isLoopPort = (nodeId, port) => Boolean(port?.loop) || loopInputs.has(`${nodeId}.${port?.id}`);

  function makeToken({ type, path = null, value = null, meta = null, sourceExecutionId = null, forced = false }) {
    seq += 1;
    return { seq, type, path, value, meta, firedAt: Date.now(), sourceExecutionId, forced };
  }

  function payloadOf(token) {
    const out = { seq: token.seq, type: token.type };
    if (token.path != null) out.path = token.path;
    if (token.value != null) out.value = token.value;
    if (token.meta != null) out.meta = token.meta;
    if (token.forced) out.forced = true;
    return out;
  }

  function emitExec(node, entry, status, extra) {
    onEvent('exec', {
      nodeId: node.id,
      executionId: entry.executionId,
      kind: entry.kind,
      ordinal: entry.ordinal,
      status,
      agentKey: node.kind === 'agent' ? (node.key ?? null) : null,
      key: KEYED_KINDS.includes(node.kind) ? (node.key ?? null) : null,
      trigger: entry.trigger,
      ...(entry.kind === 'task'
        ? { phase: entry.phase, taskId: entry.taskId, title: entry.title, parentExecutionId: entry.parentExecutionId,
          taskIndex: entry.taskIndex, taskTotal: entry.taskTotal }
        : null),
      ...(extra || null),
    });
  }

  function emitToken(node, port, token) {
    onEvent('token', {
      seq: token.seq,
      from: { node: node.id, port: port.id },
      to: (outWires.get(`${node.id}.${port.id}`) || [])
        .map((w) => ({ node: w.to.node, port: w.to.port, wireId: w.id })),
      type: token.type,
      path: token.path,
      forced: token.forced,
      firedAt: token.firedAt,
      sourceExecutionId: token.sourceExecutionId,
    });
  }

  function bindFor(node) {
    const inputs = portsOfNode(node).inputs || [];
    const spent = spentOf(node.id);
    const present = [];
    for (const inp of inputs) {
      const token = tokens.get(`${node.id}.${inp.id}`);
      if (!token) continue;
      const prior = spent.get(inp.id);
      present.push({ port: inp.id, token, fresh: prior === undefined || token.seq > prior });
    }

    let bound = present;
    if (node.kind === 'or') {
      const freshest = present
        .filter((p) => p.fresh)
        .reduce((best, p) => (best && best.token.seq >= p.token.seq ? best : p), null);
      bound = freshest ? [freshest] : [];
    }

    const bindings = {};
    for (const p of bound) {
      if (p.port === AWAIT_ID) continue;
      bindings[p.port] = payloadOf(p.token);
    }
    const fresh = present.filter((p) => p.fresh);
    return {
      bindings,
      present,
      trigger: {
        wireIds: fresh.map((p) => wiredIn.get(node.id)?.get(p.port)).filter(Boolean),
        freshPorts: fresh.filter((p) => p.port !== AWAIT_ID).map((p) => p.port),
      },
    };
  }

  function commitBind(node, present) {
    let spent = consumed.get(node.id);
    if (!spent) { spent = new Map(); consumed.set(node.id, spent); }
    for (const p of present) spent.set(p.port, p.token.seq);
  }

  function startExecution(node) {
    const ordinal = (ordinals.get(node.id) || 0) + 1;
    const executionId = `x:${node.id}:${ordinal}`;
    const b = bindFor(node);
    ordinals.set(node.id, ordinal);
    commitBind(node, b.present);
    const entry = {
      executionId,
      nodeId: node.id,
      kind: 'cycle',
      ordinal,
      status: 'start',
      sessionId: null,
      bindings: b.bindings,
      trigger: b.trigger,
    };
    const expandsPort = expandsTrigger(node, b);
    if (expandsPort) entry.expandsPort = expandsPort;
    execs.set(executionId, entry);
    running.set(node.id, executionId);
    emitExec(node, entry, 'start');
    return { node, entry, args: argsFor(node, entry), composite: !!expandsPort || isRoleReview(node) };
  }

  function argsFor(node, entry) {
    return {
      node,
      executionId: entry.executionId,
      ordinal: entry.ordinal,
      bindings: entry.bindings,
      trigger: entry.trigger,
      signal: controller.signal,
    };
  }

  async function fireFlow(node) {
    const h = startExecution(node);
    let res = null;
    let err = null;
    try { res = await execute(h.args); } catch (e) { err = e; }
    settle(h, res, err);
  }

  function fireAgent(node) {
    const h = startExecution(node);
    if (!h.composite) pools[poolOf(node)].active += 1;
    let p;
    try { p = invoke(h); } catch (err) { p = Promise.reject(err); }
    Promise.resolve(p).then(
      (res) => { completions.push({ h, res, err: null }); wake(); },
      (err) => { completions.push({ h, res: null, err }); wake(); },
    );
  }

  function invoke(h) {
    return h.composite ? runComposite(h) : execute(h.args);
  }

  function expandsTrigger(node, b) {
    if (isFlow(node)) return null;
    const inputs = portsOfNode(node).inputs || [];
    const fresh = new Set(b.trigger.freshPorts || []);
    if (inputs.some((inp) => isLoopPort(node.id, inp) && fresh.has(inp.id))) return null;
    const port = inputs.find((inp) => inp?.expands && fresh.has(inp.id) && b.bindings[inp.id]);
    return port ? port.id : null;
  }

  async function runComposite(h) {
    const portId = h.entry.expandsPort ?? null;
    const expanded = await execute({ ...h.args, composite: 'expand', expandsPort: portId });
    if (expanded?.paused === true) return { paused: true };
    const phases = Array.isArray(expanded?.phases) ? expanded.phases : [];
    if (!phases.length) {
      return portId ? runUnexpanded(h, portId) : await execute({ ...h.args, composite: 'finish', expandsPort: null, phases });
    }

    const bail = (paused) => (paused || pauseRequested ? { paused: true } : { skipped: true });
    for (const ph of phases) {
      if (halted()) return bail(false);
      const { paused } = await runPhase(h, portId, ph);
      if (paused || halted()) return bail(paused);
    }
    return await execute({ ...h.args, composite: 'finish', expandsPort: portId, phases });
  }

  async function runUnexpanded(h, portId) {
    const { node, entry } = h;
    const wireId = wiredIn.get(node.id)?.get(portId);
    delete entry.bindings[portId];
    entry.trigger = {
      wireIds: (entry.trigger.wireIds || []).filter((w) => w !== wireId),
      freshPorts: (entry.trigger.freshPorts || []).filter((p) => p !== portId),
    };
    delete entry.expandsPort;
    // Why: settle() frees the slot of a plain execution only; a slot never freed can end the run too early.
    h.composite = false;
    await takeSlot('agent');
    h.args = argsFor(node, entry);
    return await execute(h.args);
  }

  async function runPhase(h, portId, ph) {
    const tasks = Array.isArray(ph.tasks) ? ph.tasks : [];
    const phaseAbort = new AbortController();
    let firstError = null;
    const opened = await execute({ ...h.args, composite: 'phase', phase: ph.ordinal, phaseStatus: 'running' });
    if (opened?.paused === true) return { paused: true };

    const results = await Promise.allSettled(tasks.map((task, index) =>
      runSlice(h, portId, ph, task, index, phaseAbort).catch((err) => {
        if (!firstError && !isAbort(err)) firstError = { task, err };
        throw err;
      })));

    if (firstError) {
      await execute({ ...h.args, composite: 'phase', phase: ph.ordinal, phaseStatus: 'error' });
      const label = firstError.task.title || firstError.task.id;
      throw new Error(
        `composite execution failed in phase ${ph.ordinal}: task "${label}": ` +
        `${firstError.err?.message || firstError.err}`,
      );
    }
    const paused = results.some((r) => r.status === 'fulfilled' && r.value?.paused === true);
    if (paused || halted()) return { paused };
    await execute({ ...h.args, composite: 'phase', phase: ph.ordinal, phaseStatus: 'done' });
    return { paused: false };
  }

  async function runSlice(h, portId, ph, task, index, phaseAbort) {
    const { node, entry } = h;
    const executionId = sliceExecutionId(entry.executionId, task.id);
    const prior = execs.get(executionId);
    if (portId && prior?.status === 'done' && task.digest && prior.digest === task.digest && await sliceWorkKept(prior)) {
      onSliceSkip({ nodeId: node.id, taskId: task.id, title: task.title ?? null, executionId });
      return {};
    }
    const signal = AbortSignal.any([controller.signal, phaseAbort.signal]);
    await takeSlot('agent');
    if (signal.aborted) { freeSlot('agent'); throw signal.reason; }
    const sub = {
      executionId,
      nodeId: node.id,
      kind: 'task',
      ordinal: entry.ordinal,
      status: 'start',
      sessionId: null,
      phase: ph.ordinal,
      taskId: task.id,
      title: task.title || task.id,
      parentExecutionId: entry.executionId,
      taskIndex: index + 1,
      taskTotal: (Array.isArray(ph.tasks) ? ph.tasks : []).length,
      digest: task.digest ?? null,
      bindings: portId
        ? { ...entry.bindings, [portId]: { seq: entry.bindings[portId]?.seq, type: 'md', path: task.path ?? null } }
        : { ...entry.bindings },
      trigger: entry.trigger,
    };
    execs.set(sub.executionId, sub);
    emitExec(node, sub, 'start');
    const args = {
      ...argsFor(node, sub),
      node: { ...node },
      signal,
      kind: 'task',
      parentExecutionId: sub.parentExecutionId,
      taskIndex: sub.taskIndex,
      taskTotal: sub.taskTotal,
      slice: {
        id: task.id,
        title: task.title ?? null,
        phase: ph.ordinal,
        path: task.path ?? null,
        role: task.role ?? null,
        index,
        siblings: (Array.isArray(ph.tasks) ? ph.tasks : [])
          .filter((t) => t.id !== task.id)
          .map((t) => ({ id: t.id, title: t.title ?? null, file: t.file ?? null })),
      },
    };
    try {
      const res = await raceAbort(execute(args), signal);
      if (res?.error) throw (res.error instanceof Error ? res.error : new Error(String(res.error)));
      sub.status = res?.paused === true ? 'paused' : 'done';
      if (res?.sessionId) sub.sessionId = res.sessionId;
      if (sub.status === 'done' && res && 'worktree' in res) sub.worktree = res.worktree;
      emitExec(node, sub, sub.status);
      // Why: Without this snapshot, a crash during the fan-out makes the resume run finished tasks again.
      if (sub.status === 'done') snap();
      return res;
    } catch (err) {
      sub.status = 'error';
      sub.error = String(err?.message || err);
      emitExec(node, sub, 'error', { error: sub.error });
      if (!isAbort(err)) phaseAbort.abort();
      throw err;
    } finally {
      freeSlot('agent');
    }
  }

  function settle(h, res, err) {
    running.delete(h.node.id);
    if (!isFlow(h.node) && !h.composite) freeSlot(poolOf(h.node));
    if (err || res?.error) failExecution(h, err || res.error);
    else if (res?.paused === true) pausedExecution(h);
    else if (res?.skipped === true) skippedExecution(h);
    else completeExecution(h, res || {});
  }

  function skippedExecution(h) {
    const { node, entry } = h;
    entry.status = 'skipped';
    emitExec(node, entry, 'skipped');
    snap();
  }

  function completeExecution(h, res) {
    const { node, entry } = h;
    entry.status = 'done';
    for (const w of Array.isArray(res?.warnings) ? res.warnings : []) {
      const text = String(w || '');
      if (!text) continue;
      warnings.push(text);
      log(text);
    }
    if (res?.scope && typeof res.scope === 'object') {
      scopeNotices.push(res.scope);
      if (res.scopeLine) log(String(res.scopeLine));
    }
    if (res?.sessionId) entry.sessionId = res.sessionId;
    emitExec(node, entry, 'done', {
      ...(node.kind === 'end' ? { result: boundResult(entry) } : null),
      ...(res?.verdict ? { verdict: { hasBlocking: hasBlocking(res.verdict), ...(res.verdict.missing ? { missing: true } : {}), ...(isStopped(res.verdict) ? { stopped: true } : {}) } } : null),
    });
    publish(node, entry, res);
    snap();
  }

  function failExecution(h, err) {
    const { node, entry } = h;
    entry.status = 'error';
    entry.error = String(err?.message || err);
    emitExec(node, entry, 'error', { error: entry.error });
    failure = err;
    controller.abort();
    snap();
  }

  function pausedExecution(h) {
    const { node, entry } = h;
    entry.status = 'paused';
    emitExec(node, entry, 'paused');
    pauseRequested = true;
    snap();
  }

  function boundResult(entry) {
    const bound = Object.values(entry.bindings)[0] || {};
    const result = { type: bound.type ?? 'void' };
    if (bound.path != null) result.path = bound.path;
    if (bound.value != null) result.value = bound.value;
    return result;
  }

  function publish(node, entry, res) {
    if (node.kind === 'end') {
      ended = {
        nodeId: node.id,
        executionId: entry.executionId,
        seq: Object.values(entry.bindings)[0]?.seq ?? null,
        result: boundResult(entry),
      };
      withdrawGates();
      return;
    }
    const verdict = res?.verdict ?? null;
    if (isStopped(verdict) && !abortRequested && !failure) {
      stopped = { nodeId: node.id, executionId: entry.executionId, reason: verdict.stopped.reason };
      withdrawGates();
      wake();
      return;
    }
    if (verdict && !hasBlocking(verdict)) openIssues.delete(node.id);
    for (const port of firedOutputs(portsOfNode(node).outputs || [], verdict)) {
      const token = makeToken({
        type: outTypeOf(node, port),
        ...payloadFor(node, port, entry, res),
        sourceExecutionId: entry.executionId,
      });
      emitToken(node, port, token);
      outputs.set(`${node.id}.${port.id}`, token);
      route(node, port, token, verdict, entry.executionId);
    }
  }

  const outTypeOf = (node, port) => (node.kind === 'or'
    ? (resolveOrOutType(template, portsFn, node.id) ?? port.type)
    : port.type);

  function payloadFor(node, port, entry, res) {
    if (node.kind === 'or') {
      const bound = Object.values(entry.bindings)[0] || {};
      return { path: bound.path ?? null, value: bound.value ?? null, meta: bound.meta ?? null, forced: !!bound.forced };
    }
    if (node.kind === 'and') return { path: null, value: null };
    const given = res?.outputs?.[port.id];
    if (given) return { path: given.path ?? null, value: given.value ?? null };
    return { path: null, value: null };
  }

  function route(node, port, token, verdict, executionId) {
    if (ended) return;
    const outs = outWires.get(`${node.id}.${port.id}`) || [];
    if (!outs.length) deadEnds.add(`${node.id}.${port.id}`);
    for (const w of outs) {
      const st = wireState.get(w.id);
      if (st) {
        if (st.deliveries >= st.allowance) {
          if (w.config?.onExhausted === 'clean') { exhaustClean(w, token, verdict, node, executionId); continue; }
          holdAt(w, token, verdict, node, executionId);
          continue;
        }
        st.deliveries += 1;
      }
      tokens.set(`${w.to.node}.${w.to.port}`, token);
    }
  }

  function syncGate() {
    const first = held.values().next().value || null;
    const w = first ? wireById.get(first.wireId) : null;
    const next = first && w
      ? { wireId: first.wireId, fromNode: w.from.node, toNode: w.to.node, askId: first.askId }
      : null;
    const changed = JSON.stringify(next ?? null) !== JSON.stringify(gate ?? null);
    gate = next;
    if (changed) onGate(gate ? { ...gate } : null);
  }

  function askGate(entry) {
    Promise.resolve(onAsk({
      id: entry.askId,
      kind: 'gate',
      wireId: entry.wireId,
      nodeId: entry.nodeId,
      executionId: entry.executionId,
      issues: entry.issues,
      deliveryNo: entry.deliveryNo,
      holdNo: entry.holdNo,
    })).then(
      (answer) => resolveGate(entry.wireId, answer),
      (err) => failGate(entry, err instanceof Error ? err : new Error(String(err))),
    );
  }

  function failGate(entry, err) {
    if (settled || failure) return;
    failure = err;
    log(`${entry.nodeId}: gate ask ${entry.askId} failed: ${err.message}`);
    controller.abort();
    wake();
  }

  function holdAt(wire, token, verdict, node, executionId) {
    // Why: Keep the first hold: replacing it would apply the answer to findings the person never saw.
    if (held.has(wire.id)) return;
    const st = wireState.get(wire.id);
    const deliveryNo = st.deliveries + 1;
    const holdNo = (st.holds = (st.holds || 0) + 1);
    const issues = blockingIssues(verdict);
    const askId = holdNo > 1
      ? `gate-${wire.id}-${deliveryNo}-h${holdNo}`
      : `gate-${wire.id}-${deliveryNo}`;
    const entry = { wireId: wire.id, nodeId: node.id, executionId, token, issues, askId, deliveryNo, holdNo };
    held.set(wire.id, entry);
    outstanding.add(wire.id);
    onEvent('gate', {
      wireId: wire.id, nodeId: node.id, executionId, issues, askId, deliveryNo, holdNo, status: 'held',
    });
    syncGate();
    askGate(entry);
  }

  function exhaustClean(wire, token, verdict, node, executionId) {
    const issues = blockingIssues(verdict);
    onEvent('gate', { wireId: wire.id, nodeId: node.id, executionId, issues, status: 'exhausted' });
    forceClean({ wireId: wire.id, nodeId: node.id, executionId, token, issues });
  }

  function resolveGate(wireId, answer) {
    if (settled) return;
    if (!outstanding.has(wireId)) return;
    outstanding.delete(wireId);
    const entry = held.get(wireId);
    held.delete(wireId);
    syncGate();
    if (!entry) return;
    if (answer !== 'another' && answer !== 'continue') {
      failGate(entry, new Error(`unrecognised gate answer ${JSON.stringify(answer ?? null)}; expected "another" or "continue"`));
      return;
    }
    const decision = answer;
    onEvent('gate', {
      wireId, nodeId: entry.nodeId, executionId: entry.executionId,
      issues: entry.issues, askId: entry.askId,
      deliveryNo: entry.deliveryNo, holdNo: entry.holdNo, status: decision,
    });
    if (decision === 'another') {
      const st = wireState.get(wireId);
      st.allowance += 1;
      st.deliveries += 1;
      const w = wireById.get(wireId);
      tokens.set(`${w.to.node}.${w.to.port}`, entry.token);
    } else {
      forceClean(entry);
    }
    snap();
    wake();
  }

  function forceClean(entry) {
    const node = nodeById.get(entry.nodeId);
    if (!node) return;
    const issues = entry.issues || [];
    openIssues.set(node.id, {
      nodeId: node.id, wireId: entry.wireId, executionId: entry.executionId, count: issues.length,
      critical: issues.filter((i) => normalizeSeverity(i?.severity) === 'critical').length,
      major: issues.filter((i) => normalizeSeverity(i?.severity) === 'major').length,
      titles: issues.map((i) => String(i?.title || '')).slice(0, 20),
    });
    for (const port of (portsOfNode(node).outputs || []).filter((o) => o.when === 'clean')) {
      const latched = outputs.get(`${node.id}.${port.id}`);
      const payload = port.type === entry.token.type
        ? { path: entry.token.path ?? null, value: entry.token.value ?? null }
        : latched
          ? { path: latched.path ?? null, value: latched.value ?? null }
          : { path: null, value: null };
      const token = makeToken({
        type: port.type,
        ...payload,
        meta: { issues: entry.issues },
        sourceExecutionId: entry.executionId,
        forced: true,
      });
      emitToken(node, port, token);
      outputs.set(`${node.id}.${port.id}`, token);
      route(node, port, token, null, entry.executionId);
    }
  }

  function withdrawGates() {
    held.clear();
    outstanding.clear();
    syncGate();
  }

  function snapshotObject() {
    // Why: Several wires can hold at once; a hold left out here is never asked again after a resume.
    const gates = [...held.values()].map((g) => ({
      wireId: g.wireId, nodeId: g.nodeId, executionId: g.executionId,
      token: g.token, issues: g.issues, askId: g.askId,
      deliveryNo: g.deliveryNo, holdNo: g.holdNo,
    }));
    const asks = gates.map((g) => ({
      id: g.askId, kind: 'gate', wireId: g.wireId, nodeId: g.nodeId,
      executionId: g.executionId, issues: g.issues,
      deliveryNo: g.deliveryNo, holdNo: g.holdNo,
    }));
    return {
      version: 2,
      seq,
      graph: template,
      tokens: Object.fromEntries(tokens),
      outputs: Object.fromEntries(outputs),
      consumed: Object.fromEntries([...consumed].map(([id, m]) => [id, Object.fromEntries(m)])),
      ordinals: Object.fromEntries(ordinals),
      wires: Object.fromEntries([...wireState].map(([id, st]) => [id, { ...st }])),
      deadEnds: [...deadEnds].sort(),
      ...(openIssues.size ? { openIssues: [...openIssues.values()].map((o) => ({ ...o, titles: [...o.titles] })) } : {}),
      ended: ended ? { ...ended, result: { ...ended.result } } : null,
      stopped: stopped ? { ...stopped } : null,
      execs: [...execs.values()].map((e) => ({ ...e })),
      gates,
      asks,
      gate: gates[0] || null,
      ask: asks[0] || null,
    };
  }

  const snap = () => onSnapshot(snapshotObject());

  function restore(s) {
    if (!s) return;
    seq = s.seq ?? 0;
    for (const [k, v] of Object.entries(s.tokens || {})) tokens.set(k, v);
    for (const [k, v] of Object.entries(s.outputs || {})) outputs.set(k, v);
    for (const [id, m] of Object.entries(s.consumed || {})) consumed.set(id, new Map(Object.entries(m)));
    for (const [id, n] of Object.entries(s.ordinals || {})) ordinals.set(id, n);
    for (const [id, st] of Object.entries(s.wires || {})) wireState.set(id, { ...st });
    for (const id of s.deadEnds || []) deadEnds.add(id);
    for (const o of Array.isArray(s.openIssues) ? s.openIssues : []) if (o?.nodeId) openIssues.set(o.nodeId, { ...o });
    for (const e of s.execs || []) execs.set(e.executionId, { ...e });
    ended = s.ended ? { ...s.ended, result: { ...s.ended.result } } : null;
    stopped = s.stopped && typeof s.stopped.reason === 'string' ? { ...s.stopped } : null;
    // Why: A run paused by an older Worca has only `gate`; ignoring it loses the open question on resume.
    const gates = Array.isArray(s.gates) ? s.gates : (s.gate ? [s.gate] : []);
    if (!ended && !stopped) for (const g of gates) held.set(g.wireId, { ...g });
  }

  function reattach(snapshot) {
    restore(snapshot);
    for (const entry of [...execs.values()]) {
      if (TERMINAL.has(entry.status)) continue;
      if (entry.kind === 'task') continue;
      const node = nodeById.get(entry.nodeId);
      if (!node) continue;
      running.set(node.id, entry.executionId);
      const h = { node, entry, args: argsFor(node, entry), composite: !!entry.expandsPort || isRoleReview(node) };
      if (!isFlow(node) && !h.composite) pools[poolOf(node)].active += 1;
      let p;
      try { p = invoke(h); } catch (err) { p = Promise.reject(err); }
      Promise.resolve(p).then(
        (res) => { completions.push({ h, res, err: null }); wake(); },
        (err) => { completions.push({ h, res: null, err }); wake(); },
      );
    }
    for (const entry of [...held.values()]) {
      if (outstanding.has(entry.wireId)) continue;
      outstanding.add(entry.wireId);
      askGate(entry);
    }
    syncGate();
  }

  const gateHeldSaid = new Set();
  function noteGateHold(nodeId) {
    if (gateHeldSaid.has(nodeId)) return;
    gateHeldSaid.add(nodeId);
    log(`${nodeId}: a fresh input arrived but its \`await\` gate has not re-opened, `
      + 'so it keeps its previous output instead of re-running. Wire the gate from inside '
      + 'the loop if it should re-run on every cycle.');
  }

  function isReady(node) {
    const inputs = portsOfNode(node).inputs || [];
    const wired = wiredIn.get(node.id) || new Map();
    const spent = spentOf(node.id);
    const everRan = (ordinals.get(node.id) || 0) > 0;
    const awaitAll = node.config?.awaitAll === true;
    const isFresh = (port) => {
      const token = tokens.get(`${node.id}.${port}`);
      if (!token) return false;
      const prior = spent.get(port);
      return prior === undefined || token.seq > prior;
    };

    if (isFlow(node)) {
      switch (node.kind) {
        case 'task':
          return !everRan;
        case 'end':
        case 'and':
        case 'combine':
          return inputs.length > 0 && inputs.every((inp) => isFresh(inp.id));
        case 'or':
          return inputs.some((inp) => isFresh(inp.id));
        default:
          return false;
      }
    }

    if (!everRan) {
      for (const inp of inputs) {
        if (!wired.has(inp.id)) {
          if (inp.required && !isLoopPort(node.id, inp)) return false;
          continue;
        }
        if (isLoopPort(node.id, inp)) continue;
        if (!tokens.get(`${node.id}.${inp.id}`)) return false;
      }
      return true;
    }

    if (wired.has(AWAIT_ID) && !isFresh(AWAIT_ID)) {
      const viaLoop = inputs.some((inp) => isLoopPort(node.id, inp) && isFresh(inp.id));
      if (!viaLoop && everRan && inputs.some((inp) => inp.id !== AWAIT_ID && isFresh(inp.id))) {
        noteGateHold(node.id);
      }
      return viaLoop;
    }
    if (!awaitAll) return inputs.some((inp) => isFresh(inp.id));

    // Why: awaitAll must not wait for loop or extra inputs: fix rounds would never run and the run would end.
    if (inputs.some((inp) => isLoopPort(node.id, inp) && isFresh(inp.id))) return true;
    let barrier = false;
    for (const inp of inputs) {
      if (!wired.has(inp.id) || isLoopPort(node.id, inp) || inp.extra === true) continue;
      barrier = true;
      if (!isFresh(inp.id)) return false;
    }
    return barrier;
  }

  const halted = () => Boolean(ended) || Boolean(stopped) || Boolean(failure) || pauseRequested || abortRequested;

  async function drainPasses() {
    for (;;) {
      let fired = false;
      for (const nodeId of order) {
        // Why: A flow card can end or stop the run mid-pass; without this, agents still start afterwards.
        if (halted()) return;
        const node = nodeById.get(nodeId);
        if (!node || running.has(nodeId) || !isReady(node)) continue;
        if (isFlow(node)) { await fireFlow(node); fired = true; continue; }
        const pool = pools[poolOf(node)];
        if (pool.active >= pool.max) continue;
        fireAgent(node);
        fired = true;
      }
      if (!fired) return;
    }
  }

  function finish(result) {
    settled = true;
    if (result === 'error') controller.abort();
    if (result === 'done' && !ended) {
      warnings.push(QUIESCENCE_WARNING);
      log(QUIESCENCE_WARNING);
      if (deadEnds.size) {
        const detail = quiescenceDeadEnd([...deadEnds].sort());
        warnings.push(detail);
        log(detail);
      }
    }
    snap();
    return result;
  }

  // Why: Without this wait, running agents still write while the harness commits and removes their checkout.
  async function settleRunning() {
    controller.abort();
    const until = Date.now() + settleGraceMs;
    for (;;) {
      while (completions.length) { const c = completions.shift(); settle(c.h, c.res, c.err); }
      if (running.size === 0) return;
      const left = until - Date.now();
      if (left <= 0) return;
      let timer;
      await Promise.race([waitForChange(), new Promise((r) => { timer = setTimeout(r, left); })]);
      clearTimeout(timer);
    }
  }

  async function run() {
    for (;;) {
      while (completions.length) {
        const c = completions.shift();
        settle(c.h, c.res, c.err);
      }
      if (failure || abortRequested) { await settleRunning(); return finish('error'); }
      if (stopped) { await settleRunning(); return finish('stopped'); }
      if (!halted()) await drainPasses();
      if (failure || abortRequested) { await settleRunning(); return finish('error'); }
      if (completions.length || signalled) { signalled = false; continue; }
      if (running.size === 0) {
        if (ended) return finish('done');
        if (pauseRequested) return finish('paused');
        if (held.size === 0 && outstanding.size === 0) return finish('done');
      }
      await waitForChange();
    }
  }

  return {
    run,
    reattach,
    pause() { pauseRequested = true; wake(); },
    abort() { abortRequested = true; controller.abort(); wake(); },
    getState() {
      return {
        active: [...running].map(([nodeId, executionId]) => ({ nodeId, executionId })),
        executions: [...execs.values()].map((e) => ({ ...e })),
        tokens: Object.fromEntries([...outputs].map(([k, t]) => [
          k, { seq: t.seq, type: t.type, path: t.path ?? null, firedAt: t.firedAt },
        ])),
        wireDeliveries: Object.fromEntries([...wireState].map(([id, st]) => [id, st.deliveries])),
        ended: ended ? { ...ended, result: { ...ended.result } } : null,
        stopped: stopped ? { ...stopped } : null,
        endReached: Boolean(ended),
        result: ended ? { ...ended.result } : null,
        warnings: [...warnings],
        scopeNotices: scopeNotices.map((n) => ({ ...n, notable: Array.isArray(n.notable) ? n.notable.map((p) => ({ ...p })) : [] })),
        openIssues: [...openIssues.values()].map((o) => ({ ...o, titles: [...(o.titles || [])] })),
        gate: gate ? { ...gate } : null,
        settled,
      };
    },
    get settled() { return settled; },
  };
}
