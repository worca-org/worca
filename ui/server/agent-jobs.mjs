// ui/server/agent-jobs.mjs — the two short jobs that are no run: an agent draft (New agent) and a script's test bench.
// Each has an entry with a ring buffer, so a socket that connects late can replay it.
import { requireJobModel } from '../../src/core/model-roles.mjs';
import { listModels } from '../../src/core/config.mjs';
import { createAgentGen, resolveAgentGenModel } from '../../src/core/agent-gen.mjs';
import { createBench } from '../../src/core/script-bench.mjs';
import { errText } from '../../src/shared/error-text.mjs';

export function createAgentJobs(ctx) {
// The agentgen-* WS family (Agent Platform, Phase 2): a NEW family in the SAME
// runs Map. createAgentGen emits many agentgen-progress then exactly one terminal
// agentgen-done OR agentgen-error. (The scan-* family is gone: dev made a
// workspace scan an ordinary pipeline run, so it rides the run events above.)
const AGENTGEN_EVENT_NAMES = ['agentgen-progress', 'agentgen-done', 'agentgen-error'];
// The scriptbench-* family (Scripts workbench §4.1): one more family in the same
// runs Map. createBench emits many scriptbench-line then exactly one terminal
// scriptbench-done OR scriptbench-error. A bench is NOT a run: no DB row, no
// History entry, no ledger and no cost (W15) — only this buffer.
const SCRIPTBENCH_EVENT_NAMES = ['scriptbench-line', 'scriptbench-done', 'scriptbench-error'];
const MAX_BENCH_ENTRIES = 8;   // finished bench entries kept in the runs Map (startScriptBench evicts the rest)
const MAX_AGENTGEN_ENTRIES = 8;   // settled agent generations kept in the runs Map (startAgentGen evicts the rest)
const MAX_BUFFER = 5000;

// ---------------------------------------------------------------------------
// Wire an AgentGen's events onto the WebSocket, tagged with genId. The
// agentgen-* family: same runs Map, same ring-buffer/replay plumbing as a
// run; the 7-event run plumbing (wireRun) is untouched. createAgentGen
// emits many agentgen-progress then exactly one terminal agentgen-done OR
// agentgen-error (run() never throws).
// ---------------------------------------------------------------------------
function wireAgentGen(entry) {
  const { genId, orch } = entry;

  const record = (event) => {
    // genId LAST so the runs-Map key always wins (the engine already tags its
    // payload with the same id; this is a defensive override against drift).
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

// ---------------------------------------------------------------------------
// Wire a Bench's events onto the WebSocket, tagged with benchId. The
// scriptbench-* family: same runs Map, same ring-buffer/replay plumbing as
// wireAgentGen. createBench emits many scriptbench-line then exactly one
// terminal scriptbench-done OR scriptbench-error (run() never throws). The
// terminal result is kept on the entry: the output route reads its PATHS from
// there, never from the URL, and a reconnecting tab replays the buffer.
// ---------------------------------------------------------------------------
function wireScriptBench(entry) {
  const { benchId, orch } = entry;

  // Every frame carries a per-bench sequence number. The page learns its benchId
  // from the POST answer and THEN subscribes, so for one round trip it receives a
  // frame both live (the broadcast) and replayed (the buffer): `seq` is what lets
  // it keep exactly one. It lives on the entry, not on events.length — the ring
  // buffer is spliced at MAX_BUFFER.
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
        // A stop still ends in `done` with a stopped RESULT; the stop route has
        // already marked the entry, so it is not overwritten here.
        if (entry.status !== 'stopped') entry.status = 'done';
        entry.result = (payload && payload.result) || null;
      } else if (name === 'scriptbench-error') entry.status = 'error';
      record(event);
    });
  }
}

// Map agent-store err.code -> HTTP (mirrors workspaceErrorStatus).
function agentErrorStatus(code) {
  if (code === 'NOT_FOUND') return 404;
  if (code === 'BAD_REQUEST') return 400;
  if (code === 'PLUGIN') return 400;
  // A declared ask form that fails gate 1 is a well-formed request the server
  // understood and refused on content — the same 422 POST /api/answer uses for a
  // gate-3 failure (ask-forms spec §5, §11).
  if (code === 'ASK_FORM') return 422;
  if (code === 'BUILTIN' || code === 'DUPLICATE' || code === 'REFERENCED' || code === 'JSON_UNREADABLE') return 409;
  return 500;
}

