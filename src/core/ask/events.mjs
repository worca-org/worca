import { redactAskText, redactHead } from './redact.mjs';
import { ASK_LIMITS } from './limits.mjs';
import { createSpokenSplitter, splitSpoken } from './spoken.mjs';
import { isNormalized } from '../engines/events.mjs';
import { createClaudeNormalizer } from '../engines/claude-events.mjs';
import { parseMcpToolName } from '../../shared/mcp-tool-name.mjs';
import { PROPOSAL_KINDS } from './proposal-kinds.mjs';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const ZERO = () => ({ input: 0, output: 0, cacheRead: 0, cacheCreation: 0 });
const add = (a, b) => ({ input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheCreation: a.cacheCreation + b.cacheCreation });
const weight = (u) => u.input + 1.25 * u.cacheCreation + 0.1 * u.cacheRead + 5 * u.output;
const clone = (v) => JSON.parse(JSON.stringify(v));
const short = (name) => String(name ?? '').replace(/^mcp__worca__/, '');
const isAgentTool = (name) => name === 'Task' || name === 'Agent';
const COMMENT_WRITE_TOOLS = new Set([
  'mcp__worca__add_diff_comment', 'mcp__worca__reply_to_diff_comment',
  'mcp__worca__resolve_diff_comment', 'mcp__worca__delete_diff_comment',
]);
const WORKTREE_TOOLS = new Set(['mcp__worca__open_worktree', 'mcp__worca__remove_worktree', 'mcp__worca__git']);
const KIND_BY_TOOL = new Map(PROPOSAL_KINDS.flatMap((kind) => kind.tools.map((tool) => [`mcp__worca__${tool}`, kind])));
const PROPOSAL_NAMES = new Set(['mcp__worca__propose_run', 'mcp__worca__propose_run_sequence']);
const GIT_NAV_SUBCOMMANDS = new Set(['checkout', 'switch', 'fetch']);
const MEMORY_WRITE_TOOLS = new Set(['mcp__worca__remember', 'mcp__worca__forget']);
const SCRIPT_WRITE_TOOLS = new Set(['mcp__worca__save_script']);
export const WIDGET_WRITE_TOOLS = new Set(['mcp__worca__set_widgets']);
const waitsForCard = (text, isError) => {
  if (isError) return false;
  try { const parsed = JSON.parse(text); return parsed?.ok === true && parsed.pending === true; } catch { return false; }
};
const SCHEDULE_WRITE_TOOLS = new Set(['mcp__worca__pause_schedule', 'mcp__worca__resume_schedule',
  'mcp__worca__skip_next_run', 'mcp__worca__mark_schedule_activity_read']);
const CHAT_ACTION_TOOLS = new Set(['mcp__worca__change_setting', 'mcp__worca__pause_run', 'mcp__worca__resume_run',
  'mcp__worca__propose_stop_run', 'mcp__worca__send_direction', 'mcp__worca__propose_pull_request',
  'mcp__worca__pause_schedule', 'mcp__worca__resume_schedule', 'mcp__worca__propose_changes']);
export const COMPOSER_CARD_TOOLS = new Set(['mcp__worca__edit_canvas', 'mcp__worca__build_workflow', 'mcp__worca__draft_agent', 'mcp__worca__draft_script']);
export const DESIGN_ACTION_TOOLS = new Set(['mcp__worca__start_design_build', 'mcp__worca__change_design', 'mcp__worca__design_questions']);
export function worktreeMutatingCall(name, input) {
  if (!WORKTREE_TOOLS.has(name)) return false;
  if (name !== 'mcp__worca__git') return true;
  const args = input && Array.isArray(input.args) ? input.args : null;
  return !!args && GIT_NAV_SUBCOMMANDS.has(String(args[0] ?? '').trim());
}

export function normalizeUsage(u) {
  return {
    input: num(u?.input_tokens),
    output: num(u?.output_tokens),
    cacheRead: num(u?.cache_read_input_tokens),
    cacheCreation: num(u?.cache_creation_input_tokens),
  };
}

export function matchModelKey(model, modelUsage, { single = true } = {}) {
  const mu = modelUsage && typeof modelUsage === 'object' ? modelUsage : {};
  const keys = Object.keys(mu);
  if (!keys.length) return null;
  const m = String(model ?? '').trim().toLowerCase();
  if (m) {
    const exact = keys.find((k) => k.toLowerCase() === m);
    if (exact) return exact;
    const canon = keys.find((k) => String(mu[k]?.canonicalModel ?? '').toLowerCase() === m);
    if (canon) return canon;
    const strip = (s) => s.replace(/-\d{8}$/, '');
    const stripped = keys.find((k) => strip(k.toLowerCase()) === strip(m) && !/-\d{8}$/.test(k))
      || keys.find((k) => strip(k.toLowerCase()) === strip(m));
    if (stripped) return stripped;
  }
  return single && keys.length === 1 ? keys[0] : null;
}

export function sessionCostDelta(seen, e) {
  const cost = e?.costUsd != null ? Number(e.costUsd) : NaN;
  if (!isSessionTotal(e)) return cost;
  const prior = seen.get(e.sessionId);
  if (prior != null && cost < prior && e.isError) return 0;
  seen.set(e.sessionId, cost);
  return prior == null ? cost : usdDiff(cost, prior);
}

const usdDiff = (total, base) => (base == null ? total : Math.round(Math.max(0, total - base) * 1e6) / 1e6);
const usdAdd = (a, b) => (!a ? b : !b ? a : Math.round((a + b) * 1e6) / 1e6);

function isSessionTotal(e) {
  return e?.cumulativeCost === true && typeof e.sessionId === 'string' && !!e.sessionId && e.costUsd != null && Number.isFinite(Number(e.costUsd));
}

