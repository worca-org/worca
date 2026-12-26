import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { splitCarried } from '../../src/core/session-cost.mjs';
import { sessionAuditLine } from '../../src/core/session-trace.mjs';
import { createOrchestrator } from '../../src/core/orchestrator.mjs';
import { readPipelineForResume } from '../../src/core/artifacts.mjs';
import { getDb } from '../../src/core/db.mjs';
import { _testing as mockT } from '../../src/core/engines/mock-session.mjs';
import { gitDir } from './git-dir.mjs';
import { tmpDir } from './tmp.mjs';

export const SID = 's_aaaaaaaa';

export function spec(members = ['n_a', 'n_b'], settings = {}) {
  return { sid: SID, members: [...members], closure: [...members], flows: [], internalWires: [], entryWires: [], exitWires: [],
    crossingLoops: [], settings: { label: 'One session', mode: 'subagents', hostModel: null, hostEffort: null, ...settings } };
}

export function decisions(mode = 'subagents', over = {}) {
  const reason = mode === 'separate' ? 'the Labs flag sessionGroups is off' : 'ok';
  return new Map([[SID, { mode, requested: 'subagents', reason, firstMemberModel: null, ...over }]]);
}

const NO_CHECKS = () => ({ ok: true, checks: [] });

export function fakePort(over = {}) {
  const totals = new Map();
  const port = {
    runId: 'p_test', pipelineDir: tmpDir('sess-host-'), engine: 'claude', mock: true,
    records: [], booked: [], stamped: [], logs: [], audits: [], queued: [], seeded: [], summary: null,
    bookTurn(b) {
      port.booked.push(b);
      const none = { deltaUsd: null, memberUsd: null, hostOverheadUsd: null, costSource: 'none', hostPriced: false, overridden: false, carried: null, reconcile: NO_CHECKS() };
      if (over.engineCost === false) return none;
      if (Number.isFinite(b.cutEstimateUsd)) return { ...none, memberUsd: b.cutEstimateUsd, costSource: 'estimate' };
      if (Object.hasOwn(b, 'turnUsd')) {
        if (!Number.isFinite(b.turnUsd)) return none;
        return { ...none, deltaUsd: b.turnUsd, memberUsd: b.turnUsd, hostOverheadUsd: 0, costSource: 'harness' };
      }
      if (!Number.isFinite(b.cumulativeUsd)) return none;
      const prev = totals.get(b.hostSessionId) ?? 0;
      const deltaUsd = Math.max(0, b.cumulativeUsd - prev);
      totals.set(b.hostSessionId, b.cumulativeUsd);
      let rest = deltaUsd;
      const parts = (b.carried ? (b.carried.parts || [b.carried]) : []).map((p) => {
        const { carriedUsd, restUsd } = splitCarried({ deltaUsd: rest, cutUsd: p.cutListUsd ?? p.cutUsd });
        rest = restUsd;
        return { turnId: p.turnId ?? null, executionId: p.executionId ?? null, usd: carriedUsd };
      });
      return { deltaUsd, memberUsd: rest, hostOverheadUsd: 0, costSource: 'harness', hostPriced: true, overridden: false,
        carried: b.carried ? { usd: parts.reduce((a, p) => a + p.usd, 0), parts } : null, reconcile: NO_CHECKS() };
    },
    onRecord(sid, rec, summary) {
      port.records.push(rec);
      port.summary = summary;
      const line = sessionAuditLine(rec, summary);
      if (line != null) port.audits.push(line);
    },
    stampRow(stepKey, ref) { port.stamped.push({ stepKey, ref }); },
    remainingBudgetUsd: () => null,
    checkCostLimits: () => {},
    seedBaseline(hostSessionId, usd) { port.seeded.push([hostSessionId, usd]); },
    onQueue(executionId, queued) { port.queued.push([executionId, queued]); },
    log(level, text, attr) { port.logs.push({ level, text, attr }); },
  };
  for (const [k, v] of Object.entries(over)) if (k !== 'engineCost') port[k] = v;
  return port;
}

export function memberOpts({ signal = new AbortController().signal, events = [] } = {}) {
  return { cwd: tmpdir(), systemPrompt: 'SYS', prompt: 'TASK', allowedTools: ['Read'], signal, onEvent: (e) => events.push(e), mock: true, engine: 'claude' };
}

export function mockMember(executionId, events = [], over = {}) {
  void executionId;
  const dir = tmpDir('turn-');
  return { cwd: dir, systemPrompt: 'SYS\nMOCK_ROLE: generic-producer', prompt: `TASK\nMOCK_OUT: ${join(dir, 'out.md')}`, allowedTools: ['Read'],
    signal: new AbortController().signal, onEvent: (e) => events.push(e), mock: true, engine: 'claude', model: 'claude-opus-5-5', effort: 'high', ...over };
}

export const member = (nodeId, n = 1) => ({ nodeId, executionId: `x:${nodeId}:${n}`, ordinal: n, label: `${nodeId} · cycle ${n}`, model: null, effort: null, fanOut: false });

