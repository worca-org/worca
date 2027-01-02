import { findPipelineRowById } from '../../../src/core/runs/run-rows.mjs';
import { folderFacts, readRunResultsForRow, sourceShipFacts } from '../../../src/core/runs/run-state.mjs';
import { listArtifacts, listRunArtifacts } from '../../../src/core/runs/artifact-index.mjs';
import { runInBase } from '../../../src/core/runs/run-history.mjs';
import { readPipelineStateById } from '../../../src/core/runs/run-lookup.mjs';
import { readPrState } from '../../../src/core/runs/run-record.mjs';
import { askMcpPreview, validateMcpOff } from '../../../src/core/ask/mcp.mjs';
import { askCatalog } from '../../../src/core/ask/models.mjs';
import { validateClientContext } from '../../../src/core/ask/prompt.mjs';
import { RUN_CARD_ARTIFACTS, RUN_CARD_FINISHED, lastArtifactsWindow, runCardResults } from '../../../src/core/ask/run-card-extras.mjs';
import { countAttachments as askCountAttachments, countThreads as askCountThreads, countWorktrees as askCountWorktrees, getThread as askGetThread } from '../../../src/core/ask/store.mjs';
import { isSurfaceMode } from '../../../src/core/ask/thread-modes.mjs';
import { withBillTo } from '../../../src/core/billing.mjs';
import { WORK_ARTIFACT_KIND } from '../../../src/core/no-project-work.mjs';
import { getWatch, stoppedWatchFact } from '../../../src/core/pr-watch.mjs';
import { PROXY_AGENT_TEXT } from '../../../src/core/proxy-host.mjs';
import { SECURITY_BRIDGE_OPS, securityBridgeOp } from '../../../src/core/ask/security-deps.mjs';
import { isInContainer } from '../../../src/core/remote-access.mjs';
import { chatHomePinsFor, setChatHomePinsFor } from '../../../src/core/settings.mjs';
import { roundsOf } from '../../../src/core/run-rounds.mjs';
import { activityOf } from '../../../src/core/run-activity.mjs';
import { runPrUnknown } from '../../../src/core/run-status.mjs';
import { isNoProjectKey } from '../../../src/core/store.mjs';
import { REFS_MAX } from '../../../src/shared/chip-refs.mjs';
import { askWordsOf } from '../../../src/shared/run-card.mjs';
import { errText } from '../../../src/shared/error-text.mjs';
import { ENDED_SET } from '../../../src/shared/run-status.mjs';
import { badRequest, sendError } from '../http.mjs';
import { scrubGitText } from '../../../src/core/git-sync.mjs';

