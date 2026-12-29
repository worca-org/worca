import { loadAgentRegistry } from '../../../src/core/agent-registry.mjs';
import { appliedOrDeclined, applyProposedCard } from '../../../src/core/ask/apply-card.mjs';
import { composerCardPatch, isComposerCard } from '../../../src/core/ask/composer-payload.mjs';
import { clean as cleanDesignText, decideDesignTask, designAnswersEventPrompt, givenId, validateDesignAnswers, validateDesignDecision, validateDesignRequest } from '../../../src/core/design/chat/design-payload.mjs';
import { redactAskText } from '../../../src/core/ask/redact.mjs';
import { designIdForThread, designIdsForThread, openBuildInThread, selectThreadDesign } from '../../../src/core/design/chat-thread.mjs';
import { DESIGN_KINDS } from '../../../src/core/design/ids.mjs';
import { getDesign } from '../../../src/core/design/store.mjs';
import { listVersions } from '../../../src/core/design/versions.mjs';
import { titleFromBrief } from '../../../src/shared/design-names.mjs';
import { TabToolError } from '../../../src/core/tab-tools.mjs';
import { chatEngine as askChatEngineOf } from '../../../src/core/ask/models.mjs';
import { pressMemoryCard } from '../../../src/core/ask/memory-card.mjs';
import { checkQuestionAnswer, questionEventPrompt, questionNoticeText } from '../../../src/core/ask/question-card.mjs';
import { scopeCardAnswered, scopeCardTurnOrigin, scopeEventPrompt, scopeNoticeText } from '../../../src/core/ask/scope.mjs';
import { appendMessage as askAppendMessage, findCard as askFindCard, getThread as askGetThread, linkRun as askLinkRun, listMessages as askListMessages, newAskId, setActiveDesign as askSetActiveDesign } from '../../../src/core/ask/store.mjs';
import { applyTunables, modelsOfEngine, revalidateWorkflowProposal, workflowEventPrompt, workflowNoticeText } from '../../../src/core/ask/workflow-deps.mjs';
import { mintAutoWorkflowId, sanitizeProposalAnswer } from '../../../src/core/auto/proposal.mjs';
import { listModels } from '../../../src/core/config.mjs';
import { clearPendingCardComments } from '../../../src/core/diff-comments.mjs';
import { flagEnabled } from '../../../src/core/flags.mjs';
import { actorOf } from '../../../src/core/identity.mjs';
import { listProjects } from '../../../src/core/projects.mjs';
import { isInContainer } from '../../../src/core/remote-access.mjs';
import { projectKey } from '../../../src/core/store.mjs';
import { inheritFromRun } from '../../../src/core/run-inherit.mjs';
import { nextRound } from '../../../src/core/run-rounds.mjs';
import { saveGraphWorkflow } from '../../../src/core/workflow-share.mjs';
import { readWorkflow, writeGraphWorkflow } from '../../../src/core/workflows.mjs';
import { applyRunChanges, changesCardVerb } from '../../../src/core/run-changes.mjs';
import { FILE_PATH_MAX, FILE_REFS_MAX } from '../../../src/shared/file-refs.mjs';
import { cardEventTexts, cardStepsOf, chatAppMayAnswer } from '../../server/card-kinds.mjs';
import { badRequest, errorResponse, sendError } from '../http.mjs';
import { scrubGitText } from '../../../src/core/git-sync.mjs';

let cardRoute = null;
export const askCardRoute = (req, res) => cardRoute(req, res);

const oldFeatureChanges = (card) => card.featureId != null || !card.landing || (card.landing.kind !== 'round' && card.landing.kind !== 'follow-up');

function trackCardRun(ctx, threadId, runId, text, changes) {
  try {
    const entry = ctx.liveRunEntry(runId);
    const cardId = newAskId('card');
    askLinkRun(threadId, { runId, cardId, pipelineId: (entry && entry.pipelineId) || null, status: (entry && entry.status) || null, origin: 'card' });
    const dir = entry && entry.projectDir ? String(entry.projectDir) : '';
    const card = {
      type: 'progress', runId, pipelineId: (entry && entry.pipelineId) || null,
      projectKey: dir ? projectKey(dir) : null, workspaceId: null,
      title: (entry && entry.title) || String(text || '').split('\n')[0],
      label: dir.split(/[\\/]/).filter(Boolean).pop() || '',
      status: (entry && entry.status) || null,
      changes,
    };
    const message = askAppendMessage(threadId, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: cardId, state: 'tracked', card }] });
    ctx.broadcast({ type: 'ask-message', threadId, message });
    if (entry && entry.orch && !ctx.SETTLED_RUN.has(String(entry.status || ''))) ctx.attachAskFollower(entry.orch, { threadId, runId, cardId });
    return { cardId };
  } catch (err) {
    console.error(`[worca-ui] changes card run link failed: ${err && err.message ? err.message : err}`);
    return null;
  }
}