export function sessionCostSeen(baseline) {
  const seen = new Map();
  if (baseline && typeof baseline.sessionId === 'string' && baseline.sessionId && typeof baseline.usd === 'number' && Number.isFinite(baseline.usd)) {
    seen.set(baseline.sessionId, baseline.usd);
  }
  return seen;
}

export function estimateAgentCosts(agents, result) {
  const mu = result?.modelUsage && typeof result.modelUsage === 'object' ? result.modelUsage : {};
  return agents.map((a) => {
    if (!a.usage) return { ...a, costUsd: null, estimated: true };
    let key = matchModelKey(a.model, mu);
    let entry = key ? mu[key] : null;
    const totalOf = (e) => weight({ input: num(e.inputTokens), output: num(e.outputTokens), cacheRead: num(e.cacheReadInputTokens), cacheCreation: num(e.cacheCreationInputTokens) });
    const dated = (k) => /-\d{8}$/.test(k);
    if (entry && dated(key) && weight(a.usage) > totalOf(entry)) {
      const twin = Object.keys(mu).find((k) => k !== key && !dated(k) && mu[k] && mu[k].canonicalModel === entry.canonicalModel);
      if (twin) { key = twin; entry = mu[twin]; }
    }
    if (!entry || typeof entry.costUSD !== 'number' || !Number.isFinite(entry.costUSD)) return { ...a, costUsd: null, estimated: true };
    const total = totalOf(entry);
    if (!(total > 0)) return { ...a, costUsd: null, estimated: true };
    const share = Math.min(entry.costUSD, (entry.costUSD * weight(a.usage)) / total);
    return { ...a, costUsd: Math.round(share * 1e6) / 1e6, estimated: true };
  });
}

export function labelForTool(name, input = {}, attachmentNames = {}) {
  if (isAgentTool(name)) return null;
  const mcp = parseMcpToolName(name);
  if (mcp && mcp.server !== 'worca') return `Using ${mcp.server} · ${mcp.tool}`;
  const n = short(name);
  const id = typeof input?.id === 'string' ? input.id : '';
  switch (n) {
    case 'list_runs': return 'Finding runs';
    case 'list_people': return 'Looking up who ran what';
    case 'get_run':
    case 'get_run_diff': return id ? `Reading run ${id.slice(0, 12)}` : 'Reading run';
    case 'get_run_logs':
    case 'get_step_transcript':
    case 'get_run_timeline': {
      const rid = typeof input?.runId === 'string' ? input.runId.slice(0, 12) : '';
      const what = n === 'get_run_logs' ? 'the log of' : n === 'get_run_timeline' ? 'the timeline of' : 'a step of';
      return rid ? `Reading ${what} run ${rid}` : `Reading ${what} a run`;
    }
    case 'list_workflows': return 'Looking at workflows';
    case 'set_widgets': return 'Updating the widgets';
    case 'get_widgets': return 'Reading the widgets';
    case 'list_projects': return 'Looking at projects';
    case 'list_branches': return 'Looking at branches';
    case 'propose_run': return 'Preparing a run';
    case 'propose_run_sequence': return 'Preparing runs';
    case 'propose_workflow': return 'Building a workflow';
    case 'get_canvas': return 'Reading the canvas';
    case 'edit_canvas': return 'Changing the canvas';
    case 'build_workflow': return 'Assembling the graph';
    case 'draft_agent': return 'Drafting an agent';
    case 'draft_script': return 'Drafting a script';
    case 'get_agent': return input?.key ? `Reading agent: ${String(input.key).slice(0, 60)}` : 'Reading an agent';
    case 'get_workflow': return 'Reading a workflow';
    case 'get_design': return 'Reading the design';
    case 'start_design_build': return 'Starting the build';
    case 'change_design': return 'Starting a change';
    case 'design_questions': return 'Asking you';
    case 'read_file': { const base = String(input?.path ?? '').split(/[\\/]/).filter(Boolean).pop(); return base ? `Reading ${base.slice(0, 60)}` : 'Reading a file'; }
    case 'grep': return 'Searching files';
    case 'glob': return 'Listing files';
    case 'propose_metrics_change': return 'Proposing a metrics change';
    case 'get_team_metrics': return 'Reading team metrics';
    case 'list_team_metrics_runs': return 'Listing team runs';
    case 'push_team_metrics': return 'Pushing team metrics';
    case 'get_team_policy': return 'Reading team policy';
    case 'propose_policy_change': return 'Proposing a policy change';
    case 'get_away_mode': return 'Reading Away mode';
    case 'set_away_now': return 'Switching Away mode';
    case 'set_run_away_mode': return 'Setting Away mode on a run';
    case 'propose_away_mode_change': return 'Proposing an Away mode change';
    case 'track_run': return 'Tracking a run';
    case 'read_attachment': return `Reading ${(attachmentNames && attachmentNames[id]) || 'attachment'}`;
    case 'show_files': return 'Showing files';
    case 'open_tab': return 'Opening a tab';
    case 'screenshot_tab': return 'Taking a screenshot';
    case 'read_tab': return 'Reading a tab';
    case 'start_design': return 'Starting a design';
    case 'list_diff_comments': return id ? `Reading comments on ${id.slice(0, 12)}` : 'Reading diff comments';
    case 'add_diff_comment': return 'Writing a diff comment';
    case 'reply_to_diff_comment': return 'Replying to a diff comment';
    case 'resolve_diff_comment': return 'Updating a diff comment';
    case 'delete_diff_comment': return 'Deleting a diff comment';
    case 'list_memory': return 'Reading memory';
    case 'read_memory': return input?.name ? `Reading memory: ${input.name}` : 'Reading memory';
    case 'remember': return input?.name ? `Saving memory: ${input.name}` : 'Saving memory';
    case 'forget': return input?.name ? `Removing memory: ${input.name}` : 'Removing memory';
    case 'list_scripts': return 'Looking at scripts';
    case 'get_script': return input?.key ? `Reading script: ${input.key}` : 'Reading a script';
    case 'save_script': return input?.key ? `Saving script: ${input.key}` : 'Saving a script';
    case 'test_script': return input?.key ? `Testing script: ${input.key}` : 'Testing a script';
    case 'list_schedules': return 'Looking at schedules';
    case 'get_schedule': return 'Reading a schedule';
    case 'list_schedule_activity': return 'Reading schedule activity';
    case 'preview_schedule': return 'Working out the dates';
    case 'propose_schedule_change': return 'Proposing a schedule change';
    case 'pause_schedule': return 'Pausing a schedule';
    case 'resume_schedule': return 'Resuming a schedule';
    case 'skip_next_run': return 'Skipping the next run';
    case 'mark_schedule_activity_read': return 'Marking activity read';
    case 'list_task_sources': return 'Looking at task sources';
    case 'find_tasks': return input?.search ? `Searching tasks: ${String(input.search).slice(0, 40)}` : 'Searching tasks';
    case 'list_presets': return 'Looking at run presets';
    case 'get_task': return input?.id ? `Reading task ${String(input.id).slice(0, 40)}` : 'Reading a task';
    case 'list_models': return 'Looking at models';
    case 'get_providers': return 'Looking at providers';
    case 'test_provider': return input?.provider ? `Testing ${String(input.provider).slice(0, 20)}` : 'Testing a provider';
    case 'list_copilot_models': return 'Listing Copilot models';
    case 'propose_model_change': return 'Proposing a model change';
    case 'propose_clone_project': return 'Proposing a project clone';
    case 'propose_project_change': return 'Proposing a project';
    case 'propose_workspace_change': return 'Proposing a workspace change';
    case 'get_project_actions': return 'Looking at project actions';
    case 'get_workspace_stacks': return 'Looking at workspace stacks';
    case 'get_run_checkout': return input?.id ? `Checking the checkout of ${String(input.id).slice(0, 40)}` : 'Checking a run checkout';
    case 'list_running_actions': return 'Looking at running actions';
    case 'propose_actions_change': return 'Proposing an actions change';
    case 'list_mcp_servers': return 'Looking at MCP servers';
    case 'discover_mcp_servers': return 'Looking for MCP servers in other tools';
    case 'propose_mcp_change': return 'Proposing an MCP server change';
    case 'get_network_proxy': return 'Reading the corporate proxy';
    case 'test_network_proxy': return 'Testing the corporate proxy';
    case 'propose_network_proxy_change': return 'Proposing a proxy change';
    case 'propose_corporate_proxy_on': return 'Proposing to turn the corporate proxy on';
    case 'get_security_posture': return 'Reading the security setup';
    case 'get_execution_environments': return 'Reading the execution environments';
    case 'get_project_environment': return "Reading the project's sandbox environment";
    case 'propose_environment_spec_change': return 'Proposing an environment spec change';
    case 'propose_environment_build': return 'Proposing an environment build';
    case 'list_settings': return 'Reading settings';
    case 'change_setting': return input?.id ? `Changing ${String(input.id).slice(0, 40)}` : 'Changing a setting';
    case 'pause_run': return 'Pausing a run';
    case 'resume_run': return 'Resuming a run';
    case 'propose_stop_run': return 'Preparing a stop';
    case 'send_direction': return 'Sending a direction';
    case 'propose_pull_request': return 'Preparing a pull request';
    case 'propose_changes': return 'Preparing a Changes card';
    case 'web_fetch': { let host = ''; try { host = new URL(String(input?.url ?? '')).hostname; } catch {} return host ? `Reading ${host}` : 'Reading a web page'; }
    case 'web_search': return 'Searching the web';
    case 'propose_web_access': return 'Asking to read a new site';
    case 'propose_scope_switch': return 'Asking which project';
    case 'ask_question': return 'Asking a question';
    case 'Skill': return typeof input?.skill === 'string' && input.skill ? `Using ${input.skill.slice(0, 80)}` : 'Using a skill';
    default: return `Using ${n}`;
  }
}