export function register(app, ctx) {

app.post('/api/ask/commands', async (req, res) => {
  if (!isInContainer(req)) return res.status(403).json({ error: 'commands: loopback callers only' });
  const threadId = ctx.askCommandBridges.get(String(req.headers['x-worca-ask-command'] || ''));
  if (!threadId) return res.status(403).json({ error: 'commands: unknown or finished turn' });
  if (!ctx.askCommandsEnabled()) return res.status(403).json({ error: 'The terminal is turned off on this Worca.' });
  const op = req.body && req.body.op;
  const input = (req.body && typeof req.body.input === 'object' && req.body.input) || {};
  const fn = { run: ctx.askCommands.run, read: ctx.askCommands.read, wait: ctx.askCommands.wait, stop: ctx.askCommands.stop, list: ctx.askCommands.list }[op];
  if (!fn) return badRequest(res, 'commands: unknown op');
  try { res.json({ result: await fn(threadId, input) }); }
  catch (e) { res.status(e?.code === 'NOT_FOUND' ? 404 : 409).json({ error: errText(e), code: e?.code || null }); }
});

app.get('/api/ask/commands/status', (req, res) => {
  res.json({ enabled: ctx.terminalSameOrigin(req) && !ctx.agentMayBeCaller(req) && ctx.askCommandsEnabled() });
});

app.post('/api/ask/relay', async (req, res) => {
  if (!isInContainer(req)) return res.status(403).json({ error: 'relay: loopback callers only' });
  const entry = ctx.askRelays.get(String(req.headers['x-worca-relay'] || ''));
  if (!entry) return res.status(403).json({ error: 'relay: unknown or finished turn' });
  const line = req.body && typeof req.body.line === 'string' ? req.body.line : null;
  if (line === null) return badRequest(res, 'relay: line is required');
  await withBillTo(entry.billTo, async () => {
    entry.out = [];
    await entry.rpc.feed(line);
    await entry.rpc.idle();
  }, { owner: entry.owner });
  res.json({ out: entry.out });
});

app.get('/api/chat-home/pins', (req, res) => {
  res.json({ pins: chatHomePinsFor(ctx.askViewer(req)) });
});
app.put('/api/chat-home/pins', async (req, res) => {
  try {
    res.json({ pins: await setChatHomePinsFor(ctx.askViewer(req), (req.body || {}).pins) });
  } catch (err) {
    if (err && err.code === 'BAD_HOME_PINS') return badRequest(res, err.message);
    sendError(res, err);
  }
});
app.post('/api/ask/proxy', async (req, res) => {
  if (!isInContainer(req)) return res.status(403).json({ error: 'proxy: loopback callers only' });
  if (!ctx.askProxyBridges.has(String(req.headers['x-worca-ask-proxy'] || ''))) return res.status(403).json({ error: 'proxy: unknown or finished turn' });
  if (ctx.agentMayBeCaller(req)) return res.status(403).json({ error: PROXY_AGENT_TEXT, code: 'PROXY_AGENT_BLOCKED' });
  const op = req.body && req.body.op;
  if (op === 'status') return res.json({ result: await ctx.proxyHost.chatStatus() });
  if (op === 'test') {
    try {
      const r = await ctx.proxyHost.test();
      return res.json({ result: r.status === 200 ? r.body : { ok: false, ...r.body } });
    } catch (err) {
      return res.status(500).json({ error: `the proxy test failed: ${scrubGitText(errText(err))}` });
    }
  }
  if (SECURITY_BRIDGE_OPS.includes(op)) {
    try { return res.json({ result: await securityBridgeOp(op, req.body || {}, { proxyStatus: () => ctx.proxyHost.status(), liveRun: (id) => ctx.liveRunEntry(id) }) ?? null }); }
    catch (err) { return res.status(400).json({ error: errText(err) }); }
  }
  return badRequest(res, 'proxy: unknown op');
});

app.get('/api/ask/history', (req, res) => {
  res.json({
    threads: askCountThreads({ visibleTo: ctx.askViewer(req), mode: 'any' }),
    worktrees: askCountWorktrees(),
    attachments: askCountAttachments(),
    inFlight: ctx.askRunningCount(),
  });
});

async function askRunCardExtras(row) {
  if (!row || !RUN_CARD_FINISHED.has(String(row.status || ''))) return null;
  let results = null;
  try {
    results = runCardResults(await readRunResultsForRow(row));
  } catch { results = null; }
  let artifacts = [];
  let moreArtifacts = false;
  let artifactsTotal = null;
  try {
    const { total, offset } = lastArtifactsWindow(await listArtifacts(row.id), RUN_CARD_ARTIFACTS);
    const pick = (rows) => rows.map((a) => ({ kind: a.kind, relPath: a.relPath, bytes: a.bytes, nodeId: a.nodeId, cycle: a.cycle }));
    if (isNoProjectKey(row.project_key)) {
      const work = total ? await listRunArtifacts(row.id, { kind: WORK_ARTIFACT_KIND, limit: RUN_CARD_ARTIFACTS }) : [];
      const others = work.length < RUN_CARD_ARTIFACTS && total > work.length
        ? (await listRunArtifacts(row.id, { limit: RUN_CARD_ARTIFACTS, offset, browsableOnly: true })).filter((a) => a.kind !== WORK_ARTIFACT_KIND)
        : [];
      artifacts = pick([...work, ...others].slice(0, RUN_CARD_ARTIFACTS));
      artifactsTotal = total;
      moreArtifacts = total > artifacts.length;
    } else {
      const rows = total ? await listRunArtifacts(row.id, { limit: RUN_CARD_ARTIFACTS, offset, browsableOnly: true }) : [];
      artifacts = pick(rows);
      moreArtifacts = total > RUN_CARD_ARTIFACTS;
    }
  } catch {}
  const pr = readPrState(row.id);
  let rounds = [];
  try { rounds = roundsOf([row.id]).get(row.id) || []; } catch { rounds = []; }
  let watch = null;
  try { watch = pr && pr.url ? stoppedWatchFact(getWatch(pr.url)) : null; } catch { watch = null; }
  const projectDir = (readPipelineStateById(row.id) || {}).projectDir || null;
  let source = null;
  try { source = await sourceShipFacts(row, projectDir); } catch { source = null; }
  let inBase = null;
  try { inBase = await runInBase(row, projectDir); } catch { inBase = null; }
  const { changes } = folderFacts(row);
  return { results, artifacts, moreArtifacts, ...(artifactsTotal != null ? { artifactsTotal } : {}), pr,
    ...(!pr && runPrUnknown(row.id) ? { prUnknown: true } : {}), rounds, watch, ...(source ? { source } : {}), ...(inBase ? { inBase } : {}), ...(changes ? { changes } : {}) };
}

function askRunLive(entry, state) {
  if (!entry) return null;
  const st = entry.orch && entry.orch.state && typeof entry.orch.state === 'object' ? entry.orch.state : null;
  const of = (k) => (st && st[k] != null ? st[k] : null);
  const pq = entry.pendingQuestion && typeof entry.pendingQuestion === 'object' ? entry.pendingQuestion : null;
  const asking = pq ? { id: pq.id ?? null, kind: pq.kind ?? null, ...askWordsOf(pq, of('stepper') || (state && state.stepper) || null),
    nodeId: pq.nodeId ?? null, executionId: pq.executionId ?? null } : null;
  return { runId: entry.id, status: entry.status, activity: activityOf(entry), asking, error: entry.error || null,
    setupStage: of('setupStage'), execEnvWaiting: of('execEnvWaiting'), lastAction: of('lastAction'), pauseReason: of('pauseReason'),
    limitResetAt: entry.limitResetAt || null, elapsedMs: of('elapsedMs'), elapsedSince: of('elapsedSince') };
}

const ASK_RUN_REF_RE = /^(?:[0-9a-f]{8}|[0-9a-zA-Z-]{9,64})$/;
app.get('/api/ask/runs/:id', async (req, res) => {
  const id = String(req.params.id || '');
  if (!ASK_RUN_REF_RE.test(id)) return res.status(400).json({ error: 'invalid run id' });
  const entry = ctx.liveRunEntry(id);
  const row = findPipelineRowById(entry && entry.pipelineId ? entry.pipelineId : id);
  if (!row || row.deleted_at) return res.status(404).json({ error: 'run not found' });
  const state = readPipelineStateById(row.id);
  const extras = await askRunCardExtras(row);
  const ended = ENDED_SET.has(String((state && state.status) || '').toLowerCase());
  res.json({ state, live: askRunLive(entry, state), extras, finishing: ended && ctx.isFinishingRun(row.id) === true });
});
function askRefRun(id) {
  const entry = ctx.liveRunEntry(id);
  const pid = (entry && entry.pipelineId) || (/^[0-9a-f]{8}$/.test(id) ? id : null);
  const row = pid ? findPipelineRowById(pid) : null;
  if (!row && !entry) return null;
  const saved = row ? ctx.askRunFromPipelineRow(row) : null;
  const live = entry ? ctx.askLiveRun(entry.id) : null;
  let rp = null;
  try { rp = row && row.resume_point ? JSON.parse(row.resume_point) : null; } catch { rp = null; }
  return {
    id: saved ? saved.id : pid, runId: entry ? entry.id : null,
    title: (live && live.title) || (saved && saved.title) || '',
    status: (live && live.status) || (saved && saved.status) || '',
    pauseReason: entry ? (entry.pauseReason || null) : (rp && typeof rp.pauseReason === 'string' ? rp.pauseReason : null),
    home: row ? (row.workspace_key ? `workspaces/${row.workspace_key}` : (row.project_key || null)) : (live ? live.home : null),
  };
}

app.post('/api/ask/refs/resolve', async (req, res) => {
  const refs = req.body && req.body.refs;
  if (!Array.isArray(refs) || refs.length > REFS_MAX || !refs.every((k) => typeof k === 'string' && k.length <= 300)) {
    return badRequest(res, `refs must be an array of at most ${REFS_MAX} ref keys`);
  }
  res.json({ refs: await ctx.askRefResolver.resolve(refs, {
    run: askRefRun,
    chat: (id) => {
      const thread = askGetThread(id);
      return thread && !isSurfaceMode(thread.mode) && ctx.askThreadVisible(thread, req) ? { title: thread.title || '' } : null;
    },
    external: !ctx.agentMayBeCaller(req),
  }) });
});

const askRevealAvailable = (req) => !ctx.REMOTE_MODE && !ctx.agentMayBeCaller(req) && !!ctx.builtins().fileManager;
app.get('/api/ask/reveal', (req, res) => {
  res.json({ available: askRevealAvailable(req), label: askRevealAvailable(req) ? ctx.builtins().fileManager.label : null });
});

app.get('/api/ask/models', async (_req, res) => {
  res.json(await askCatalog());
});

app.post('/api/ask/mcp-preview', async (req, res) => {
  const body = req.body || {};
  const cv = validateClientContext(body.context);
  if (!cv.ok) return badRequest(res, cv.error);
  let thread = null;
  if (body.threadId !== undefined) {
    const tid = ctx.askIdParam(res, body.threadId, 'thread');
    if (!tid) return;
    thread = askGetThread(tid);
    // Why: No thread guard covers this path: without this check a person reads another person's chat.
    if (!thread || !ctx.askThreadVisible(thread, req)) return res.status(404).json({ error: 'thread not found' });
  }
  const mo = body.mcpOff === undefined ? { ok: true, value: thread ? thread.mcpOff : null } : validateMcpOff(body.mcpOff);
  if (!mo.ok) return badRequest(res, mo.error);
  if (body.model !== undefined && (typeof body.model !== 'string' || !body.model || body.model.length > 200)) return badRequest(res, 'model must be a model id');
  const previewEngine = (thread ? ctx.askTurnEngine(thread.id, thread, body.model ?? null) : ctx.askTurnEngine(null, null, body.model ?? null)) || 'claude';
  res.json(await askMcpPreview({ ctx: cv.context, threadId: thread ? thread.id : null, off: mo.value, model: body.model ?? null, engine: previewEngine }));
});
}