export function okFrames({ agentType, hostSessionId = 'H1', callId = 'T1', model = 'claude-haiku-4-5', cumulativeUsd = 0.42, subtype = 'success' } = {}) {
  return [
    { type: 'system', subtype: 'init', session_id: hostSessionId, model },
    { type: 'assistant', message: { id: `${callId}h1`, usage: { input_tokens: 900, output_tokens: 30, cache_read_input_tokens: 100 },
      content: [{ type: 'tool_use', id: callId, name: 'Agent', input: { subagent_type: agentType, description: 'Step', prompt: 'Begin your step.' } }] } },
    { type: 'assistant', parent_tool_use_id: callId, message: { id: `${callId}c1`, content: [{ type: 'text', text: 'member at work' }], usage: { input_tokens: 5000, output_tokens: 700 } } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: callId, content: [{ type: 'text', text: 'REPORT' }] }] },
      tool_use_result: { usage: { input_tokens: 5000, output_tokens: 700 }, resolvedModel: 'claude-opus-5-5', totalDurationMs: 61000, totalTokens: 5700, agentId: `ag-${callId}` } },
    { type: 'assistant', message: { id: `${callId}h2`, usage: { input_tokens: 950, output_tokens: 2 }, content: [{ type: 'text', text: 'DONE' }] } },
    { type: 'result', subtype, is_error: subtype !== 'success', session_id: hostSessionId, total_cost_usd: cumulativeUsd, num_turns: 3, usage: { input_tokens: 1850 } },
  ];
}

export function framesTransport(frames, { fail = () => null, race = false } = {}) {
  const calls = [];
  const transport = async (hostOpts) => {
    const i = calls.length;
    calls.push(hostOpts);
    for (const raw of frames(hostOpts, i)) {
      if (!race && hostOpts.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      hostOpts.onEvent?.(raw.type === 'hook-event' || raw.type === 'log' ? raw : { type: raw.type, raw });
    }
    if (!race && hostOpts.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const err = fail(i);
    if (err) throw err;
    return { text: 'DONE', exitCode: 0 };
  };
  return { transport, calls };
}

export function gatedTransport() {
  const calls = [];
  let hosts = 0;
  const transport = (hostOpts) => new Promise((resolve, reject) => { calls.push({ hostOpts, resolve, reject }); });
  function ok(i, over = {}) {
    const { hostOpts, resolve } = calls[i];
    const agentType = /subagent_type "([^"]+)"/.exec(String(hostOpts.prompt))?.[1] ?? null;
    const hostSessionId = hostOpts.resumeSessionId || `H${++hosts}`;
    for (const raw of okFrames({ agentType, hostSessionId, callId: `T${i + 1}`, ...over })) hostOpts.onEvent?.({ type: raw.type, raw });
    resolve({ text: 'DONE', exitCode: 0 });
  }
  const fail = (i, err) => calls[i].reject(err);
  return { transport, calls, ok, fail };
}

function hangFirstDispatch(nodeId, spendBeforeHang, onBound) {
  const prefix = `worca-x-${nodeId}-1-a1`;
  const prev = { behave: mockT.behave, onMemberStart: mockT.onMemberStart, spendBeforeHang: mockT.spendBeforeHang };
  let hung = false;
  mockT.spendBeforeHang = Number.isFinite(spendBeforeHang) ? spendBeforeHang : null;
  mockT.behave = (a) => {
    if (!hung && a.agentType === prefix) { hung = true; return 'hang'; }
    return prev.behave?.(a) ?? null;
  };
  mockT.onMemberStart = (a) => {
    prev.onMemberStart?.(a);
    if (a.agentType === prefix) onBound(mockT.seen.at(-1));
  };
  return () => { mockT.behave = prev.behave; mockT.onMemberStart = prev.onMemberStart; mockT.spendBeforeHang = prev.spendBeforeHang; };
}

export async function pauseMidTurn({ workflowId, nodeId, spendBeforeHang = null }) {
  let orch = null;
  const undo = hangFirstDispatch(nodeId, spendBeforeHang, () => { queueMicrotask(() => orch.pause()); });
  try {
    orch = createOrchestrator({ projectDir: gitDir(`pause-${nodeId}`), workflowId, prompt: 'demo', auto: true, claude: { mock: true } });
    const res = await orch.run();
    if (res.status !== 'paused') throw new Error(`pauseMidTurn: the run ended ${res.status}${res.error ? ` (${res.error})` : ''}, not paused`);
    return { orch, id: orch.getState().id };
  } finally { undo(); }
}

export async function crashMidTurn({ workflowId, nodeId }) {
  let bound;
  const atBind = new Promise((resolve) => { bound = resolve; });
  const undo = hangFirstDispatch(nodeId, null, (seen) => bound(seen));
  let orch;
  try {
    orch = createOrchestrator({ projectDir: gitDir(`crash-${nodeId}`), workflowId, prompt: 'demo', auto: true, claude: { mock: true } });
    orch.run().catch(() => {});
    const seen = await atBind;
    const id = orch.getState().id;
    // Why: Else the hung first run may still write its old state over the row that the resumed run works on.
    orch._persist = async () => {};
    orch._stopHeartbeat();
    const db = getDb();
    db.prepare("UPDATE pipelines SET status = 'interrupted', heartbeat_at = ? WHERE id = ?").run(new Date(Date.now() - 300_000).toISOString(), id);
    db.prepare("UPDATE pipeline_steps SET status = 'running' WHERE pipeline_id = ? AND key = ?").run(id, `x:${nodeId}:1`);
    if (!readPipelineForResume(id)) throw new Error('crashMidTurn: the row is not resumable');
    return { id, orch, hostSessionId: seen.hostSessionId };
  } finally { undo(); }
}
