import { requireJobModel } from '../../src/core/model-roles.mjs';
import { listModels } from '../../src/core/config.mjs';
import { createAgentGen, resolveAgentGenModel } from '../../src/core/agent-gen.mjs';
import { createBench } from '../../src/core/script-bench.mjs';
import { errText } from '../../src/shared/error-text.mjs';

export function createAgentJobs(ctx) {
const AGENTGEN_EVENT_NAMES = ['agentgen-progress', 'agentgen-done', 'agentgen-error'];
const SCRIPTBENCH_EVENT_NAMES = ['scriptbench-line', 'scriptbench-done', 'scriptbench-error'];
const MAX_BENCH_ENTRIES = 8;
const MAX_AGENTGEN_ENTRIES = 8;
const MAX_BUFFER = 5000;

function wireAgentGen(entry) {
  const { genId, orch } = entry;

  const record = (event) => {
    const tagged = { ...event, genId };
    entry.events.push(tagged);
    if (entry.events.length > MAX_BUFFER) entry.events.splice(0, entry.events.length - MAX_BUFFER);
    ctx.broadcast(tagged);
    return tagged;
  };

  for (const name of AGENTGEN_EVENT_NAMES) {
    ctx.subscribe(orch, name, (payload) => {
      const event = { type: name, ...(payload && typeof payload === 'object' ? payload : { value: payload }) };
      if (name === 'agentgen-progress') entry.status = 'running';
      else if (name === 'agentgen-done') entry.status = 'done';
      else if (name === 'agentgen-error') entry.status = 'error';
      record(event);
    });
  }
}

function wireScriptBench(entry) {
  const { benchId, orch } = entry;

  // Why: Not events.length: the buffer is cut at MAX_BUFFER, and the page drops a frame whose seq repeats.
  const record = (event) => {
    entry.seq = (entry.seq || 0) + 1;
    const tagged = { ...event, benchId, seq: entry.seq };
    entry.events.push(tagged);
    if (entry.events.length > MAX_BUFFER) entry.events.splice(0, entry.events.length - MAX_BUFFER);
    ctx.broadcast(tagged);
    return tagged;
  };

  for (const name of SCRIPTBENCH_EVENT_NAMES) {
    ctx.subscribe(orch, name, (payload) => {
      const event = { type: name, ...(payload && typeof payload === 'object' ? payload : { value: payload }) };
      if (name === 'scriptbench-line') { if (entry.status === 'running' || entry.status === 'created') entry.status = 'running'; }
      else if (name === 'scriptbench-done') {
        if (entry.status !== 'stopped') entry.status = 'done';
        entry.result = (payload && payload.result) || null;
      } else if (name === 'scriptbench-error') entry.status = 'error';
      record(event);
    });
  }
}

function agentErrorStatus(code) {
  if (code === 'NOT_FOUND') return 404;
  if (code === 'BAD_REQUEST') return 400;
  if (code === 'PLUGIN') return 400;
  if (code === 'ASK_FORM') return 422;
  if (code === 'BUILTIN' || code === 'DUPLICATE' || code === 'REFERENCED' || code === 'JSON_UNREADABLE') return 409;
  return 500;
}

async function startAgentGen(input) {
  const job = await requireJobModel('agentGen');
  const pick = resolveAgentGenModel({ model: job.model, effort: job.effort ?? null }, await listModels(''));
  const stale = job.stale || pick.stale; if (stale) console.warn(`[worca] agentGenModel ${JSON.stringify(stale)} is no longer in the catalog; agent generation uses ${pick.model || 'the CLI default'}`);
  const orch = createAgentGen({
    ...input,
    claude: {
      permissionMode: 'acceptEdits', mock: ctx.serverMockMode(),
      ...(pick.model ? { model: pick.model, ...(pick.effort ? { effort: pick.effort } : {}) } : {}),
    },
  });
  const genId = orch.getState().genId;
  const entry = {
    id: genId, genId, orch, kind: 'agentgen', projectDir: null,
    title: `agent: ${input.name}`, status: 'running',
    startedAt: new Date().toISOString(), events: [], pendingQuestion: null,
  };
  ctx.runs.set(genId, entry);
  const gens = [...ctx.runs.values()].filter((e) => e.kind === 'agentgen');
  for (const old of gens.slice(0, Math.max(0, gens.length - MAX_AGENTGEN_ENTRIES))) if (old.settled) ctx.runs.delete(old.id);
  wireAgentGen(entry);

  Promise.resolve()
    .then(() => orch.run())
    .catch((err) => {
      const event = { genId, type: 'agentgen-error', message: errText(err) };
      entry.status = 'error';
      entry.events.push(event);
      ctx.broadcast(event);
    })
    .finally(() => { entry.settled = true; });

  return genId;
}

function startScriptBench(request) {
  const orch = createBench(request);
  const benchId = orch.id;
  const entry = {
    id: benchId, benchId, orch, kind: 'scriptbench', projectDir: null,
    title: `bench: ${request.key}`, status: 'running',
    startedAt: new Date().toISOString(), events: [], pendingQuestion: null, result: null, seq: 0,
  };
  ctx.runs.set(benchId, entry);
  const benches = [...ctx.runs.values()].filter((e) => e.kind === 'scriptbench');
  for (const old of benches.slice(0, Math.max(0, benches.length - MAX_BENCH_ENTRIES))) {
    if (old.status !== 'running') ctx.runs.delete(old.id);
  }
  wireScriptBench(entry);

  Promise.resolve()
    .then(() => orch.run())
    .catch((err) => {
      entry.seq = (entry.seq || 0) + 1;
      const event = { benchId, seq: entry.seq, type: 'scriptbench-error', message: errText(err), code: null };
      entry.status = 'error';
      entry.events.push(event);
      ctx.broadcast(event);
    })
    .finally(() => { entry.settled = true; });

  return benchId;
}

return { MAX_BUFFER, wireAgentGen, wireScriptBench, agentErrorStatus, startAgentGen, startScriptBench };
}