const ASK_DEFERRED_REPLIES_MAX = 200;

export function register(app, ctx) {
async function startDesignInChat(threadId, input, { consent = null, decided = false } = {}) {
  const no = (msg, code = 'REFUSED') => new TabToolError(`start_design: ${msg}`, code);
  if (!flagEnabled('design')) throw no('Design is off on this worca', 'OFF');
  const thread = askGetThread(threadId);
  if (!thread) throw no('this chat is gone', 'NOT_FOUND');
  if (thread.mode) throw no('only a plain chat starts a design');
  const busy = openBuildInThread(threadId);
  if (busy) throw no(`a design of this chat is building (${JSON.stringify(cleanDesignText(busy.title, 80))}): one build per chat, start the new design when it ends`);
  const brief = validateDesignRequest({ kind: 'design-start', brief: input.brief });
  if (!brief.ok) throw no(brief.error, 'BAD_INPUT');
  const kind = typeof input.kind === 'string' ? input.kind : '';
  if (!DESIGN_KINDS.includes(kind)) throw no(`kind is one of ${DESIGN_KINDS.join(', ')}`, 'BAD_INPUT');
  const activeId = designIdForThread(threadId);
  const target = activeId ? getDesign(activeId) : null;
  if (target && !decided) {
    const decision = validateDesignDecision(input.decision);
    if (!decision.ok) throw no(decision.error, 'BAD_INPUT');
    if (decideDesignTask({ verdict: decision.value.verdict, kind, target }).verdict === 'change') {
      throw no(`decision.verdict is "change": call change_design to change the active design ${activeId}`, 'REFUSED');
    }
  }
  const from = givenId(input.fromDesignId);
  if (from) {
    if (!selectThreadDesign(threadId, from).ok) throw no('fromDesignId must be a design of this chat', 'BAD_INPUT');
    if (!listVersions(from).length) throw no(`fromDesignId ${from} has nothing built yet: start without it`, 'BAD_INPUT');
  }
  const projectKey = typeof input.projectKey === 'string' && input.projectKey.trim() ? input.projectKey.trim() : null;
  const title = titleFromBrief(brief.value.brief) || 'Untitled design';
  let r;
  try { r = await ctx.designApi.create({ kind, title, ...(projectKey ? { projectKey } : {}), ...(consent || {}) }, thread.createdBy ?? null, { threadId }); }
  catch (e) { throw no(String(e?.message || e)); }
  if (!r.ok) return { ok: false, gate: r.gate, input: { kind, title, brief: brief.value.brief, projectKey, ...(from ? { fromDesignId: from } : {}) } };
  ctx.broadcastDesignAttached(threadId);
  const a = await ctx.designChatActions.apply({ kind: 'design-start', brief: brief.value.brief, designId: r.design.id, ...(from ? { fromDesignId: from } : {}) },
    { threadId, by: thread.createdBy || 'local' });
  if (a.ok) a.posted(false);
  return { ok: true, designId: r.design.id, title: r.design.title, kind, started: a.ok, ...(a.ok ? {} : { notice: a.notice }) };
}
function postDesignGateCard(threadId, { input, gate }) {
  for (const m of askListMessages(threadId)) {
    for (const b of Array.isArray(m.blocks) ? m.blocks : []) {
      if (b && b.kind === 'card' && b.card?.type === 'design-gate' && b.state === 'gated') ctx.flipCard(threadId, b.id, { state: 'replaced' });
    }
  }
  const { error: _error, code: _code, ...shown } = gate;
  ctx.appendDesignCardRow(threadId, { id: newAskId('card'), state: 'gated',
    card: { type: 'design-gate', kind: input.kind, title: input.title, brief: input.brief, projectKey: input.projectKey, ...(input.fromDesignId ? { fromDesignId: input.fromDesignId } : {}),
      engine: shown.engine, label: shown.label, overridable: shown.overridable === true, reasons: shown.reasons || [], notes: shown.notes || [] } });
}
async function askStartDesign(threadId, input) {
  const r = await startDesignInChat(threadId, input);
  if (r.ok) return r;
  postDesignGateCard(threadId, r);
  throw new TabToolError(`start_design: ${r.gate.error} The user can allow it on the card worca put in this chat; say so in one short sentence and end your turn.`, 'GATE');
}
const TAB_OPS = Object.freeze({ open: (id, i, turn) => ctx.tabTools.open(id, i, { turn }), screenshot: (id, i) => ctx.tabTools.screenshot(id, i), read: (id, i) => ctx.tabTools.read(id, i),
  startDesign: (id, i) => askStartDesign(id, i) });
app.post('/api/ask/tabs', async (req, res) => {
  if (!isInContainer(req)) return res.status(403).json({ error: 'tabs: loopback callers only' });
  const token = String(req.headers['x-worca-ask-tabs'] || '');
  const threadId = ctx.askTabBridges.get(token);
  if (!threadId) return res.status(403).json({ error: 'tabs: unknown or finished turn' });
  if (!ctx.askTabsEnabled()) return res.status(403).json({ error: 'tabs: not available while agent isolation is on' });
  const op = req.body && req.body.op;
  const input = req.body && req.body.input && typeof req.body.input === 'object' && !Array.isArray(req.body.input) ? req.body.input : {};
  if (typeof op !== 'string' || !Object.hasOwn(TAB_OPS, op)) return badRequest(res, 'tabs: unknown op');
  if (op !== 'startDesign' && !ctx.toolPanelOn()) return res.status(403).json({ error: `tabs: ${op} needs the Tool panel feature (Settings › Labs)` });
  try { res.json({ result: await TAB_OPS[op](threadId, input, token) }); } catch (e) { ctx.tabFailure(res, e); }
});
app.post('/api/ask/files/resolve', async (req, res) => {
  if (!ctx.terminalCallerOk(req, res)) return;
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const id = ctx.askIdParam(res, b.threadId, 'thread'); if (!id) return;
  const paths = Array.isArray(b.paths) ? b.paths : null;
  if (!paths || !paths.length || paths.length > FILE_REFS_MAX || paths.some((p) => typeof p !== 'string' || !p || p.length > FILE_PATH_MAX)) {
    return res.status(400).json({ error: `paths: 1 to ${FILE_REFS_MAX} strings of at most ${FILE_PATH_MAX} characters`, code: 'BAD_INPUT' });
  }
  try {
    const r = await ctx.chatLinkRoots(id, req);
    if (r.gone) return res.status(404).json({ error: 'This chat is gone or archived.', code: 'SCOPE_GONE' });
    if (r.error) return res.json({ root: null, paths: Object.fromEntries(paths.map((p) => [p, { ok: false }])) });
    res.json({ root: r.root, paths: await ctx.chatLinks.resolve(r.roots, [...new Set(paths)]) });
  } catch (e) {
    console.error(`[worca-ui] files resolve: ${e?.message || e}`);
    res.status(500).json({ error: 'resolve failed' });
  }
});

const askCardBusy = new Set();

async function saveWorkflowCard(threadId, block, body = {}) {
  const card = block.card || {};
  const registry = loadAgentRegistry(ctx.AGENTS_DIR);
  const models = modelsOfEngine(await listModels(''), askChatEngineOf(askGetThread(threadId)) || 'claude');
  const ans = sanitizeProposalAnswer(
    { decision: 'accept', name: typeof body.name === 'string' ? body.name : undefined, nodes: body.nodes },
    { proposal: card, models, registry },
  ) || { name: card.name, nodes: {} };
  let workflowId; let name; let matched = false; let nodes = card.nodes;
  if (card.match && card.match.id && (await readWorkflow(card.match.id))) {
    workflowId = card.match.id; name = card.match.name; matched = true;
  } else {
    const r = await revalidateWorkflowProposal({
      shape: { ...card.shape, name: ans.name }, projectKey: card.projectKey, workspaceId: card.workspaceId || null, models, registry,
    });
    if (r.match) { workflowId = r.match.id; name = r.match.name; matched = true; } else {
      name = ans.name;
      workflowId = await mintAutoWorkflowId(name, async (wid) => !!(await readWorkflow(wid, { includeArchived: true })));
      await writeGraphWorkflow({ ...applyTunables(r.template, ans.nodes), id: workflowId, name, domain: 'coding', origin: 'auto' });
      nodes = { ...(card.nodes || {}) };
      for (const [nid, sel] of Object.entries(ans.nodes)) nodes[nid] = { ...(nodes[nid] || {}), ...sel };
    }
  }
  const flipped = ctx.flipCard(threadId, block.id, {
    state: 'saved', workflowId, card: { name, nodes, match: { id: workflowId, name }, adopted: matched },
  });
  return { block: flipped, workflowId, name, matched };
}

async function saveBuildCard(threadId, block, { acceptScripts = null } = {}) {
  const card = block.card || {};
  const wf = card.workflow && typeof card.workflow === 'object' ? card.workflow : {};
  const name = typeof card.name === 'string' && card.name.trim() ? card.name.trim() : 'Workflow';
  let workflowId;
  try {
    workflowId = await mintAutoWorkflowId(name, async (wid) => !!(await readWorkflow(wid, { includeArchived: true })));
    await saveGraphWorkflow({ version: 2, id: workflowId, name, domain: typeof card.domain === 'string' && card.domain ? card.domain : 'general',
      nodes: Array.isArray(wf.nodes) ? wf.nodes : [], wires: Array.isArray(wf.wires) ? wf.wires : [] },
    { agentsDir: ctx.AGENTS_DIR, origin: 'auto', confirmScripts: true, acceptScripts: Array.isArray(acceptScripts) ? acceptScripts : null });
  } catch (err) {
    const code = err && err.code;
    const message = err && err.message ? err.message : String(err);
    if (code === 'INVALID_GRAPH') {
      const issues = (err.errors || []).slice(0, 3).map((e) => e && e.message).filter(Boolean).join('; ');
      return { ok: false, status: 422, error: `the workflow is not valid any more: ${issues || message}`, errors: err.errors || [] };
    }
    if (code === 'SCRIPTS_UNCONFIRMED') return { ok: false, status: 409, error: message, code, scriptNodes: err.scriptNodes || [] };
    if (code === 'BAD_REQUEST') return { ok: false, status: 400, error: message };
    if (code === 'RESERVED_NAME') return { ok: false, status: 422, error: message };
    if (code === 'ID_TAKEN') return { ok: false, status: 409, error: message };
    throw err;
  }
  return { ok: true, block: ctx.flipCard(threadId, block.id, { state: 'saved', workflowId }), workflowId };
}

async function startWorkflowEventTurn(threadId, block, { declined = false, thenRun = false } = {}) {
  const card = block.card || {};
  const state = declined ? 'declined' : 'saved';
  return ctx.startEventTurn(threadId, {
    text: workflowEventPrompt({
      cardId: block.id, state, workflowId: block.workflowId, name: redactAskText(card.name), thenRun, projectKey: card.projectKey || '', workspaceId: card.workspaceId || '',
    }),
    notice: workflowNoticeText({ state, name: card.name, matched: !declined && card.adopted === true, thenRun }),
  });
}

function askScopeCardUserText(threadId, cardMessage) {
  const seq = cardMessage && Number.isFinite(cardMessage.seq) ? cardMessage.seq : Infinity;
  let text = '';
  for (const m of askListMessages(threadId)) {
    if (m.seq >= seq) break;
    if (m.role !== 'user') continue;
    if ((Array.isArray(m.blocks) ? m.blocks : []).some((b) => b && b.synthetic)) continue;
    text = m.text || '';
  }
  return text;
}

async function askCardHandler(req, res) {
  const id = ctx.askIdParam(res, req.params.id, 'thread');
  if (!id) return;
  const cardId = ctx.askIdParam(res, req.params.cardId, 'card');
  if (!cardId) return;
  try {
    const thread = askGetThread(id);
    if (!thread) return res.status(404).json({ error: 'thread not found' });
    const body = req.body || {};
    const found = askFindCard(id, cardId);
    if (!found) return res.status(404).json({ error: 'card not found' });
    if (req._chatOrigin === true && found.block.card && !chatAppMayAnswer(found.block.card.type)) {
      return res.status(403).json({ error: 'scripts and Actions are decided in worca, not from a chat channel', code: 'CHAT_REMOTE_REFUSED' });
    }
    if (['design-round', 'design-questions', 'design-sound', 'design-gate'].includes(found.block.card?.type) && !flagEnabled('design')) return res.status(404).json({ error: 'not found' });
    if (found.block.card && found.block.card.type === 'design-round') return res.status(409).json({ error: 'a round receipt has no action here' });
    if (found.block.card && found.block.card.type === 'design-questions') {
      const v = validateDesignAnswers(found.block.card, body.answers);
      if (!v.ok && Array.isArray(v.errors)) return res.status(422).json({ error: v.error, errors: v.errors });
      if (!v.ok) return badRequest(res, v.error);
      if (found.block.state !== 'asking') return res.status(409).json({ error: `card is ${found.block.state}` });
      if (askCardBusy.has(cardId)) return res.status(409).json({ error: 'card is being applied' });
      askCardBusy.add(cardId);
      try {
        const block = ctx.flipCard(id, cardId, { state: 'answered', card: { answers: v.value } });
        if (!block) return res.status(409).json({ error: 'card vanished' });
        const about = found.block.card.designId;
        const toCardDesign = () => {
          if (typeof about !== 'string' || about === designIdForThread(id) || !designIdsForThread(id).includes(about)) return;
          askSetActiveDesign(id, about);
          ctx.broadcastDesignAttached(id);
        };
        const turn = await ctx.startScopeEventTurn(id, { text: designAnswersEventPrompt({ cardId, card: found.block.card, answers: v.value }), notice: 'Answered', beforeStart: toCardDesign, answered: true });
        return res.json({ block, turn });
      } finally { askCardBusy.delete(cardId); }
    }
    if (found.block.card && found.block.card.type === 'design-sound') {
      if (askCardBusy.has(cardId)) return res.status(409).json({ error: 'card is being applied' });
      askCardBusy.add(cardId);
      try {
        const r = await ctx.soundCards.answer({ threadId: id, block: found.block, body, by: ctx.askViewer(req) || thread.createdBy || 'local' });
        if (r.status === 200) return res.json({ block: r.block });
        return res.status(r.status).json({ error: r.error, ...(r.path ? { errors: [{ path: r.path, message: r.error }] } : {}) });
      } finally { askCardBusy.delete(cardId); }
    }
    if (found.block.card && found.block.card.type === 'design-gate') {
      const decision = body.decision;
      if (decision !== 'allow' && decision !== 'claude' && decision !== 'cancel') return badRequest(res, 'decision must be "allow", "claude" or "cancel"');
      if (found.block.state !== 'gated') return res.status(409).json({ error: `card is ${found.block.state}` });
      if (askCardBusy.has(cardId)) return res.status(409).json({ error: 'card is being applied' });
      const card = found.block.card;
      if (decision === 'cancel') {
        const block = ctx.flipCard(id, cardId, { state: 'canceled' });
        if (!block) return res.status(409).json({ error: 'card vanished' });
        return res.json({ block });
      }
      let consent;
      if (decision === 'allow') {
        if (card.overridable !== true) return badRequest(res, 'this engine cannot be allowed');
        if (body.engine !== card.engine) return res.status(409).json({ error: 'The engine changed: look at the card again.', code: 'ENGINE_CHANGED' });
        consent = { allowUnguarded: true, engine: card.engine };
      } else {
        if (card.engine === 'claude') return badRequest(res, 'this design already builds on Claude');
        consent = { engine: 'claude' };
      }
      askCardBusy.add(cardId);
      try {
        let r;
        try {
          r = await startDesignInChat(id, { kind: card.kind, brief: card.brief, projectKey: card.projectKey, fromDesignId: card.fromDesignId }, { consent, decided: true });
        } catch (e) {
          if (!(e instanceof TabToolError)) throw e;
          return res.status(409).json({ error: String(e.message).replace(/^start_design: /, ''), code: e.code });
        }
        if (!r.ok) {
          const { engine, label, overridable, reasons, notes } = r.gate;
          ctx.flipCard(id, cardId, { card: { engine, label, overridable: overridable === true, reasons: reasons || [], notes: notes || [] } });
          return res.status(409).json(r.gate);
        }
        if (r.started === false && r.notice) ctx.postAskSystemNotice(id, r.notice);
        const now = askFindCard(id, cardId);
        if (!now || now.block.state !== 'gated') return res.status(409).json({ error: 'card is no longer waiting', designId: r.designId });
        const block = ctx.flipCard(id, cardId, { state: 'started', card: { designId: r.designId } });
        if (!block) return res.status(409).json({ error: 'card vanished' });
        return res.json({ block, designId: r.designId, started: r.started !== false, ...(r.started === false && r.notice ? { notice: r.notice } : {}) });
      } finally { askCardBusy.delete(cardId); }
    }
    if (found.block.card && found.block.card.type === 'workflow-build' && thread.mode !== 'composer') {
      if (body.state !== 'saved' && body.state !== 'declined') return badRequest(res, 'state must be "saved" or "declined"');
      if (found.block.state !== 'proposed') return res.status(409).json({ error: `card is ${found.block.state}` });
      if (askCardBusy.has(cardId)) return res.status(409).json({ error: 'card is being saved' });
      if (body.state === 'declined') {
        const block = ctx.flipCard(id, cardId, { state: 'declined' });
        if (!block) return res.status(409).json({ error: 'card vanished' });
        const turn = await startWorkflowEventTurn(id, block, { declined: true });
        return res.json({ block, turn });
      }
      askCardBusy.add(cardId);
      let saved;
      try { saved = await saveBuildCard(id, found.block, { acceptScripts: Array.isArray(body.acceptScripts) ? body.acceptScripts : null }); }
      finally { askCardBusy.delete(cardId); }
      if (!saved.ok) {
        return res.status(saved.status).json({ error: saved.error, ...(saved.code ? { code: saved.code } : {}),
          ...(saved.errors ? { errors: saved.errors } : {}), ...(saved.scriptNodes ? { scriptNodes: saved.scriptNodes } : {}) });
      }
      ctx.emitChanged('workflows-changed', 'saved');
      if (!saved.block) return res.status(409).json({ error: 'card vanished' });
      const turn = await startWorkflowEventTurn(id, saved.block, { thenRun: found.block.card.thenRun === true });
      return res.json({ block: saved.block, turn });
    }
    if (found.block.card && isComposerCard(found.block.card)) {
      if (thread.mode !== 'composer' && body.state !== 'saved' && body.state !== 'declined') return badRequest(res, 'state must be "saved" or "declined"');
      const next = composerCardPatch(found.block.card, found.block.state, body);
      if (!next.ok) return res.status(next.status).json({ error: next.error });
      const block = ctx.flipCard(id, cardId, next.patch);
      if (!block) return res.status(409).json({ error: 'card vanished' });
      return res.json({ block });
    }
    if (found.block.card && found.block.card.type === 'scope-switch') {
      const card = found.block.card;
      const keys = (Array.isArray(card.candidates) ? card.candidates : []).map((c) => c && c.projectKey).filter((k) => typeof k === 'string');
      const choice = typeof body.choice === 'string' ? body.choice : '';
      if (choice !== 'none' && !keys.includes(choice)) return badRequest(res, 'choice must be one of the card\'s projects or "none"');
      if (found.block.state !== 'proposed') return res.status(409).json({ error: `card is ${found.block.state}` });
      if (askCardBusy.has(cardId)) return res.status(409).json({ error: 'card is being applied' });
      askCardBusy.add(cardId);
      try {
        const pick = choice === 'none' ? null : (await listProjects()).find((p) => p.key === choice) || null;
        if (choice !== 'none' && !pick) return res.status(409).json({ error: 'that project is no longer registered', code: 'PROJECT_GONE' });
        const block = ctx.flipCard(id, cardId, { state: 'answered', card: { choice } });
        if (!block) return res.status(409).json({ error: 'card vanished' });
        const state = pick ? 'switched' : 'declined';
        const text = scopeEventPrompt({ cardId, state, projectKey: pick?.key ?? null, name: redactAskText(pick?.name), keys, userText: askScopeCardUserText(id, found.message) });
        const turn = await ctx.startScopeEventTurn(id, { scope: pick ? { pinned: true, projectKey: pick.key } : null, text, notice: scopeNoticeText({ state, name: pick?.name ?? '' }),
          turnOrigin: scopeCardTurnOrigin(askListMessages(id), found.message), answered: scopeCardAnswered(askListMessages(id), found.message) });
        return res.json({ block, turn });
      } finally { askCardBusy.delete(cardId); }
    }
    if (found.block.card && found.block.card.type === 'question') {
      const ans = checkQuestionAnswer(found.block.card, body);
      if (!ans.ok) return badRequest(res, ans.error);
      if (found.block.state !== 'proposed') return res.status(409).json({ error: `card is ${found.block.state}` });
      if (askCardBusy.has(cardId)) return res.status(409).json({ error: 'card is being applied' });
      askCardBusy.add(cardId);
      try {
        const block = ctx.flipCard(id, cardId, { state: 'answered', card: ans.patch });
        if (!block) return res.status(409).json({ error: 'card vanished' });
        const text = questionEventPrompt({ cardId, card: found.block.card, answerText: ans.answerText, choice: ans.patch.choice ?? null });
        const turn = await ctx.startScopeEventTurn(id, { scope: null, text, notice: questionNoticeText({ card: found.block.card, answerText: ans.answerText }), answered: true,
          onDeferredStart: (r) => {
            if (ctx.askDeferredReplies.size >= ASK_DEFERRED_REPLIES_MAX) ctx.askDeferredReplies.delete(ctx.askDeferredReplies.keys().next().value);
            ctx.askDeferredReplies.set(cardId, r && r.ok ? { assistantMessageId: r.assistantMessageId } : { error: (r && r.error) || 'unknown error' });
          } });
        return res.json({ block, turn });
      } finally { askCardBusy.delete(cardId); }
    }
    if (found.block.card && found.block.card.type === 'memory') {
      if (found.block.state !== 'saved' && found.block.state !== 'asking') return res.status(409).json({ error: `card is ${found.block.state}` });
      if (askCardBusy.has(cardId)) return res.status(409).json({ error: 'card is being applied' });
      askCardBusy.add(cardId);
      try {
        const pressed = await pressMemoryCard(found.block, body.choice);
        if (!pressed) return badRequest(res, 'choice must be one of the card\'s buttons');
        for (const scope of pressed.changed) ctx.emitMemoryChanged(scope);
        const block = ctx.flipCard(id, cardId, pressed.patch);
        if (pressed.refused) return res.status(409).json({ error: pressed.refused.say, code: pressed.refused.code });
        if (!block) return res.status(409).json({ error: 'card vanished' });
        return res.json({ block });
      } finally { askCardBusy.delete(cardId); }
    }
    if (found.block.card && found.block.card.type === 'receipt') {
      if (body.state !== 'reverted') return badRequest(res, 'state must be "reverted"');
      if (found.block.state === 'reverted') return res.status(409).json({ error: 'Already reverted', code: 'ALREADY_REVERTED' });
      if (found.block.state !== 'applied') return res.status(409).json({ error: `card is ${found.block.state}` });
      if (found.block.card.revertible !== true) return res.status(409).json({ error: 'This change cannot be reverted', code: 'NOT_REVERTIBLE' });
      if (askCardBusy.has(cardId)) return res.status(409).json({ error: 'card is being applied' });
      askCardBusy.add(cardId);
      let r;
      try { r = await ctx.askChatActions.revert(found.block.card, { actor: actorOf(req), viewer: ctx.askViewer(req) }); }
      catch (err) { r = { ok: false, code: 'REVERT_FAILED', error: err && err.message ? err.message : String(err) }; }
      finally { askCardBusy.delete(cardId); }
      if (!r || !r.ok) {
        const code = (r && r.code) || 'REVERT_FAILED';
        if (code === 'CHANGED_SINCE') ctx.flipCard(id, cardId, { card: { result: { code, error: r.error } } });
        return res.status(409).json({ error: (r && r.error) || 'not reverted', code });
      }
      const block = ctx.flipCard(id, cardId, { state: 'reverted', card: { result: { revertedAt: new Date().toISOString() } } });
      if (!block) return res.status(409).json({ error: 'card vanished' });
      ctx.postAskSystemNotice(id, r.notice);
      return res.json({ block });
    }
    const cardSteps = cardStepsOf(found.block.card?.type);
    if (cardSteps) {
      const steps = { startTurn: ctx.startCardEventTurn, ...cardSteps({ ctx, req, threadId: id }) };
      if (steps.startTurn) cardEventTexts(found.block.card.type);
      const answer = await applyProposedCard({ threadId: id, block: found.block, body }, { busy: askCardBusy, flip: ctx.flipCard, ...steps });
      return res.status(answer.status).json(answer.body);
    }
    if (found.block.card && found.block.card.type === 'changes' && !oldFeatureChanges(found.block.card)) {
      const c = found.block.card;
      const v = changesCardVerb(body);
      if (!v.ok) return badRequest(res, v.error);
      if (found.block.state !== 'proposed') return res.status(409).json({ error: `card is ${found.block.state}` });
      if (askCardBusy.has(cardId)) return res.status(409).json({ error: 'card is being applied' });
      if (v.verb === 'not-now') {
        const block = ctx.flipCard(id, cardId, { state: 'declined' });
        return block ? res.json({ block }) : res.status(409).json({ error: 'card vanished' });
      }
      askCardBusy.add(cardId);
      let r;
      try {
        r = await applyRunChanges(c, { startRun: (b, extra) => ctx.startRunAs(req, b, { ...extra, _cardStart: true }), nextRound, inherit: inheritFromRun });
      } catch (err) { r = { ok: false, status: 500, error: errorResponse(err).body.error }; }
      finally { askCardBusy.delete(cardId); }
      if (!r.ok) return res.status(r.status || 500).json({ error: scrubGitText(r.error), ...(r.code ? { code: r.code } : {}) });
      if (c.landing.kind === 'round') ctx.broadcast({ type: 'round-changed', origin: c.landing.target.roundOf });
      const block = ctx.flipCard(id, cardId, { state: 'applied', card: { result: { ...r.result, verb: v.verb, where: null } } });
      if (block && typeof r.result.runId === 'string') trackCardRun(ctx, id, r.result.runId, c.text, { cardId, kind: c.landing.kind });
      return block ? res.json({ block }) : res.status(409).json({ error: 'card vanished' });
    }
    if (found.block.card && found.block.card.type === 'pull-request') {
      if (body.state !== 'declined') return badRequest(res, 'state must be "declined". A PR is created from the Create PR dialog');
      if (found.block.state !== 'proposed') return res.status(409).json({ error: `card is ${found.block.state}` });
      const block = ctx.flipCard(id, cardId, { state: 'declined' });
      if (!block) return res.status(409).json({ error: 'card vanished' });
      return res.json({ block });
    }
    if (found.block.card && found.block.card.type === 'clone') {
      const badVerb = appliedOrDeclined(body);
      if (badVerb) return res.status(badVerb.status).json(badVerb.body);
      if (found.block.state !== 'proposed') return res.status(409).json({ error: `card is ${found.block.state}` });
      if (askCardBusy.has(cardId)) return res.status(409).json({ error: 'card is being applied' });
      if (body.state === 'declined') {
        const block = ctx.flipCard(id, cardId, { state: 'declined' });
        if (!block) return res.status(409).json({ error: 'card vanished' });
        const turn = await ctx.startCardEventTurn(id, block);
        return res.json({ block, turn });
      }
      askCardBusy.add(cardId);
      let block;
      let job = null;
      try {
        const ch = found.block.card.change || {};
        try {
          job = await ctx.startCloneJob({ url: ch.url, branch: ch.branch ?? null, name: ch.name ?? null });
          block = ctx.flipCard(id, cardId, { state: 'cloning', card: { result: { ok: null, jobId: job.id } } });
        } catch (err) {
          const result = { ok: false, code: (err && err.code) || 'failed', error: err && err.message ? err.message : String(err) };
          block = ctx.flipCard(id, cardId, { state: 'failed', error: result.error, card: { result } });
        }
      } finally { askCardBusy.delete(cardId); }
      if (!block) return res.status(409).json({ error: 'card vanished' });
      if (block.state === 'failed') return res.json({ block, turn: await ctx.startCardEventTurn(id, block) });
      ctx.followCloneCard(id, cardId, job);
      return res.json({ block });
    }
    if (!(found.block.card && found.block.card.type) || found.block.card.type === 'run-sequence') {
      if (body.state !== 'dismissed' && body.state !== 'proposed') return badRequest(res, 'state must be "dismissed" or "proposed"');
      const from = found.block.state;
      const undo = body.state === 'proposed';
      if (undo && from === 'dismissed' && found.block.supersededBy) return res.status(409).json({ error: 'a newer proposal replaced this card' });
      if (from !== (undo ? 'dismissed' : 'proposed')) return res.status(409).json({ error: `card is ${from}` });
      const block = ctx.flipCard(id, cardId, { state: body.state });
      return res.json({ block });
    }
    if (found.block.card && found.block.card.type === 'sequence-stop') {
      return res.status(409).json({ error: 'Answer it with Retry, Skip or Cancel the rest.' });
    }
    if (!(found.block.card && found.block.card.type === 'workflow')) {
      if (body.state !== 'dismissed') return badRequest(res, 'state must be "dismissed"');
      if (found.block.state !== 'proposed') {
        return res.status(409).json({ error: `card is ${found.block.state}` });
      }
      const block = ctx.flipCard(id, cardId, { state: 'dismissed' });
      try { clearPendingCardComments(cardId); }
      catch (e) { console.error('[diff-comments] dismiss cleanup failed:', e && e.message ? e.message : e); }
      return res.json({ block });
    }
    if (body.state !== 'saved' && body.state !== 'declined') {
      return badRequest(res, 'state must be "saved" or "declined"');
    }
    if (found.block.state !== 'proposed') return res.status(409).json({ error: `card is ${found.block.state}` });
    if (askCardBusy.has(cardId)) return res.status(409).json({ error: 'card is being saved' });
    if (body.state === 'declined') {
      const block = ctx.flipCard(id, cardId, { state: 'declined' });
      if (!block) return res.status(409).json({ error: 'card vanished' });
      const turn = await startWorkflowEventTurn(id, block, { declined: true });
      return res.json({ block, turn });
    }
    askCardBusy.add(cardId);
    let saved;
    try { saved = await saveWorkflowCard(id, found.block, body); }
    finally { askCardBusy.delete(cardId); }
    if (!saved.matched) ctx.emitChanged('workflows-changed', 'saved');
    if (!saved.block) return res.status(409).json({ error: 'card vanished' });
    const turn = await startWorkflowEventTurn(id, saved.block, { thenRun: !!found.block.card.thenRun });
    res.json({ block: saved.block, turn });
  } catch (err) {
    sendError(res, err);
  }
}
cardRoute = askCardHandler;
app.post('/api/ask/threads/:id/cards/:cardId', askCardHandler);
}