/**
 * Fire-and-forget agent generation. Mints genId, registers
 * a kind:'agentgen' entry in the SAME runs Map, wires its agentgen-* events,
 * starts createAgentGen(...).run() detached with a .catch backstop, returns
 * genId. The draft is NEVER saved — persistence is the wizard's explicit
 * follow-up POST /api/agents.
 * @returns {string} genId
 */
async function startAgentGen(input) {
  // Agent generation (Models › Jobs): the stored model, else (unset or stale) the Everyday role, else Worca's default; none: 409.
  const job = await requireJobModel('agentGen');   // a refusal throws JobModelRefusal: the route answers 409
  const pick = resolveAgentGenModel({ model: job.model, effort: job.effort ?? null }, await listModels(''));
  const stale = job.stale || pick.stale; if (stale) console.warn(`[worca] agentGenModel ${JSON.stringify(stale)} is no longer in the catalog; agent generation uses ${pick.model || 'the CLI default'}`);
  const orch = createAgentGen({
    ...input,
    claude: {
      permissionMode: 'acceptEdits', mock: ctx.serverMockMode(),
      ...(pick.model ? { model: pick.model, ...(pick.effort ? { effort: pick.effort } : {}) } : {}),
    },
  });
  // The engine mints its own genId (agen_<uuid>) and tags every emitted event
  // with it; use THAT as the runs-Map key + the returned id so the entry, its
  // buffered events, and WS reconnect/replay (?genId=) all agree on one id.
  const genId = orch.getState().genId;
  const entry = {
    id: genId, genId, orch, kind: 'agentgen', projectDir: null,
    title: `agent: ${input.name}`, status: 'running',
    startedAt: new Date().toISOString(), events: [], pendingQuestion: null,
  };
  ctx.runs.set(genId, entry);
  // Nothing else deletes a generation: keep the newest few for a reconnect's replay. Gone means settled, not a status
  // (status reads done while the run is still finishing).
  const gens = [...ctx.runs.values()].filter((e) => e.kind === 'agentgen');
  for (const old of gens.slice(0, Math.max(0, gens.length - MAX_AGENTGEN_ENTRIES))) if (old.settled) ctx.runs.delete(old.id);
  wireAgentGen(entry);

  Promise.resolve()
    .then(() => orch.run())
    .catch((err) => {
      // run() should never throw (it emits agentgen-error), but a defensive
      // backstop surfaces an unexpected throw as a tagged
      // agentgen-error.
      const event = { genId, type: 'agentgen-error', message: errText(err) };
      entry.status = 'error';
      entry.events.push(event);
      ctx.broadcast(event);
    })
    .finally(() => { entry.settled = true; });

  return genId;
}

/**
 * Fire-and-forget bench run (mirrors startAgentGen). Mints nothing itself: the
 * engine owns the id and tags every event with it, so the runs-Map key, the
 * buffered events and the `?benchId=` replay all agree on one id.
 * @returns {string} benchId
 */
function startScriptBench(request) {
  const orch = createBench(request);
  const benchId = orch.id;
  const entry = {
    id: benchId, benchId, orch, kind: 'scriptbench', projectDir: null,
    title: `bench: ${request.key}`, status: 'running',
    startedAt: new Date().toISOString(), events: [], pendingQuestion: null, result: null, seq: 0,
  };
  ctx.runs.set(benchId, entry);
  // Nothing else ever deletes a bench entry (runs.delete fires for pipeline
  // lineages only), and Run is the page's main verb: keep the newest few so the
  // output route and a reconnect can still read them, drop the rest with their
  // <= 5000 buffered lines and 256 KiB-per-output results.
  const benches = [...ctx.runs.values()].filter((e) => e.kind === 'scriptbench');
  for (const old of benches.slice(0, Math.max(0, benches.length - MAX_BENCH_ENTRIES))) {
    if (old.status !== 'running') ctx.runs.delete(old.id);
  }
  wireScriptBench(entry);

  Promise.resolve()
    .then(() => orch.run())
    .catch((err) => {
      // run() never throws (it emits scriptbench-error); this is the launcher's
      // defensive backstop, surfacing an unexpected throw as a tagged error.
      // It carries the entry's next `seq` like every other frame (C17), or a
      // subscribe replay would deliver this one twice.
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