const SCRIPT_TOOL_NAMES = new Set(['list_scripts', 'get_script', 'save_script', 'test_script']);
const SCRIPT_PENDING_NOTE = 'waiting for you';

export function scriptToolKey(name, input = {}) {
  if (!SCRIPT_TOOL_NAMES.has(short(name))) return null;
  return typeof input?.key === 'string' ? input.key.trim().slice(0, 64) : '';
}

export function widgetResultNote(name, text, isError = false) {
  if (isError || !WIDGET_WRITE_TOOLS.has(name)) return null;
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.ok === true) return { widgets: parsed.changed === true ? 'changed' : 'unchanged' };
  if (parsed.ok !== false) return null;
  const codes = [...new Set((Array.isArray(parsed.errors) ? parsed.errors : [])
    .map((e) => (e && typeof e.code === 'string' ? e.code.slice(0, 32) : null)).filter(Boolean))].slice(0, 8);
  return { widgets: 'refused', codes };
}

export function scriptResultNote(name, text, isError = false) {
  const n = short(name);
  if (isError || (n !== 'save_script' && n !== 'test_script')) return null;
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.ok === true && parsed.pending === true) return n === 'save_script' ? { saved: SCRIPT_PENDING_NOTE } : { status: SCRIPT_PENDING_NOTE };
  if (n === 'save_script') return { saved: parsed.ok === true ? (parsed.created === true ? 'created' : 'updated') : 'not saved' };
  const r = parsed.ok === true && parsed.result && typeof parsed.result === 'object' ? parsed.result : null;
  if (!r) return { status: 'not run' };
  return {
    status: typeof r.status === 'string' ? r.status.slice(0, 16) : null,
    exitCode: Number.isInteger(r.exitCode) ? r.exitCode : null,
  };
}

export function createTurnReducer({
  onFrame,
  onLimit = null,
  redact = redactAskText,
  now = Date.now,
  setTimeout: setT = globalThis.setTimeout,
  clearTimeout: clearT = globalThis.clearTimeout,
  onProposal = null,
  onToolSeen = null,
  onWorkflowStart = null,
  onWorkflowResult = null,
  onScopeSwitch = null,
  onQuestion = null,
  onScheduleMutation = null,
  onTrackRun = null,
  onRunCommand = null,
  onShowFiles = null,
  onAwaySwitch = null,
  onChatAction = null,
  onCommentMutation = null,
  onWorktreeMutation = null,
  onMemoryMutation = null,
  onMemoryRead = null,
  onScriptMutation = null,
  onWidgetMutation = null,
  onComposerResult = null,
  onDesignAction = null,
  estimateLiveCost = null,
  attachmentNames = {},
  resolveCost = null,
  costBaseline = null,
  limits = ASK_LIMITS,
  emitWholeMessages = false,
  ...cardHooks
} = {}) {
  const startedAt = now();
  const emit = (type, payload) => { try { onFrame({ type, ...payload }); } catch {} };

  const messages = new Map();
  let currentMainMsg = null;
  let splitEntry = null;
  const usageByMsg = new Map();
  let lastMainUsageMsg = null;
  let pending = '';
  let pendingSpoken = '';
  let timer = null;
  const blocks = [];
  const byId = new Map();
  const startAt = new Map();
  const fullInputs = new Map();
  const childTools = new Map();
  const labels = [];
  let lastLabel = null;
  let anyToolRan = false;
  let runningAgents = 0;
  let sawInit = false;
  let sawAssistant = false;
  let sawResult = false;
  let sessionId = null;
  let lastResult = null;
  const sessionTotals = sessionCostSeen(costBaseline);
  const turnSpans = new Map();
  let sessionCost = null;
  let mainModel = null;
  let reducerErrors = 0;
  let summary = null;
  let cliErrorText = '';
  const pendingHooks = [];
  const runHook = (hook, call) => {
    try {
      const ret = hook(call);
      if (ret && typeof ret.then === 'function') pendingHooks.push(ret.then(() => {}, () => { reducerErrors += 1; }));
    } catch { reducerErrors += 1; }
  };

  const label = (l) => { if (!l || l === lastLabel) return; lastLabel = l; labels.push(l); emit('ask-label', { label: l }); };
  const agentsLabel = () => (runningAgents > 0 ? `Running ${runningAgents} sub-agent${runningAgents === 1 ? '' : 's'}` : 'Thinking');
  const clipStr = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n)}…` : t; };
  const safeJson = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };
  const clipJson = (v, max) => { const s = safeJson(v); return s.length <= max ? v : { _truncated: true, preview: redactHead(s, max) }; };
  const msgEntry = (id) => { let e = messages.get(id); if (!e) { e = { deltas: '', blocks: [], split: null, textStarted: false, memo: null }; messages.set(id, e); } return e; };
  const splitOf = (e) => {
    const raw = e.blocks.length ? e.blocks.join('') : e.deltas;
    if (!e.memo || e.memo.raw !== raw) e.memo = { raw, ...splitSpoken(raw) };
    return e.memo;
  };
  const messageText = (e) => splitOf(e).text;
  const messageSpoken = (e) => splitOf(e).spoken;
  const mainText = () => [...messages.values()].map(messageText).filter(Boolean).join('\n\n');
  const usageSum = () => [...usageByMsg.values()].reduce((acc, { usage }) => add(acc, usage), ZERO());
  const noteUsage = (messageId, raw, final, main = false) => {
    if (!messageId || !raw || typeof raw !== 'object') return;
    const cur = usageByMsg.get(messageId);
    if (cur && cur.final && !final) return;
    usageByMsg.set(messageId, { usage: normalizeUsage(raw), final: !!final });
    if (main) lastMainUsageMsg = messageId;
  };
  const ctxOf = (u) => u.input + u.output + u.cacheRead + u.cacheCreation;
  const ctxNow = () => { const e = lastMainUsageMsg ? usageByMsg.get(lastMainUsageMsg) : null; return e ? ctxOf(e.usage) : null; };
  const resultModelUsage = () => (lastResult && lastResult.modelUsage && typeof lastResult.modelUsage === 'object' ? lastResult.modelUsage : null);
  const windowAt = (mu, key) => { const w = key ? mu[key]?.contextWindow : null; return Number.isInteger(w) && w > 0 ? w : null; };
  const ctxWindowNow = () => {
    const mu = resultModelUsage();
    return mu ? windowAt(mu, matchModelKey(mainModel, mu, { single: !mainModel })) : null;
  };
  const currentUsage = () => {
    const u = { ...(lastResult && lastResult.usage ? normalizeUsage(lastResult.usage) : usageSum()), ctx: ctxNow() };
    const w = ctxWindowNow();
    if (w) u.ctxWindow = w;
    return u;
  };
  const cliCost = () => {
    if (!lastResult) return null;
    if (isSessionTotal(lastResult)) {
      let share = 0;
      for (const [sid, span] of turnSpans) share = usdAdd(share, usdAdd(span.closed, usdDiff(sessionTotals.get(sid), span.base)));
      return share;
    }
    return typeof lastResult.costUsd === 'number' && Number.isFinite(lastResult.costUsd) ? lastResult.costUsd : null;
  };
  let costMemo = null;
  const currentCost = () => {
    const raw = cliCost();
    if (raw === null || !resolveCost) return raw;
    if (!costMemo || costMemo.src !== lastResult) {
      let v = raw;
      try { const r = resolveCost(raw, currentUsage()); if (Number.isFinite(r)) v = r; }
      catch {}
      costMemo = { src: lastResult, value: v };
    }
    return costMemo.value;
  };
  const costScale = () => {
    const raw = cliCost();
    if (raw === null || !(raw > 0)) return 1;
    const resolved = currentCost();
    return resolved === null ? 1 : resolved / raw;
  };
  // Why: Never add this to finish() or snapshot(): the cost ledger would book a guess as real spend.
  const liveEstimate = () => {
    if (typeof estimateLiveCost !== 'function' || cliCost() !== null) return null;
    try { const v = estimateLiveCost(currentUsage()); return Number.isFinite(v) ? v : null; }
    catch { return null; }
  };
  const emitUsage = () => emit('ask-usage', { usage: currentUsage(), costUsd: currentCost(), estimatedCostUsd: liveEstimate() });
  const flushDeltas = () => {
    if (timer !== null) { clearT(timer); timer = null; }
    if (pendingSpoken) {
      const spoken = redact(pendingSpoken);
      pendingSpoken = '';
      if (spoken) emit('ask-spoken', { text: spoken });
    }
    if (!pending) return;
    const text = redact(pending);
    pending = '';
    if (text) emit('ask-delta', { text });
  };
  const armBatch = () => {
    if (pending.length + pendingSpoken.length >= limits.deltaBatchChars) { flushDeltas(); return; }
    if (timer !== null) return;
    const id = setT(flushDeltas, limits.deltaBatchMs);
    if (pending || pendingSpoken) timer = id;
    else clearT(id);
  };
  const queueDelta = (t) => {
    if (pendingSpoken) flushDeltas();
    pending += t;
    armBatch();
  };
  const queueSpoken = (t) => {
    if (pending) flushDeltas();
    pendingSpoken += t;
    armBatch();
  };
  const queuePieces = (entry, { spoken, text }) => {
    if (spoken) queueSpoken(spoken);
    if (!text) return;
    if (!entry.textStarted) {
      entry.textStarted = true;
      if ([...messages.values()].some((x) => x !== entry && messageText(x))) queueDelta('\n\n');
    }
    queueDelta(text);
  };
  const endSplit = (entry) => {
    if (!entry || !entry.split) return;
    const split = entry.split;
    entry.split = null;
    if (splitEntry === entry) splitEntry = null;
    queuePieces(entry, split.end());
  };
  const upsertBlock = (block) => {
    if (block.id !== undefined && block.id !== null) byId.set(block.id, block);
    if (!blocks.includes(block)) blocks.push(block);
    emit(block.kind === 'card' ? 'ask-card' : 'ask-block', { block: clone(block) });
  };
  const appendLog = (agent, text) => {
    const max = limits.agentLogMaxLines;
    if (agent.log.length >= max) return;
    const t = Math.max(0, now() - (startAt.get(agent.id) ?? startedAt));
    agent.log.push(agent.log.length === max - 1 ? { t, text: '… more lines omitted' } : { t, text: redact(text) });
    upsertBlock(agent);
  };
  const elapsed = (id) => { const t0 = startAt.get(id); return t0 === undefined ? null : Math.max(0, now() - t0); };

  function mainMessage(id) {
    sawAssistant = true;
    if (!id) return null;
    // Why: Text can come before its message has an id; without this the answer would be stored twice.
    if (messages.has('__main__') && !messages.has(id)) {
      messages.set(id, messages.get('__main__'));
      messages.delete('__main__');
      currentMainMsg = id;
    }
    return msgEntry(id);
  }

  function onUsage(evt, isMain) {
    if (evt.phase === 'start') {
      if (isMain) {
        sawAssistant = true;
        currentMainMsg = evt.messageId;
        if (splitEntry && messages.get(evt.messageId) !== splitEntry) endSplit(splitEntry);
        if (evt.messageId) msgEntry(evt.messageId);
        noteUsage(evt.messageId, evt.usage, false, true);
      }
      return;
    }
    if (evt.phase === 'delta') {
      noteUsage(evt.messageId, evt.usage, true, isMain);
      if (isMain) { emitUsage(); return; }
      const agent = byId.get(evt.parentId);
      if (agent && agent.kind === 'agent' && evt.usage && typeof evt.usage === 'object') {
        agent.ctx = ctxOf(normalizeUsage(evt.usage));
        upsertBlock(agent);
      }
      return;
    }
    if (isMain && mainMessage(evt.messageId)) noteUsage(evt.messageId, evt.usage, false, true);
  }

  function onCliText(evt, isMain) {
    if (!isMain) return;
    sawAssistant = true;
    cliErrorText = cliErrorText ? `${cliErrorText}\n${evt.text}` : evt.text;
  }

  function onAssistantText(evt, isMain) {
    // Why: Without this, a helper's whole message is stored as part of the chat's answer.
    if (!isMain) return;
    if (evt.delta) {
      const id = currentMainMsg ?? '__main__';
      const entry = msgEntry(id);
      if (splitEntry && splitEntry !== entry) endSplit(splitEntry);
      if (!entry.split && !entry.deltas && !entry.blocks.length) { entry.split = createSpokenSplitter(); splitEntry = entry; }
      entry.deltas += evt.text;
      if (anyToolRan) label('Writing');
      queuePieces(entry, entry.split ? entry.split.push(evt.text) : { spoken: '', text: evt.text });
      return;
    }
    const entry = mainMessage(evt.messageId);
    if (!entry) return;
    endSplit(entry);
    if (emitWholeMessages && !entry.deltas && !entry.blocks.length) {
      const whole = (evt.blocks || []).join('');
      if (whole) {
        if (anyToolRan) label('Writing');
        const split = createSpokenSplitter();
        const a = split.push(whole);
        const b = split.end();
        queuePieces(entry, { spoken: a.spoken + b.spoken, text: a.text + b.text });
      }
    }
    for (const t of evt.blocks || []) entry.blocks.push(t);
  }

  function onToolCalls(evt, isMain) {
    if (isMain) sawAssistant = true;
    for (const c of evt.calls) {
      const input = c.input && typeof c.input === 'object' ? c.input : {};
      // Why: Below the skips, a call with no id would not count as outside text, and a run could start on its words.
      if (typeof onToolSeen === 'function') {
        try { onToolSeen({ name: c.name, input }); } catch { reducerErrors += 1; }
      }
      if (typeof c.toolUseId !== 'string') continue;
      if (isMain) {
        if (isAgentTool(c.name)) continue;
        flushDeltas();
        anyToolRan = true;
        startAt.set(c.toolUseId, now());
        fullInputs.set(c.toolUseId, input);
        label(labelForTool(c.name, input, attachmentNames));
        const scriptKey = scriptToolKey(c.name, input);
        upsertBlock({ kind: 'tool', id: c.toolUseId, name: c.name, input: clipJson(input, limits.blockIoMaxChars), status: 'running', durationMs: null,
          ...(scriptKey === null ? {} : { script: { key: scriptKey } }) });
        if (c.name === 'mcp__worca__propose_workflow' && typeof onWorkflowStart === 'function') {
          try { onWorkflowStart({ toolUseId: c.toolUseId, input }); } catch { reducerErrors += 1; }
        }
      } else {
        const agent = byId.get(evt.parentId);
        if (!agent || agent.kind !== 'agent') continue;
        childTools.set(c.toolUseId, { agentId: evt.parentId, t0: now(), name: c.name, input });
        appendLog(agent, isAgentTool(c.name) ? `→ Task ${clipStr(redact(String(input.description || '')), 60)}` : `→ ${short(c.name)} ${clipStr(redact(safeJson(input)), 120)}`);
      }
    }
  }

  function onSubAgent(evt, isMain) {
    if (!isMain || evt.via === 'notification') return;
    if (evt.event === 'spawn') {
      sawAssistant = true;
      flushDeltas();
      anyToolRan = true;
      startAt.set(evt.toolUseId, now());
      runningAgents += 1;
      label(agentsLabel());
      upsertBlock({ kind: 'agent', id: evt.toolUseId, label: clipStr(redact(String(evt.description || evt.subagentType || evt.name || '')), 80), type: evt.subagentType ?? null,
        model: evt.model ?? null, tokens: null, ctx: null, usage: null, costUsd: null, estimated: true, status: 'running', durationMs: null, log: [] });
      return;
    }
    const b = byId.get(evt.toolUseId);
    if (!b || b.kind !== 'agent') return;
    if (evt.event === 'ack') { upsertBlock(b); return; }
    runningAgents = Math.max(0, runningAgents - 1);
    if (typeof evt.resolvedModel === 'string') b.model = evt.resolvedModel;
    if (evt.usage && typeof evt.usage === 'object') b.usage = normalizeUsage(evt.usage);
    if (Number.isFinite(evt.tokens)) b.tokens = evt.tokens;
    else if (b.usage) b.tokens = b.usage.input + b.usage.output + b.usage.cacheRead + b.usage.cacheCreation;
    if (!b.type && typeof evt.agentType === 'string') b.type = evt.agentType;
    if (Number.isFinite(evt.durationMs)) b.durationMs = evt.durationMs;
    if (b.durationMs === null) b.durationMs = elapsed(b.id);
    b.status = evt.event === 'error' ? 'error' : 'done';
    if (evt.event === 'error') b.error = clipStr(redact(String(evt.errorText ?? '')), limits.blockIoMaxChars);
    label(agentsLabel());
    upsertBlock(b);
  }

  function pokeCommentWrite(name, text, isError) {
    if (isError || !COMMENT_WRITE_TOOLS.has(name) || typeof onCommentMutation !== 'function') return;
    try {
      const parsed = JSON.parse(text);
      const runId = typeof parsed?.comment?.runId === 'string' ? parsed.comment.runId : null;
      if (runId) onCommentMutation({ runId });
    } catch {}
  }

  function pokeWorktreeMutation(name, input, isError) {
    if (isError || typeof onWorktreeMutation !== 'function' || !worktreeMutatingCall(name, input)) return;
    try { onWorktreeMutation({ tool: short(name) }); } catch {}
  }

  function pokeMemoryWrite(name, text, isError) {
    if (isError || !MEMORY_WRITE_TOOLS.has(name) || typeof onMemoryMutation !== 'function') return;
    try {
      const parsed = JSON.parse(text);
      const scope = typeof parsed?.scopeKey === 'string' ? parsed.scopeKey : null;
      const note = typeof parsed?.name === 'string' ? parsed.name : null;
      if (scope) onMemoryMutation({ scope, tool: short(name), ...(note ? { name: note } : {}) });
    } catch {}
  }

  function pokeMemoryRead(name, text, isError) {
    if (isError || name !== 'mcp__worca__read_memory' || typeof onMemoryRead !== 'function') return;
    try {
      const p = JSON.parse(text);
      if (p && typeof p.name === 'string') onMemoryRead({ scope: p.scope, projectKey: p.projectKey ?? null, name: p.name, layer: p.layer ?? null });
    } catch {}
  }

  function pokeScriptWrite(name, text, isError) {
    if (isError || !SCRIPT_WRITE_TOOLS.has(name) || typeof onScriptMutation !== 'function') return;
    try {
      const parsed = JSON.parse(text);
      if (!parsed || parsed.ok !== true || parsed.pending === true || typeof parsed.key !== 'string' || !parsed.key) return;
      onScriptMutation({ key: parsed.key, action: parsed.created === true ? 'created' : 'updated' });
    } catch {}
  }

  function pokeWidgetWrite(name, text, isError) {
    if (isError || !WIDGET_WRITE_TOOLS.has(name) || typeof onWidgetMutation !== 'function') return;
    try {
      const parsed = JSON.parse(text);
      if (!parsed || parsed.ok !== true || parsed.changed !== true || !Number.isInteger(parsed.rev)) return;
      onWidgetMutation({ rev: parsed.rev });
    } catch {}
  }

  function pokeScheduleWrite(name, isError) {
    if (isError || !SCHEDULE_WRITE_TOOLS.has(name) || typeof onScheduleMutation !== 'function') return;
    try { onScheduleMutation({ tool: short(name) }); } catch {}
  }

  function onToolResults(evt, isMain) {
    for (const r of evt.results) {
      if (typeof r.toolUseId !== 'string') continue;
      const c = { tool_use_id: r.toolUseId, is_error: r.isError };
      const text = r.text;
      if (!isMain) {
        const ct = childTools.get(c.tool_use_id);
        if (!ct) continue;
        childTools.delete(c.tool_use_id);
        const agent = byId.get(ct.agentId);
        if (agent) appendLog(agent, c.is_error ? `← error: ${clipStr(redact(String(text ?? '')), 120)}` : `← ok ${((now() - ct.t0) / 1000).toFixed(1)}s`);
        pokeCommentWrite(ct.name, text, c.is_error);
        pokeWorktreeMutation(ct.name, ct.input, c.is_error);
        pokeMemoryWrite(ct.name, text, c.is_error);
        pokeMemoryRead(ct.name, text, c.is_error);
        pokeScriptWrite(ct.name, text, c.is_error);
        pokeWidgetWrite(ct.name, text, c.is_error);
        pokeScheduleWrite(ct.name, c.is_error);
        if (CHAT_ACTION_TOOLS.has(ct.name) && !c.is_error && typeof onChatAction === 'function') {
          runHook(onChatAction, { toolUseId: c.tool_use_id, name: short(ct.name), input: ct.input ?? {}, text, isError: false, sub: true });
        }
        continue;
      }
      const b = byId.get(c.tool_use_id);
      if (!b || (b.kind !== 'tool' && b.kind !== 'agent')) continue;
      if (b.kind === 'agent') continue;
      b.status = c.is_error ? 'error' : 'done';
      b.durationMs = elapsed(b.id);
      if (c.is_error) b.error = clipStr(redact(String(text ?? '')), limits.blockIoMaxChars);
      const note = scriptResultNote(b.name, text, c.is_error);
      if (note) b.script = { ...(b.script || {}), ...note };
      const widgetNote = widgetResultNote(b.name, text, c.is_error);
      if (widgetNote) b.widgets = widgetNote;
      upsertBlock(b);
      if (PROPOSAL_NAMES.has(b.name) && typeof onProposal === 'function') {
        let childOk = null;
        try { const parsed = JSON.parse(text); childOk = typeof parsed?.ok === 'boolean' ? parsed.ok : null; } catch { childOk = null; }
        runHook(onProposal, { toolUseId: b.id, input: fullInputs.get(b.id) ?? {}, childOk, tool: short(b.name) });
      }
      if (b.name === 'mcp__worca__propose_workflow' && typeof onWorkflowResult === 'function') {
        runHook(onWorkflowResult, { toolUseId: b.id, input: fullInputs.get(b.id) ?? {}, text, isError: !!c.is_error });
      }
      const kind = KIND_BY_TOOL.get(b.name);
      if (kind && typeof cardHooks[kind.hook] === 'function') {
        const call = { toolUseId: b.id, ...(kind.tools.length > 1 ? { name: short(b.name) } : {}), input: fullInputs.get(b.id) ?? {} };
        if (kind.type !== 'script-approval') runHook(cardHooks[kind.hook], { ...call, text, isError: !!c.is_error });
        else if (waitsForCard(text, c.is_error)) runHook(cardHooks[kind.hook], call);
      }
      if (COMPOSER_CARD_TOOLS.has(b.name) && typeof onComposerResult === 'function') {
        runHook(onComposerResult, { toolUseId: b.id, name: b.name, text, isError: !!c.is_error });
      }
      if (DESIGN_ACTION_TOOLS.has(b.name) && typeof onDesignAction === 'function') {
        runHook(onDesignAction, { toolUseId: b.id, name: short(b.name), text, isError: !!c.is_error });
      }
      if (b.name === 'mcp__worca__propose_scope_switch' && typeof onScopeSwitch === 'function') {
        runHook(onScopeSwitch, { toolUseId: b.id, input: fullInputs.get(b.id) ?? {}, text, isError: !!c.is_error });
      }
      if (b.name === 'mcp__worca__ask_question' && typeof onQuestion === 'function') {
        runHook(onQuestion, { toolUseId: b.id, input: fullInputs.get(b.id) ?? {}, text, isError: !!c.is_error });
      }
      if (b.name === 'mcp__worca__track_run' && typeof onTrackRun === 'function') {
        runHook(onTrackRun, { toolUseId: b.id, input: fullInputs.get(b.id) ?? {}, text, isError: !!c.is_error });
      }
      if (b.name === 'mcp__worca__run_command' && typeof onRunCommand === 'function') {
        runHook(onRunCommand, { toolUseId: b.id, text, isError: !!c.is_error });
      }
      if ((b.name === 'mcp__worca__show_files' || b.name === 'mcp__worca__screenshot_tab') && typeof onShowFiles === 'function') {
        runHook(onShowFiles, { toolUseId: b.id, input: fullInputs.get(b.id) ?? {}, text, isError: !!c.is_error });
      }
      if ((b.name === 'mcp__worca__set_away_now' || b.name === 'mcp__worca__set_run_away_mode') && typeof onAwaySwitch === 'function') {
        runHook(onAwaySwitch, { toolUseId: b.id, input: fullInputs.get(b.id) ?? {}, text, isError: !!c.is_error });
      }
      if (CHAT_ACTION_TOOLS.has(b.name) && typeof onChatAction === 'function') {
        runHook(onChatAction, { toolUseId: b.id, name: short(b.name), input: fullInputs.get(b.id) ?? {}, text, isError: !!c.is_error });
      }
      pokeCommentWrite(b.name, text, c.is_error);
      pokeWorktreeMutation(b.name, fullInputs.get(b.id), c.is_error);
      pokeMemoryWrite(b.name, text, c.is_error);
      pokeMemoryRead(b.name, text, c.is_error);
      pokeScriptWrite(b.name, text, c.is_error);
      pokeWidgetWrite(b.name, text, c.is_error);
      pokeScheduleWrite(b.name, c.is_error);
    }
  }

  function onResult(evt) {
    sawResult = true;
    lastResult = evt;
    if (typeof evt.sessionId === 'string') sessionId = evt.sessionId;
    if (isSessionTotal(evt)) {
      const sid = evt.sessionId;
      const cost = Number(evt.costUsd);
      const top = sessionTotals.get(sid);
      if (!turnSpans.has(sid)) turnSpans.set(sid, { base: top ?? null, closed: 0 });
      const span = turnSpans.get(sid);
      if (top == null || cost >= top) sessionTotals.set(sid, cost);
      else if (!evt.isError) {
        span.closed = usdAdd(span.closed, usdDiff(top, span.base));
        span.base = cost;
        sessionTotals.set(sid, cost);
      }
      sessionCost = { sessionId: sid, usd: sessionTotals.get(sid) };
    }
    emitUsage();
  }

  const normalize = createClaudeNormalizer();

  function handle(evt) {
    if (!evt || typeof evt !== 'object') return;
    if (!isNormalized(evt)) { for (const n of normalize(evt)) handle(n); return; }
    if (evt.type === 'compact' || evt.type === 'toolInput' || evt.type === 'thinking') return;
    if (evt.type === 'limit') { if (onLimit) onLimit(evt); return; }
    if (!labels.length) label('Thinking');
    const isMain = (evt.parentId ?? null) === null;
    switch (evt.type) {
      case 'session':
        if (typeof evt.sessionId === 'string') sessionId = evt.sessionId;
        if (evt.init) {
          sawInit = true;
          if (typeof evt.model === 'string' && evt.model) mainModel = evt.model;
        }
        return;
      case 'usage': return onUsage(evt, isMain);
      case 'text':
        if (evt.from === 'assistant') return onAssistantText(evt, isMain);
        if (evt.from === 'cli') return onCliText(evt, isMain);
        return;
      case 'tool': return onToolCalls(evt, isMain);
      case 'subagent': return onSubAgent(evt, isMain);
      case 'toolResult': return onToolResults(evt, isMain);
      case 'result': return onResult(evt);
      default: return;
    }
  }

  const terminal = () => {
    const subtype = lastResult && typeof lastResult.subtype === 'string' ? lastResult.subtype : null;
    const reason = /max_turns/.test(subtype ?? '') ? 'max_turns' : /max_budget/.test(subtype ?? '') ? 'max_budget' : null;
    return {
      status: reason ? 'stopped' : 'done',
      reason,
      resultSubtype: subtype,
      isError: !!(lastResult && lastResult.isError),
      errors: Array.isArray(lastResult?.errors) ? lastResult.errors.map(String) : [],
      numTurns: Number.isFinite(lastResult?.numTurns) ? lastResult.numTurns : null,
      durationMs: Number.isFinite(lastResult?.durationMs) ? lastResult.durationMs : Math.max(0, now() - startedAt),
    };
  };

  return {
    push(event) {
      if (summary) return;
      try { handle(event); } catch { reducerErrors += 1; }
    },
    flush: flushDeltas,
    async settle() {
      while (pendingHooks.length) await pendingHooks.splice(0).reduce((p, h) => p.then(() => h), Promise.resolve());
    },
    addBlock(block) {
      if (summary) { reducerErrors += 1; return null; }
      upsertBlock(block);
      return block;
    },
    textLength() {
      return mainText().length;
    },
    updateBlock(id, patch) {
      if (summary) { reducerErrors += 1; return null; }
      const b = byId.get(id);
      if (!b) return null;
      Object.assign(b, patch && typeof patch === 'object' ? patch : {});
      upsertBlock(b);
      return clone(b);
    },
    snapshot() {
      return {
        text: mainText(), blocks: blocks.map(clone), usage: currentUsage(), costUsd: currentCost(), sessionId, sessionCost,
        ...terminal(), sawInit, sawAssistant, sawResult, agents: blocks.filter((b) => b.kind === 'agent').length,
        runningAgents, labels: [...labels], reducerErrors, cliErrorText: cliErrorText || null,
      };
    },
    finish() {
      if (summary) return summary;
      for (const e of messages.values()) endSplit(e);
      flushDeltas();
      for (const b of blocks) {
        if ((b.kind === 'tool' || b.kind === 'agent') && b.status === 'running') {
          b.status = 'error';
          b.error = 'interrupted';
          b.durationMs = elapsed(b.id) ?? Math.max(0, now() - startedAt);
          upsertBlock(b);
        }
      }
      const agents = blocks.filter((b) => b.kind === 'agent');
      if (agents.length && lastResult) {
        const mu = resultModelUsage();
        for (const a of agents) {
          const w = a.model ? (mu ? windowAt(mu, matchModelKey(a.model, mu, { single: false })) : null) : ctxWindowNow();
          if (w) a.ctxWindow = w;
        }
        const est = estimateAgentCosts(agents, lastResult);
        const scale = costScale();
        agents.forEach((a, i) => {
          a.costUsd = est[i].costUsd == null ? null : Math.round(est[i].costUsd * scale * 1e6) / 1e6;
        });
      }
      const text = mainText() || splitSpoken(lastResult && !lastResult.isError && typeof lastResult.text === 'string' ? lastResult.text : '').text
        || [...messages.values()].map(messageSpoken).filter(Boolean).join('\n\n').trim();
      summary = {
        text: redact(text), blocks: blocks.map(clone), usage: currentUsage(), costUsd: currentCost(), sessionId, sessionCost,
        ...terminal(), sawInit, sawAssistant, sawResult, agents: agents.length, labels: [...labels], reducerErrors,
        cliErrorText: cliErrorText || null,
      };
      return summary;
    },
  };
}
