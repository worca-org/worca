import { writeFile, mkdir, appendFile, readFile, access } from 'node:fs/promises';
import { constants as FS, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { mockShape } from '../auto/recipes.mjs';
import { loadAgentRegistry } from '../agent-registry.mjs';
import { extractChecklist } from '../../shared/review/checklist.mjs';
import { uncoveredTitle } from '../../shared/review/requirements-coverage.mjs';
import { extractText, extractResultCost } from './claude.mjs';
import { writeMockSurvey, writeMockUsage, writeMockSynthesis } from '../workspace-scan-mock.mjs';
import { safeEmit } from './spawn.mjs';
import { writeMockC4 } from '../c4-mock.mjs';
import { demoAskReply, demoChunks } from '../demo-scenario.mjs';
import { runMockDesign } from './mock-design.mjs';
import { abortError } from '../async-util.mjs';
import { parseJsonOr } from '../json-file.mjs';
import { validateDesignQuestions } from '../design/chat/design-payload.mjs';

export const MOCK_SPAWN_LOG_MAX = 500;
export const mockSpawnLog = [];
export function recordMockSpawn({ engine, sandbox, model, execEnv, resume } = {}) {
  mockSpawnLog.push({ engine: engine || 'claude', sandbox: sandbox ?? null, model: model ?? null,
    ...(execEnv ? { execEnv } : {}), ...(resume ? { resume } : {}) });
  if (mockSpawnLog.length > MOCK_SPAWN_LOG_MAX) mockSpawnLog.splice(0, mockSpawnLog.length - MOCK_SPAWN_LOG_MAX);
}

function parseMarkers(prompt, systemPrompt) {
  const markers = {};
  const scan = (txt) => {
    if (!txt) return;
    for (const line of String(txt).split(/\r?\n/)) {
      const m = line.match(/^\s*(MOCK_[A-Z_]+)\s*:\s*(.*)$/);
      if (m) {
        const key = m[1];
        if (markers[key] === undefined) markers[key] = m[2].trim();
      }
    }
  };
  scan(prompt);
  scan(systemPrompt);
  return markers;
}

const tryParseMockJson = (raw) => parseJsonOr(raw, null, { accept: 'object' });

async function mockFormBody(m, askPath) {
  const formBody = m.MOCK_ASK_FORM ? tryParseMockJson(m.MOCK_ASK_FORM) : null;
  if (formBody && m.MOCK_ASK_FORM_DATA && askPath) {
    const [file, key] = String(m.MOCK_ASK_FORM_DATA).split('#');
    const src = /^[A-Za-z0-9_.-]+$/.test(file || '')
      ? tryParseMockJson(await readFile(join(dirname(askPath), file), 'utf8').catch(() => ''))
      : null;
    const data = src && (key ? src[key] : src);
    if (data && typeof data === 'object') formBody.data = data;
  }
  return formBody;
}

async function ensureDir(filePath) {
  await mkdir(dirname(filePath), { recursive: true });
}

async function exists(p) {
  try {
    await access(p, FS.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function emitLog(onEvent, text) {
  safeEmit(onEvent, { type: 'assistant', text, raw: { mock: true, text } });
  await new Promise((r) => setTimeout(r, 0));
}

export const MOCK_WRITER_ROLES = new Set([
  'clarify', 'planner-plan', 'refiner', 'decomposer', 'implementer', 'reviewer', 'plan-review', 'code-review',
  'workspace-scan', 'agent-gen', 'workspace-reviewer', 'manual-tests-checklist', 'manual-web-ui-testing', 'hindsight',
  'generic-producer', 'generic-verifier', 'deck-builder', 'deck-audit', 'deck-export',
  'workspace-usage', 'workspace-synth', 'c4-architect',
  'requirements-review',
]);

export const MOCK_ROLE_CLARIFY = 'clarify';
export const MOCK_ROLE_DECOMPOSER = 'decomposer';

const MOCK_FANOUT_ROLES = new Set([
  'planner-plan', 'refiner', 'implementer', 'plan-review',
  'workspace-reviewer', 'workspace-scan', 'workspace-usage', 'c4-architect',
]);

async function emitMockSubAgents(role, onEvent, signal) {
  if (!MOCK_FANOUT_ROLES.has(role)) return;
  const labels = ['investigate area A', 'investigate area B'];
  const types = ['general-purpose', 'Explore'];
  const ids = labels.map((_, i) => `mock_${role}_${i + 1}`);

  safeEmit(onEvent, {
    type: 'assistant',
    raw: { type: 'assistant', message: { content: [
      { type: 'tool_use', id: `mock_${role}_skill`, name: 'Skill', input: { skill: 'graphify' } },
      { type: 'tool_use', id: `mock_${role}_mcp`, name: 'mcp__plugin_playwright_playwright__browser_snapshot', input: {} },
    ] } },
  });
  safeEmit(onEvent, {
    type: 'assistant',
    raw: { type: 'assistant', message: { content: ids.map((id, i) => ({
      type: 'tool_use', id, name: 'Agent', input: { description: labels[i], subagent_type: types[i] },
    })) } },
  });
  await new Promise((r) => setTimeout(r, 0));
  abortIfNeeded(signal);
  safeEmit(onEvent, {
    type: 'assistant',
    raw: { type: 'assistant', parent_tool_use_id: ids[0], message: { content: [
      { type: 'tool_use', id: `${ids[0]}_s1`, name: 'Skill', input: { skill: 'brainstorming' } },
      { type: 'tool_use', id: `${ids[0]}_s2`, name: 'mcp__plugin_playwright_playwright__browser_navigate', input: { url: 'http://localhost' } },
      { type: 'tool_use', id: `${ids[0]}_s3`, name: 'mcp__plugin_playwright_playwright__browser_click', input: { ref: 'e1' } },
    ] } },
  });
  await new Promise((r) => setTimeout(r, 0));
  abortIfNeeded(signal);
  for (const id of ids) {
    safeEmit(onEvent, {
      type: 'user',
      raw: { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } },
    });
    await new Promise((r) => setTimeout(r, 0));
  }
}

export function emitRaw(onEvent, raw) {
  const cost = extractResultCost(raw);
  const text = extractText(raw);
  safeEmit(onEvent, { type: raw.type, raw, text: text || undefined, ...(cost != null ? { costUsd: cost } : {}) });
}

const ASK_CONTEXT_BLOCK_RE = /\[worca context\][\s\S]*?\[\/worca context\]\s*/;
const COMPOSER_CANVAS_BLOCK_RE = /\[composer canvas\][\s\S]*?\[\/composer canvas\]\s*/;
const ASK_HANDOFF_BLOCK_RE = /^Conversation so far in this chat\.[^\n]*\n(`{4,})text\n[\s\S]*?\n\1\n\n/;
const ASK_CHAT_CONTEXT_BLOCK_RE = /\s*\[chat context\][\s\S]*?\[\/chat context\]/;
const DESIGN_CHAT_BLOCK_RE = /\[design chat\][\s\S]*?\[\/design chat\]\s*/;

export const _testing = { holdFrame: null };
export function mockSlowMs() {
  const n = Number(process.env.WORCA_MOCK_SLOW_MS);
  return Number.isFinite(n) && n >= 50 && n <= 5000 ? Math.round(n) : 300;
}
function untilSettledOrAborted(p, signal) {
  if (!signal) return p;
  if (signal.aborted) return Promise.resolve();
  let onAbort;
  const aborted = new Promise((r) => { onAbort = r; signal.addEventListener('abort', onAbort, { once: true }); });
  return Promise.race([Promise.resolve(p), aborted]).finally(() => signal.removeEventListener('abort', onAbort));
}

const REMEMBER_RE = /^\s*remember(\s+everywhere)?(?:\s+this\.|\s+that|:)?\s+(\S.*)/i;

async function mockRemember({ turnOrigin, answered, scope, projects }, [, everywhere, said]) {
  const [{ createAskTools }, { memoryToolFamily }, { readList }] = await Promise.all([import('../ask/tools.mjs'), import('../ask/memory-tools.mjs'), import('../memory/list.mjs')]);
  const workspaces = scope?.workspaceId ? [{ id: scope.workspaceId, projectKeys: projects.map(({ key }) => key) }] : [];
  const tools = createAskTools({ limits: {}, turnOrigin, answered, pinnedScope: () => scope, buildCatalog: async () => ({ projects, workspaces }), toolFamilies: [memoryToolFamily] });
  const where = everywhere || !scope ? 'everywhere' : 'project';
  const input = { where, text: said.trim().replace(/^./, (first) => first.toUpperCase()) };
  const answer = await tools.call('remember', input);
  if (answer.refused !== 'full') return { input, answer };
  const offer = readList(where === 'project' ? scope.projectKey : where).lines.slice(-2).map(({ text }) => text);
  return { input: { ...input, offer }, answer: await tools.call('remember', { ...input, offer }) };
}

async function mockAsk({ markers, prompt, cwd, onEvent, signal, resumeSessionId }) {
  const userText = String(prompt ?? '').replace(ASK_HANDOFF_BLOCK_RE, '').replace(ASK_CONTEXT_BLOCK_RE, '').replace(COMPOSER_CANVAS_BLOCK_RE, '').replace(ASK_CHAT_CONTEXT_BLOCK_RE, '').replace(DESIGN_CHAT_BLOCK_RE, '');
  const designBlock = (DESIGN_CHAT_BLOCK_RE.exec(String(prompt ?? '')) || [''])[0];
  let card = {};
  try { card = markers.MOCK_ASK_CARD ? JSON.parse(markers.MOCK_ASK_CARD) : {}; } catch { card = {}; }
  if (!card || typeof card !== 'object' || Array.isArray(card)) card = {};
  const { planFirst: planPair, ...cardRest } = card;
  card = cardRest;
  const fail = /\bMOCK_FAIL\b/.test(userText);
  const maxTurns = /\bMOCK_MAX_TURNS\b/.test(userText);
  const maxBudget = /\bMOCK_MAX_BUDGET\b/.test(userText);
  const slow = /\bMOCK_SLOW\b/.test(userText);
  const wfEvent = /^\s*\[worca event\] workflow card (card_[0-9a-f]{8}) (?:(declined)|saved as (\S+) "([^"]*)"; thenRun=(true|false))/.exec(userText);
  const tmEvent = /^\s*\[worca event\] (?:metrics|policy|model|mcp) card (card_[0-9a-f]{8}) (applied|declined|failed)/.exec(userText);
  const trEvent = /\[worca event\] terminal block (t-[0-9a-f]{10}:\d+) exited (\S+?);/.exec(userText);
  const metrics = !wfEvent && !tmEvent && !trEvent && /\bmetrics\b/i.test(userText)
    && /\b(?:stop|start|turn|toggle|switch|record\w*|route|change|enable|disable|set)\b/i.test(userText);
  const scEvent = /^\s*\[worca event\] schedule card (card_[0-9a-f]{8}) (applied|declined|failed)/.exec(userText);
  const scId = /\b(sch_[0-9a-f]{8}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i.exec(userText);
  const scChange = !wfEvent && !tmEvent && !trEvent && !scEvent && !!scId && /\b(?:run now|move|delete|cancel|edit|change)\b/i.test(userText);
  const scNew = !wfEvent && !tmEvent && !trEvent && !scEvent && !scChange && /\bschedul/i.test(userText);
  const policy = !wfEvent && !tmEvent && !trEvent && !metrics && !scEvent && !scNew && !scChange && /\bpolicy\b/i.test(userText)
    && /\b(?:raise|lower|set|change|edit|make|cap)\b/i.test(userText);
  const taskKey = !wfEvent && !tmEvent && !trEvent && !scEvent && /\b(?:issue|ticket|bug|task)\b/i.test(userText) ? /\b([A-Z][A-Z0-9]+-\d+)\b/.exec(userText) : null;
  const wantsAuto = /\bauto\b/i.test(userText);
  const workflow = !wfEvent && !tmEvent && !trEvent && !metrics && !policy && !scNew && !scChange && !taskKey && /\bworkflow\b/i.test(userText);
  const agents = !wfEvent && !tmEvent && !trEvent && /\bagents?\b/i.test(userText);
  const modelAdd = !wfEvent && !tmEvent && !trEvent && !scEvent && /\bllama\b/i.test(userText) && /\b(?:add|register)\b/i.test(userText);
  const modelRemove = !wfEvent && !tmEvent && !trEvent && !scEvent && !modelAdd ? /\bremove model ([A-Za-z0-9._-]+)/i.exec(userText) : null;
  const qEvent = /^\s*\[worca event\] question card (card_[0-9a-f]{8}) answered: (.*)$/m.exec(userText);
  const qChoice = !qEvent && /\bMOCK_CHOICE\b/.test(userText);
  const qText = !qEvent && !qChoice && /\bMOCK_TEXT_Q\b/.test(userText);
  const planFirst = !!(planPair && typeof planPair.planning === 'string' && typeof planPair.build === 'string')
    && !/^\s*\[worca event\]/.test(userText) && /\bplans? (?:it )?first\b/i.test(userText);
  const propose = !planFirst && !wfEvent && !tmEvent && !trEvent && !scEvent && !workflow && !metrics && !policy && !scNew && !scChange && !modelAdd && !modelRemove && !qEvent && !qChoice && !qText && (!!taskKey || /\b(propose|start|run)\b/i.test(userText));
  const proposal = () => {
    if (!taskKey) return { ...card, ...(wantsAuto ? { workflowId: 'wf_auto' } : {}) };
    const { brief: _brief, ...rest } = card;
    return { ...rest, ...(wantsAuto ? { workflowId: 'wf_auto' } : {}), source: { plugin: 'mock-source', sourceId: 'mock', taskId: taskKey[1] }, note: 'mock: the run reads the issue when it starts' };
  };
  const taskFrames = (MSG) => (taskKey ? [
    atool(MSG, 'toolu_mock_sources', 'mcp__worca__list_task_sources', {}),
    uresult('toolu_mock_sources', JSON.stringify({ sources: [{ plugin: 'mock-source', sourceId: 'mock', displayName: 'Mock Tasks' }] })),
    atool(MSG, 'toolu_mock_find', 'mcp__worca__find_tasks', { plugin: 'mock-source', sourceId: 'mock', search: taskKey[1] }),
    uresult('toolu_mock_find', JSON.stringify({ tasks: [{ id: taskKey[1], title: 'Mock task' }] })),
  ] : []);

  const SID = resumeSessionId || 'mock-session-ask-1';
  const USAGE = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const firstLine = userText.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
  const ANSWER = `[mock] ${firstLine.slice(0, 200)}`;
  const init = { type: 'system', subtype: 'init', session_id: SID, cwd, model: 'mock', permissionMode: 'dontAsk',
    tools: ['Task', 'mcp__worca__list_runs', 'mcp__worca__get_run', 'mcp__worca__propose_run', 'mcp__worca__propose_workflow', 'mcp__worca__propose_metrics_change', 'mcp__worca__propose_policy_change', 'mcp__worca__get_away_mode', 'mcp__worca__set_away_now', 'mcp__worca__set_run_away_mode', 'mcp__worca__propose_away_mode_change'],
    mcp_servers: [{ name: 'worca', status: 'connected' }], plugins: [], skills: [], slash_commands: [], agents: [], uuid: 'mock-uuid-init' };
  const mstart = (id) => ({ type: 'stream_event', event: { type: 'message_start', message: { id, model: 'mock', role: 'assistant', content: [], usage: USAGE } }, parent_tool_use_id: null, session_id: SID });
  const delta = (t) => ({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } }, parent_tool_use_id: null, session_id: SID });
  const mdelta = { type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: USAGE }, parent_tool_use_id: null, session_id: SID };
  const atext = (id, t) => ({ type: 'assistant', message: { id, model: 'mock', role: 'assistant', content: [{ type: 'text', text: t }], usage: USAGE }, parent_tool_use_id: null, session_id: SID });
  const atool = (id, toolId, name, input, ptu = null) => ({ type: 'assistant', message: { id, model: 'mock', role: 'assistant', content: [{ type: 'tool_use', id: toolId, name, input, caller: { type: 'direct' } }], usage: USAGE }, parent_tool_use_id: ptu, session_id: SID });
  const uresult = (toolId, text, ptu = null, extra = {}) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: [{ type: 'text', text }] }] }, parent_tool_use_id: ptu, session_id: SID, ...extra });
  const result = (over = {}) => ({ type: 'result', subtype: 'success', is_error: false, duration_ms: 10, duration_api_ms: 8, num_turns: 1, session_id: SID, total_cost_usd: 0,
    usage: USAGE, modelUsage: {}, permission_denials: [], terminal_reason: 'completed', result: ANSWER, ...over });
  const MSG1 = 'msg_mock_ask_1';
  const MSG2 = 'msg_mock_ask_2';
  let replyText = ANSWER;
  const memory = tryParseMockJson(markers.MOCK_ASK_MEMORY);
  const toRemember = memory && REMEMBER_RE.exec(userText);

  const designCall = () => {
    if (/\bMOCK_DESIGN_CHAT\b/.test(userText)) return null;
    if (/\bMOCK_DESIGN_ASK\b/.test(userText)) {
      const input = { heading: 'Your turn: pick a tone', questions: [{ id: 'tone', text: 'Which tone?', why: 'It sets the copy.',
        options: [{ label: 'Plain', value: 'plain' }, { label: 'Playful', value: 'playful' }] }] };
      return { name: 'mcp__worca__design_questions', input, out: { ok: true, ...input, note: 'end your turn' } };
    }
    if (/\bMOCK_DESIGN_FIELDS\b/.test(userText)) {
      const input = { heading: 'A few things before the crew starts', fields: [
        { id: 'name', widget: 'text', label: 'What is the product called?', placeholder: 'Acme' },
        { id: 'tone', widget: 'select', label: 'Which tone fits?', help: 'It sets the copy and the type.', options: [
          { label: 'Plain', value: 'plain', description: 'Short sentences, no jokes.', recommended: true },
          { label: 'Playful', value: 'playful', description: 'Lighter, with a wink.' }] },
        { id: 'parts', widget: 'multiselect', label: 'Which parts should the page have?', style: 'chips', options: [
          { label: 'Pricing', value: 'pricing' }, { label: 'FAQ', value: 'faq' }, { label: 'Team', value: 'team' }] },
        { id: 'density', widget: 'slider', label: 'How dense should it be?', min: 1, max: 5, step: 1, default: 2, minLabel: 'Airy', maxLabel: 'Dense' },
        { id: 'dark', widget: 'toggle', label: 'Dark theme' },
        { id: 'jokes', widget: 'textarea', label: 'Anything it must not joke about?', required: false, showWhen: { tone: 'playful' } },
        { id: 'note', widget: 'note', text: 'You can change any of this after the first build.' }] };
      const checked = validateDesignQuestions(input);
      return { name: 'mcp__worca__design_questions', input, out: checked.ok ? { ok: true, ...checked.value, note: 'end your turn' } : checked };
    }
    if (/^sections: none yet$/m.test(designBlock)) {
      return { name: 'mcp__worca__start_design_build', input: { brief: firstLine },
        out: { ok: true, requested: { kind: 'design-start', brief: firstLine }, note: 'n' } };
    }
    const pin = (/^- pin 1: section "([^"]+)"/m.exec(designBlock) || [])[1] || null;
    const input = { instruction: firstLine, sections: pin ? [pin] : [], needsLead: !pin };
    return { name: 'mcp__worca__change_design', input, out: { ok: true, requested: { kind: 'design-change', ...input }, note: 'n' } };
  };
  const designFrames = () => {
    const status = (/ status (\S+) · version/.exec(designBlock) || [])[1] || 'unknown';
    const pins = (designBlock.match(/^- pin \d+:/gm) || []).length;
    const call = designCall();
    replyText = `[mock] design status=${status} pins=${pins}`;
    const out = call
      ? [atool(MSG1, 'toolu_mock_design', call.name, call.input), uresult('toolu_mock_design', JSON.stringify(call.out)), mstart(MSG2)]
      : [];
    out.push(delta('[mock] '), delta(replyText.slice('[mock] '.length)), atext(call ? MSG2 : MSG1, replyText), mdelta, result({ result: replyText }));
    return out;
  };

  const demo = demoAskReply(userText);
  if (demo) {
    const text = demo.title || demo.answer;
    const usage = { ...USAGE, ...(demo.usage || {}) };
    const start = mstart(MSG1);
    start.event.message.usage = usage;
    const answer = atext(MSG1, text);
    answer.message.usage = usage;
    const demoFrames = [init, start, ...demoChunks(text).map(delta), answer,
      { ...mdelta, event: { ...mdelta.event, usage } },
      result({ result: text, usage, total_cost_usd: demo.costUsd || 0,
        modelUsage: { mock: { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cacheReadInputTokens: usage.cache_read_input_tokens || 0,
          cacheCreationInputTokens: usage.cache_creation_input_tokens || 0, costUSD: demo.costUsd || 0, contextWindow: 200000 } } })];
    safeEmit(onEvent, { type: 'session', sessionId: SID });
    for (const f of demoFrames) {
      abortIfNeeded(signal);
      emitRaw(onEvent, f);
      await new Promise((r) => setTimeout(r, f.type === 'stream_event' ? (demo.chunkMs ?? 60) : 0));
    }
    abortIfNeeded(signal);
    return { text, exitCode: 0 };
  }

  const frames = [init, mstart(MSG1)];
  if (fail) {
    frames.push(result({ subtype: 'error_during_execution', is_error: true, errors: ['mock failure'], terminal_reason: 'api_error', result: 'mock failure', num_turns: 0 }));
  } else if (maxTurns || maxBudget) {
    frames.push(delta('[mock] '), delta('partial'), atext(MSG1, '[mock] partial'),
      atool(MSG1, 'toolu_mock_1', 'mcp__worca__list_runs', {}), uresult('toolu_mock_1', '[]'));
    frames.push(maxTurns
      ? result({ subtype: 'error_max_turns', is_error: true, errors: ['Reached maximum number of turns (1)'], terminal_reason: 'max_turns', num_turns: 2, stop_reason: 'tool_use', result: undefined })
      : result({ subtype: 'error_max_budget_usd', is_error: true, errors: ['Reached maximum budget ($0.0001)'], terminal_reason: 'budget_exhausted', result: undefined }));
  } else if (toRemember) {
    const { input, answer } = await mockRemember(memory, toRemember);
    replyText = answer.say ? `[mock] ${answer.say}` : ANSWER;
    frames.push(atool(MSG1, 'toolu_mock_remember', 'mcp__worca__remember', input), uresult('toolu_mock_remember', JSON.stringify(answer)),
      mstart(MSG2), delta('[mock] '), delta(replyText.slice('[mock] '.length)), atext(MSG2, replyText), mdelta, result({ result: replyText }));
  } else if (designBlock) {
    frames.push(...designFrames());
  } else {
    let answerMsg = MSG1;
    if (agents) {
      frames.push(
        atool(MSG1, 'toolu_mock_task', 'Agent', { description: 'count runs', subagent_type: 'general-purpose', prompt: 'count the runs' }),
        atool('msg_mock_child_1', 'toolu_mock_child_1', 'mcp__worca__list_runs', {}, 'toolu_mock_task'),
        uresult('toolu_mock_child_1', '[]', 'toolu_mock_task'),
        uresult('toolu_mock_task', 'count: 0', null, { tool_use_result: {
          status: 'completed', agentId: 'mock-agent-1', agentType: 'general-purpose', content: [{ type: 'text', text: 'count: 0' }],
          resolvedModel: 'mock-haiku', totalDurationMs: 10, totalTokens: 1234, totalToolUseCount: 1,
          usage: { input_tokens: 1000, output_tokens: 234, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        } }),
      );
      answerMsg = MSG2;
    }
    if (workflow) {
      const shape = mockShape(userText, loadAgentRegistry(), { humanInLoop: true });
      const target = card.workspaceId ? { workspaceId: card.workspaceId } : { projectKey: card.projectKey || null };
      const targetName = card.workspaceId ? { workspaceName: null } : { projectName: null };
      const wfInput = { task: userText.slice(0, 2000), ...target, thenRun: /\brun\b/i.test(userText) };
      frames.push(delta('[mock] '), delta('building '), delta('a workflow'), atext(MSG1, 'Building a workflow card.'),
        atool(MSG1, 'toolu_mock_workflow', 'mcp__worca__propose_workflow', wfInput),
        uresult('toolu_mock_workflow', JSON.stringify({ ok: true, mode: 'task', ...target, ...targetName, name: shape.name, match: null,
          warnings: [], summary: '', shape, costUsd: 0, fingerprint: 'top-level: (mock)\nhints: mock', note: '', thenRun: wfInput.thenRun })));
      answerMsg = MSG2;
    }
    if (metrics) {
      const tmInput = { kind: 'record', projectKey: card.projectKey || null, record: false, note: 'mock: stop recording my runs here' };
      frames.push(delta('[mock] '), delta('proposing '), delta('a metrics change'), atext(MSG1, 'Proposing a metrics change card.'),
        atool(MSG1, 'toolu_mock_metrics', 'mcp__worca__propose_metrics_change', tmInput),
        uresult('toolu_mock_metrics', JSON.stringify({ ok: true, card: { type: 'metrics', ...tmInput } })));
      answerMsg = MSG2;
    }
    if (policy) {
      const usd = Number((/\$\s*(\d+(?:\.\d+)?)/.exec(userText) || [])[1] || 30);
      const tpInput = { kind: 'edit', projectKey: card.projectKey || null, set: [{ key: 'cost.pipelineLimitUsd', value: usd, kind: 'soft' }], note: 'mock: change the team per-pipeline cap' };
      frames.push(delta('[mock] '), delta('proposing '), delta('a policy change'), atext(MSG1, 'Proposing a policy change card.'),
        atool(MSG1, 'toolu_mock_policy', 'mcp__worca__propose_policy_change', tpInput),
        uresult('toolu_mock_policy', JSON.stringify({ ok: true, card: { type: 'policy', ...tpInput } })));
      answerMsg = MSG2;
    }
    if (scNew) {
      const every = /\bevery\b/i.test(userText);
      const input = { ...proposal(), ...(every ? { every: 'weekdays 02:00' } : { when: '+2m' }) };
      frames.push(...taskFrames(MSG1));
      frames.push(delta('[mock] '), delta('scheduling '), delta('a run'), atext(MSG1, every ? 'Scheduling it every weekday at 02:00.' : 'Scheduling it two minutes from now.'),
        atool(MSG1, 'toolu_mock_preview', 'mcp__worca__preview_schedule', every ? { every: 'weekdays 02:00' } : { when: '+2m' }),
        uresult('toolu_mock_preview', JSON.stringify({ ok: true, kind: every ? 'repeat' : 'once' })),
        atool(MSG1, 'toolu_mock_propose', 'mcp__worca__propose_run', input), uresult('toolu_mock_propose', JSON.stringify({ ok: true })));
      answerMsg = MSG2;
    }
    if (scChange) {
      const t = userText.toLowerCase();
      const action = /run now/.test(t) ? 'run_now' : /\bmove\b/.test(t) ? 'move' : /\bdelete\b/.test(t) ? 'delete' : /\bcancel\b/.test(t) ? 'cancel' : 'edit';
      const input = { id: scId[1], action, ...(action === 'move' ? { when: '+5m' } : action === 'edit' ? { every: 'weekdays 03:00' } : {}), note: 'mock: as asked' };
      frames.push(delta('[mock] '), delta('proposing '), delta('a schedule change'), atext(MSG1, 'Proposing a schedule change card.'),
        atool(MSG1, 'toolu_mock_sched', 'mcp__worca__propose_schedule_change', input), uresult('toolu_mock_sched', JSON.stringify({ ok: true })));
      answerMsg = MSG2;
    }
    if (scEvent) {
      const line = scEvent[2] === 'declined' ? 'Declined — nothing changed.' : scEvent[2] === 'failed' ? 'The change failed; check the error and try again.' : 'Done.';
      frames.push(delta('[mock] '), delta(scEvent[2]), atext(MSG1, line));
      answerMsg = MSG2;
    }
    if (trEvent) {
      frames.push(delta('[mock] '), delta('command'), atext(MSG1, `Command ${trEvent[1]} finished (exit ${trEvent[2]}).`));
      answerMsg = MSG2;
    }
    if (tmEvent) {
      const line = tmEvent[2] === 'declined' ? 'Declined — nothing changed.' : tmEvent[2] === 'failed' ? 'The change failed; check the error and try again.' : 'Applied.';
      frames.push(delta('[mock] '), delta(tmEvent[2]), atext(MSG1, line));
      answerMsg = MSG2;
    }
    if (wfEvent) {
      if (wfEvent[2] === 'declined') {
        frames.push(delta('[mock] '), delta('declined'), atext(MSG1, 'Declined. Want another auto workflow, tell me what to change, or pick a saved workflow?'));
      } else if (wfEvent[5] === 'true') {
        frames.push(delta('[mock] '), delta('proposing '), delta('a run'), atext(MSG1, `Proposing a run with "${wfEvent[4]}".`),
          atool(MSG1, 'toolu_mock_propose', 'mcp__worca__propose_run', { ...card, workflowId: wfEvent[3], brief: `Run with "${wfEvent[4]}"` }),
          uresult('toolu_mock_propose', JSON.stringify({ ok: true })));
      } else {
        frames.push(delta('[mock] '), delta('saved'), atext(MSG1, `Saved "${wfEvent[4]}". Say "run it" when you want a run with it.`));
      }
      answerMsg = MSG2;
    }
    if (modelAdd || modelRemove) {
      const mInput = modelAdd
        ? { kind: 'add_model', model: { id: 'local-llama', label: 'Local llama', upstream: { provider: 'openai', api: 'openai-chat', model: 'qwen', baseUrl: 'http://127.0.0.1:8080/v1', capabilities: { maxPromptTokens: 65536, maxOutputTokens: 8192 } } }, note: 'mock: a local llama.cpp server' }
        : { kind: 'remove_model', id: modelRemove[1], note: 'mock: as asked' };
      frames.push(delta('[mock] '), delta('proposing '), delta('a model change'), atext(MSG1, 'Proposing a model change card.'),
        atool(MSG1, 'toolu_mock_model', 'mcp__worca__propose_model_change', mInput), uresult('toolu_mock_model', JSON.stringify({ ok: true })));
      answerMsg = MSG2;
    }
    if (qChoice || qText) {
      const qInput = qChoice
        ? { answer: 'choice', question: 'Which branch should the run use?', options: [{ id: 'main', label: 'main' }, { id: 'dev', label: 'dev', description: 'the integration branch' }] }
        : { answer: 'text', question: 'What should the run focus on?', placeholder: 'one sentence' };
      frames.push(delta('[mock] '), delta('asking'), atext(MSG1, 'One question first.'),
        atool(MSG1, 'toolu_mock_question', 'mcp__worca__ask_question', qInput),
        uresult('toolu_mock_question', JSON.stringify({ ok: true, card: { type: 'question', ...qInput } })));
      answerMsg = MSG2;
    }
    if (qEvent) {
      frames.push(delta('[mock] '), delta('answered'), atext(MSG1, `Got it: ${qEvent[2].slice(0, 160)}`));
      answerMsg = MSG2;
    }
    if (planFirst) {
      const { brief = 'Mock run', workflowId: _single, ...target } = card;
      const input = { ...target, workflowId: planPair.build, plansFirst: { workflowId: planPair.planning, brief },
        size: { parts: 4, areas: 3, unknowns: 'some', untraced: 0, risk: 'low' } };
      frames.push(delta('[mock] '), delta('planning '), delta('it first'), atext(MSG1, 'I counted 4 parts in 3 areas, so this is planned first.'),
        atool(MSG1, 'toolu_mock_sequence', 'mcp__worca__propose_run_sequence', input), uresult('toolu_mock_sequence', JSON.stringify({ ok: true })));
      answerMsg = MSG2;
    }
    if (propose) {
      const confirm = /\bMOCK_CONFIRM\b/.test(userText) ? { confirm: 'This deletes the old tables.' } : {};
      const outside = /\bMOCK_OUTSIDE\b/.test(userText)
        ? [atool(MSG1, 'toolu_mock_web', 'mcp__worca__web_fetch', { url: 'https://example.com/' }), uresult('toolu_mock_web', JSON.stringify({ ok: true, text: 'Example Domain' }))] : [];
      frames.push(delta('[mock] '), delta('preparing '), delta('a run'), atext(MSG1, 'Preparing a run card.'), ...taskFrames(MSG1), ...outside,
        atool(MSG1, 'toolu_mock_propose', 'mcp__worca__propose_run', { ...proposal(), ...confirm }), uresult('toolu_mock_propose', JSON.stringify({ ok: true })));
      answerMsg = MSG2;
    }
    if (answerMsg !== MSG1) frames.push(mstart(answerMsg));
    frames.push(delta('[mock] '), delta(firstLine.slice(0, 200)), atext(answerMsg, ANSWER), mdelta);
    frames.push(result(agents
      ? { modelUsage: { 'mock-haiku': { inputTokens: 1000, outputTokens: 234, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0, canonicalModel: 'mock-haiku' } } }
      : {}));
  }

  safeEmit(onEvent, { type: 'session', sessionId: SID });
  for (const [i, f] of frames.entries()) {
    abortIfNeeded(signal);
    emitRaw(onEvent, f);
    const hold = slow && signal && typeof _testing.holdFrame === 'function' ? _testing.holdFrame(f, i) : null;
    await (hold && typeof hold.then === 'function'
      ? untilSettledOrAborted(hold, signal)
      : new Promise((r) => setTimeout(r, slow && !_testing.holdFrame ? mockSlowMs() : 0)));
  }
  abortIfNeeded(signal);
  if (fail || maxTurns || maxBudget) {
    const err = new Error(`claude exited with code 1: ${fail ? 'mock failure' : 'no stderr'}`);
    err.errorClass = null;
    throw err;
  }
  return { text: replyText, exitCode: 0 };
}

function abortIfNeeded(signal) {
  if (signal?.aborted) throw abortError('aborted');
}

export async function runMock({ cwd, systemPrompt, prompt, onEvent, signal, resumeSessionId, workspaceWriteTargets, permissionMode }) {
  abortIfNeeded(signal);
  const sysMarkers = parseMarkers('', systemPrompt);
  if (sysMarkers.MOCK_ROLE === 'ask' || permissionMode === 'dontAsk') {
    return mockAsk({ markers: sysMarkers, prompt, cwd, onEvent, signal, resumeSessionId });
  }
  if (String(sysMarkers.MOCK_ROLE || '').startsWith('design-')) {
    return runMockDesign({ role: sysMarkers.MOCK_ROLE, cwd, prompt, onEvent, signal, resumeSessionId, emit: (f) => emitRaw(onEvent, f) });
  }
  const m = parseMarkers(prompt, systemPrompt);
  const role = m.MOCK_ROLE || inferRole(prompt, systemPrompt);
  const cycle = Number(m.MOCK_CYCLE || '1') || 1;

  const sessionId = `mock-session-${role || 'unknown'}-c${cycle}`;
  safeEmit(onEvent, { type: 'session', sessionId });
  if (resumeSessionId) await emitLog(onEvent, `[mock] resumed session ${resumeSessionId}`);

  await emitLog(onEvent, `[mock] starting role=${role || 'unknown'} cycle=${cycle}`);
  abortIfNeeded(signal);

  if (m.MOCK_ASK && permissionMode !== 'dontAsk') {
    await ensureDir(m.MOCK_ASK);
    const formBody = await mockFormBody(m, m.MOCK_ASK);
    const body = formBody || {
      questions: [{ id: 'q1', question: `Mock question from ${role}?`, options: ['Option A', 'Option B'], allowFreeText: true }],
    };
    await writeFile(m.MOCK_ASK, JSON.stringify(body, null, 2) + '\n', 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${m.MOCK_ASK}`, raw: { mock: true, file: m.MOCK_ASK } });
    safeEmit(onEvent, { type: 'result', costUsd: 0, raw: { mock: true, type: 'result', total_cost_usd: 0 } });
    await emitLog(onEvent, `[mock] ${formBody ? 'form ask' : 'questions'} written; stopping for answers (role=${role})`);
    return { text: '[mock] asked questions', exitCode: 0 };
  }

  await mockMemoryFix(role, systemPrompt, onEvent);
  let text = `[mock] role ${role} complete`;
  if (m.MOCK_SPLIT_CHALLENGE) {
    text = await mockSplitChallenge(m, cycle, onEvent);
    safeEmit(onEvent, { type: 'result', costUsd: 0, raw: { mock: true, type: 'result', total_cost_usd: 0 } });
    return { text, exitCode: 0 };
  }
  switch (role) {
    case MOCK_ROLE_CLARIFY:
      text = await mockClarify(m, cycle, onEvent);
      break;
    case 'planner-plan':
      text = await mockPlannerPlan(m, onEvent, prompt);
      break;
    case 'refiner':
      text = await mockRefiner(m, cycle, onEvent);
      break;
    case MOCK_ROLE_DECOMPOSER:
      text = await mockDecomposer(m, onEvent);
      break;
    case 'implementer':
      text = await mockImplementer(m, cwd, onEvent, workspaceWriteTargets);
      break;
    case 'reviewer':
      text = await mockReviewer(m, cycle, onEvent);
      break;
    case 'plan-review':
      text = await mockPlanReview(m, cycle, onEvent, prompt);
      break;
    case 'code-review':
      text = await mockPlanReview(m, cycle, onEvent, '', { planChecklist: true });
      break;
    case 'workspace-scan':
      text = await mockWorkspaceSurvey(m, onEvent);
      break;
    case 'workspace-usage':
      text = await mockWorkspaceUsage(m, onEvent);
      break;
    case 'workspace-synth':
      text = await mockWorkspaceSynth(m, onEvent);
      break;
    case 'agent-gen':
      text = await mockAgentGen(m, onEvent);
      break;
    case 'workspace-reviewer':
      text = await mockWorkspaceReviewer(m, cycle, onEvent);
      break;
    case 'manual-tests-checklist':
      text = await mockManualTestsChecklist(m, onEvent);
      break;
    case 'manual-web-ui-testing':
      text = await mockManualWebUiTesting(m, cycle, onEvent);
      break;
    case 'hindsight':
      text = await mockHindsight(m, prompt, onEvent);
      break;
    case 'generic-producer':
      text = await mockGenericProducer(m, onEvent);
      break;
    case 'generic-verifier':
      text = await mockReviewer(m, cycle, onEvent);
      break;
    case 'deck-builder':
      text = await mockDeckBuilder(m, onEvent);
      break;
    case 'deck-audit':
      text = await mockDeckAudit(m, cycle, onEvent);
      break;
    case 'deck-export':
      text = await mockDeckExport(m, cycle, onEvent);
      break;
    case 'c4-architect':
      text = await mockC4Architect(m, cwd, onEvent);
      break;
    case 'requirements-review':
      text = await mockPlanReview(m, cycle, onEvent, prompt);
      break;
    default:
      await emitLog(onEvent, `[mock] no side effects for unknown role`);
      break;
  }

  abortIfNeeded(signal);
  await emitMockSubAgents(role, onEvent, signal);
  abortIfNeeded(signal);
  safeEmit(onEvent, { type: 'result', costUsd: 0, raw: { mock: true, type: 'result', total_cost_usd: 0 } });
  await emitLog(onEvent, `[mock] done role=${role}`);
  return { text, exitCode: 0 };
}

const FIX_FILE_RE = /"why": "one sentence"\}\] to (.+\.json)\. "now": null removes it\./;

async function mockMemoryFix(role, systemPrompt, onEvent) {
  const wanted = tryParseMockJson(process.env.WORCA_MOCK_MEMORY_FIX)?.[role];
  const file = wanted && FIX_FILE_RE.exec(String(systemPrompt ?? ''))?.[1];
  if (!file) return;
  await writeFile(file, JSON.stringify(wanted.fixes), 'utf8');
  safeEmit(onEvent, { type: 'tool_use', text: `wrote ${file}`, raw: { mock: true, file } });
  if (wanted.fail) throw Object.assign(new Error('claude exited with code 1: mock failure'), { errorClass: null });
}

function inferRole(prompt, systemPrompt) {
  const hay = `${prompt}\n${systemPrompt}`.toLowerCase();
  if (hay.includes('clarif')) return 'clarify';
  if (hay.includes('refine')) return 'refiner';
  if (hay.includes('review')) return 'reviewer';
  if (hay.includes('implement')) return 'implementer';
  if (hay.includes('plan')) return 'planner-plan';
  return 'unknown';
}

async function mockClarify(m, cycle, onEvent) {
  const out = m.MOCK_OUT;
  const hasPrior = Number(m.MOCK_PRIOR || '0') > 0;
  const formBody = out ? await mockFormBody(m, out) : null;
  const payload = formBody || (hasPrior
    ? { questions: [] }
    : {
        questions: [
          {
            id: 'invalid-input',
            question:
              'How should the feature handle invalid input — fail fast, coerce, or ignore?',
            options: [
              'Fail fast with a clear error',
              'Coerce to a safe default',
              'Ignore and continue',
              'Reject at the boundary',
            ],
            confidence: [70, 15, 5, 10],
            recommended: 'Fail fast with a clear error',
            allowFreeText: true,
          },
          {
            id: 'delete-behavior',
            question: 'Should delete be a hard delete or a soft delete?',
            options: ['Hard delete', 'Soft delete'],
            allowFreeText: true,
          },
        ],
      });
  await emitLog(
    onEvent,
    formBody ? '[mock] clarifier asking with a form' : hasPrior
      ? '[mock] planner has no further questions'
      : '[mock] planner asking one clarifying question',
  );
  if (!out) return '[mock] clarify: no MOCK_OUT given';
  await ensureDir(out);
  await writeFile(out, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  safeEmit(onEvent, { type: 'tool_use', text: `wrote ${out}`, raw: { mock: true, file: out } });
  return JSON.stringify(payload);
}

async function mockGenericProducer(m, onEvent) {
  const out = m.MOCK_OUT;
  await emitLog(onEvent, '[mock] generic producer writing output artifact');
  if (!out) return '[mock] generic-producer: no MOCK_OUT given';
  const body = out.endsWith('.json')
    ? JSON.stringify({ mock: true, note: 'generic artifact' }, null, 2) + '\n'
    : '# Mock artifact\n\nDeterministic generic producer output.\n';
  await ensureDir(out);
  await writeFile(out, body, 'utf8');
  safeEmit(onEvent, { type: 'tool_use', text: `wrote ${out}`, raw: { mock: true, file: out } });
  for (const extra of String(m.MOCK_OUTS || '').split('|').filter(Boolean)) {
    await ensureDir(extra);
    await writeFile(extra, extra.endsWith('.json') ? JSON.stringify({ mock: true, note: 'generic artifact' }, null, 2) + '\n'
      : '# Mock artifact\n\nDeterministic generic producer output.\n', 'utf8');
  }
  return `[mock] generic artifact written to ${out}`;
}

const PROOF_LINE_RE = /^- (([0-9a-f]{8})\/\S+)(?! \(found in a plan\)) /gm;

async function mockProofs(prompt) {
  const file = /`([^`\n]+finished-runs\.md)`/.exec(prompt)?.[1];
  const evidence = file ? await readFile(file, 'utf8').catch(() => '') : '';
  const firstOfRun = new Map();
  for (const [, id, run] of evidence.matchAll(PROOF_LINE_RE)) if (!firstOfRun.has(run)) firstOfRun.set(run, id);
  return firstOfRun.size < 3 ? [] : [...firstOfRun.values()].slice(0, 3);
}

function mockHindsightAnswer(proof) {
  const wanted = process.env.WORCA_MOCK_HINDSIGHT;
  if (wanted === undefined) {
    return JSON.stringify(proof.length
      ? { add: [{ text: 'Mock line: the tests of this project need a throwaway home.', proof, instead: null }], fix: [], say: 'One thing hurt in three runs.' }
      : { add: [], fix: [], say: 'Nothing to change.' });
  }
  const answer = tryParseMockJson(wanted);
  if (!Array.isArray(answer?.add)) return wanted;
  return JSON.stringify({ ...answer, add: answer.add.map((line) => ({ proof, ...line })) });
}

async function mockHindsight(m, prompt, onEvent) {
  await emitLog(onEvent, '[mock] hindsight judging the finished runs');
  const [answer, report] = [m.MOCK_OUT, ...String(m.MOCK_OUTS || '').split('|')];
  if (!answer) return '[mock] hindsight: no MOCK_OUT given';
  for (const [file, text] of [[answer, mockHindsightAnswer(await mockProofs(prompt))], [report, '# Mock report\n\nThe mock judged the finished runs.\n']]) {
    if (!file) continue;
    await ensureDir(file);
    await writeFile(file, text, 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${file}`, raw: { mock: true, file } });
  }
  return '[mock] hindsight: answer written';
}

const MOCK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const MOCK_KIT_FILES = ['deck-stage.js', 'deck-enhance.js', 'deck-export.js', 'deck-audit.js'];

const MOCK_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n'
  + '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n'
  + '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 1920 1080]>>endobj\n'
  + 'trailer<</Root 1 0 R>>\n%%EOF\n', 'latin1');

async function mockC4Architect(m, cwd, onEvent) {
  if (!m.MOCK_OUT) return '[mock] c4-architect: no MOCK_OUT given';
  const env = writeMockC4({ modelPath: m.MOCK_OUT, cwd });
  await emitLog(onEvent, `[mock] c4 architect ${env.created ? 'created' : 'updated'} ${env.path}`);
  safeEmit(onEvent, { type: 'tool_use', text: `wrote ${env.path}`, raw: { mock: true, file: m.MOCK_OUT } });
  return `[mock] C4 model ${env.created ? 'written' : 'updated'}: ${env.path}`;
}

async function mockDeckBuilder(m, onEvent) {
  const out = m.MOCK_OUT;
  if (!out) return '[mock] deck-builder: no MOCK_OUT given';
  const pdir = dirname(out);
  const deckDir = join(pdir, 'deck');
  await mkdir(deckDir, { recursive: true });
  const slides = ['Worca cuts review cost', 'Three loops, one gate', 'The ask'];
  const sections = slides.map((t, i) => `  <section data-label="${String(i + 1).padStart(2, '0')} · ${t}"><h1>${t}</h1>${i === 1 ? '<p data-step="1">Reveal one</p>' : ''}</section>`).join('\n');
  const html = (proof) =>
    '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><meta name="generator" content="OpenDeck 1.0.0"><title>Mock deck</title>' +
    '<style>section{font-size:48px}h1{font-size:72px}</style></head><body>\n' +
    `<deck-stage width="1920" height="1080"${proof ? ' noscale' : ''}>\n${proof ? sections.replace(/data-step="1"/g, 'data-step="1" class="step-visible"') : sections}\n</deck-stage>\n` +
    '<script type="application/json" id="speaker-notes">["", "", ""]</script>\n' +
    '<script src="deck-stage.js"></script>\n' + (proof ? '<script src="deck-audit.js"></script>\n' : '<script src="deck-enhance.js"></script>\n<script src="deck-export.js"></script>\n') +
    '</body></html>\n';
  await writeFile(join(deckDir, 'deck.html'), html(false), 'utf8');
  await writeFile(join(deckDir, 'proof.html'), html(true), 'utf8');
  for (const f of MOCK_KIT_FILES) await writeFile(join(deckDir, f), `/* mock ${f} */\n`, 'utf8');
  const manifest = '# Deck manifest\nMode: live   Slides: 3   Kit: 1.0.0\nDeck: deck/deck.html   Proof: deck/proof.html\n\n' +
    '| # | Title | Composition | Ground | Steps | Skipped |\n|---|---|---|---|---|---|\n' +
    slides.map((t, i) => `| ${i + 1} | ${t} | statement | dark | ${i === 1 ? 1 : 0} | no |`).join('\n') +
    '\n\n## Changed this cycle\n- first build\n';
  await ensureDir(out);
  await writeFile(out, manifest, 'utf8');
  safeEmit(onEvent, { type: 'tool_use', text: `wrote ${out}`, raw: { mock: true, file: out } });
  return `[mock] deck written to ${deckDir}`;
}

async function mockDeckExport(m, cycle, onEvent) {
  const jsonPath = m.MOCK_JSON;
  const mdPath = m.MOCK_OUT;
  if (!jsonPath && !mdPath) return '[mock] deck-export: no MOCK_JSON or MOCK_OUT given';
  const pdir = dirname(jsonPath || mdPath);
  const deckDir = join(pdir, 'deck');
  await mkdir(deckDir, { recursive: true });
  const src = await readFile(join(deckDir, 'deck.html'), 'utf8').catch(() => '<!DOCTYPE html>\n');
  const standalone = join(deckDir, 'deck.standalone.html');
  if (!existsSync(standalone)) {
    await writeFile(standalone,
      src.replace(/<script src="([^"]+)"><\/script>/g, (_m2, f) => `<script>/* inlined ${f} */</script>`), 'utf8');
  }
  await writeFile(join(deckDir, 'deck.pdf'), MOCK_PDF);
  const verdict = { issues: [], summary: '3 slides, 3 PDF pages, standalone has no external refs. task.md named no extra deliverable.' };
  if (jsonPath) { await ensureDir(jsonPath); await writeFile(jsonPath, `${JSON.stringify(verdict, null, 2)}\n`, 'utf8'); }
  if (mdPath) {
    await ensureDir(mdPath);
    await writeFile(mdPath, `# Deck export — cycle ${cycle}\n\n- deck/deck.pdf — 3 pages\n- deck/deck.standalone.html — self-contained\n\nNo blocking findings.\n`, 'utf8');
  }
  safeEmit(onEvent, { type: 'tool_use', text: `wrote ${join(deckDir, 'deck.pdf')}`, raw: { mock: true, file: join(deckDir, 'deck.pdf') } });
  return `[mock] deliverables written to ${deckDir}`;
}

async function mockDeckAudit(m, cycle, onEvent) {
  const jsonPath = m.MOCK_JSON;
  const mdPath = m.MOCK_OUT;
  if (!jsonPath && !mdPath) return '[mock] deck-audit: no MOCK_JSON or MOCK_OUT given';
  const pdir = dirname(jsonPath || mdPath);
  const shots = join(pdir, 'shots');
  await mkdir(shots, { recursive: true });
  for (let i = 1; i <= 3; i++) await writeFile(join(shots, `s${String(i).padStart(2, '0')}.png`), MOCK_PNG);
  const review = cycle <= 1
    ? { summary: '3 slides audited (mode live). 1 slide with clipped text. Screenshots in shots/.',
        issues: [{ severity: 'major', title: 'Slide 2: clipped text', detail: 'p (scrollWidth 1980 > clientWidth 1840)', location: 'deck/deck.html slide 2 (shots/s02.png)' }] }
    : { summary: '3 slides audited (mode live). No blocking facts. Screenshots in shots/.',
        issues: [{ severity: 'suggestion', title: 'Slide 3 has 4 words', detail: 'below the 30-word budget', location: 'shots/s03.png' }] };
  if (mdPath) {
    await ensureDir(mdPath);
    await writeFile(mdPath, `# Deck audit (cycle ${cycle})\n\n${review.summary}\n\n` + review.issues.map((i) => `- **[${i.severity}]** ${i.title} — ${i.detail}`).join('\n') + '\n', 'utf8');
  }
  if (jsonPath) {
    await ensureDir(jsonPath);
    await writeFile(jsonPath, JSON.stringify(review, null, 2) + '\n', 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${jsonPath}`, raw: { mock: true, file: jsonPath } });
  }
  return JSON.stringify(review);
}

export function mockChecklistPrefixes(prompt) {
  const out = [];
  for (const x of String(prompt || '').matchAll(/`R-([a-z]+)-1`/g)) if (!out.includes(x[1])) out.push(x[1]);
  return out;
}

async function mockSplitChallenge(m, cycle, onEvent) {
  let table = [];
  try { table = JSON.parse(process.env.WORCA_MOCK_SPLIT_CHALLENGE || '[]') || []; } catch { table = []; }
  const list = Array.isArray(table[0]) ? (table[cycle - 1] || []) : table;
  const roles = new Map();
  (Array.isArray(list) ? list : []).forEach((o, i) => {
    if (!o || typeof o.role !== 'string') return;
    roles.set(o.role, [...(roles.get(o.role) || []), { id: o.id || `c${cycle}-${i + 1}`, severity: o.severity || 'major',
      fix: o.fix || 'Merge the first two runs', status: o.status || 'open', ...(o.reason ? { reason: o.reason } : {}), ids: o.ids || [] }]);
  });
  const body = { roles: [...roles].map(([key, findings]) => ({ key, findings })) };
  await ensureDir(m.MOCK_SPLIT_CHALLENGE);
  await writeFile(m.MOCK_SPLIT_CHALLENGE, JSON.stringify(body, null, 2) + '\n', 'utf8');
  safeEmit(onEvent, { type: 'tool_use', text: `wrote ${m.MOCK_SPLIT_CHALLENGE}`, raw: { mock: true, file: m.MOCK_SPLIT_CHALLENGE } });
  return `[mock] split challenge round ${cycle}: ${list.length || 0} objection(s)`;
}

async function mockPlannerPlan(m, onEvent, prompt = '') {
  const out = m.MOCK_OUT;
  const base = m.MOCK_BASE || 'feature';
  await emitLog(onEvent, '[mock] planner writing initial plan with code snippet');
  if (!out) return '[mock] planner-plan: no MOCK_OUT given';
  const md = mockPlanMarkdown(base, 1, mockChecklistPrefixes(prompt));
  await ensureDir(out);
  await writeFile(out, md, 'utf8');
  safeEmit(onEvent, { type: 'tool_use', text: `wrote ${out}`, raw: { mock: true, file: out } });
  return `[mock] plan written to ${out}`;
}

export function mockPlanMarkdown(base, version, prefixes = []) {
  const checklists = prefixes.map((p) =>
    `## Mock checklist (${p})\n\n### Checklist\n\n- [ ] R-${p}-1 The mock feature rejects an empty input with a clear error.\n\n`).join('');
  return (
    `# Plan: ${base} (v${version})\n\n` +
    `## Overview\n\n` +
    `Deterministic mock plan for "${base}". Implements a small module using TDD.\n\n` +
    `## Steps\n\n` +
    `1. Write a failing test for the core function.\n` +
    `2. Implement the function until the test passes.\n` +
    `3. Refactor for clarity.\n\n` +
    `## Code Snippets\n\n` +
    '```js\n' +
    `// src/feature.mjs\n` +
    `export function feature(input) {\n` +
    `  if (input == null) throw new Error('input required');\n` +
    `  return String(input).trim();\n` +
    `}\n` +
    '```\n\n' +
    '```js\n' +
    `// test/feature.test.mjs\n` +
    `import { feature } from '../src/feature.mjs';\n` +
    `import assert from 'node:assert';\n` +
    `assert.equal(feature('  hi '), 'hi');\n` +
    '```\n\n' +
    checklists +
    `## Clarifications (Q&A)\n\n` +
    `- **Q:** How should the feature handle invalid input?\n` +
    `  - **A:** Fail fast with a clear error\n`
  );
}

async function mockRefiner(m, cycle, onEvent) {
  const out = m.MOCK_OUT;
  const jsonPath = m.MOCK_JSON;
  const base = m.MOCK_BASE || 'feature';
  await emitLog(onEvent, `[mock] refiner reviewing plan (cycle ${cycle})`);

  if (out) {
    let body = '';
    if (m.MOCK_IN && (await exists(m.MOCK_IN))) {
      try {
        body = await readFile(m.MOCK_IN, 'utf8');
      } catch {
        body = '';
      }
    }
    if (!body) body = mockPlanMarkdown(base, cycle + 1);
    const refined =
      body +
      `\n## Refinement notes (cycle ${cycle})\n\n` +
      `- Tightened error handling and added an edge-case test.\n`;
    await ensureDir(out);
    await writeFile(out, refined, 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${out}`, raw: { mock: true, file: out } });
  }

  const review =
    cycle <= 1
      ? {
          summary: 'Plan is mostly solid but one major gap remains.',
          issues: [
            {
              severity: 'major',
              title: 'Missing error-path test',
              detail: 'The plan does not test the invalid-input branch.',
              location: 'test/feature.test.mjs',
            },
            {
              severity: 'minor',
              title: 'Naming',
              detail: 'Consider a more descriptive function name.',
              location: 'src/feature.mjs',
            },
          ],
        }
      : {
          summary: 'No blocking issues remain.',
          issues: [
            {
              severity: 'minor',
              title: 'Doc comment',
              detail: 'Add a short JSDoc to the exported function.',
              location: 'src/feature.mjs',
            },
          ],
        };
  if (m.MOCK_FINDINGS) {
    const findings = await readFile(m.MOCK_FINDINGS, 'utf8').catch(() => '');
    review.addressed = (await mockDispositions(findings)) ?? [...findings.matchAll(FINDING_ID_RE)].map((x) => x[1]);
  }

  if (jsonPath) {
    await ensureDir(jsonPath);
    await writeFile(jsonPath, JSON.stringify(review, null, 2) + '\n', 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${jsonPath}`, raw: { mock: true, file: jsonPath } });
  }
  return JSON.stringify(review);
}

async function mockDecomposer(m, onEvent) {
  const out = m.MOCK_OUT;
  const tasksDir = m.MOCK_TASKS_DIR;
  if (!out || !tasksDir) return '[mock] decomposer: no MOCK_OUT / MOCK_TASKS_DIR given';
  await mkdir(tasksDir, { recursive: true });
  const phases = [
    { ordinal: 1, tasks: [
      { id: 'p1t1', title: 'Task one', file: 'tasks/p1-t1-task-one.md' },
      { id: 'p1t2', title: 'Task two', file: 'tasks/p1-t2-task-two.md' },
    ] },
    { ordinal: 2, tasks: [
      { id: 'p2t1', title: 'Task three', file: 'tasks/p2-t1-task-three.md' },
    ] },
  ];
  for (const ph of phases) {
    for (const t of ph.tasks) {
      await writeFile(join(tasksDir, t.file.replace(/^tasks\//, '')),
        `# ${t.title}\n\nSelf-contained mock task for phase ${ph.ordinal}.\n`, 'utf8');
    }
  }
  await writeFile(out, JSON.stringify({ phases }, null, 2) + '\n', 'utf8');
  await emitLog(onEvent, `[mock] decomposer wrote ${phases.length} phases`);
  return '[mock] decomposer complete';
}

const FINDING_ID_RE = /\*\*([a-z]+-\d+-\d+)\*\*/g;

async function mockDispositions(findingsText) {
  const path = [...String(findingsText || '').matchAll(/^Dispositions file: (.+)$/gm)].at(-1)?.[1]?.trim();
  if (!path) return null;
  const knob = (name) => { try { return JSON.parse(process.env[name] || 'null'); } catch { return null; } };
  const table = knob('WORCA_MOCK_DISPOSITIONS') || {};
  const round = Math.max(0, ...[...findingsText.matchAll(FINDING_ID_RE)].map(([, id]) => Number(id.split('-')[1]) || 0));
  const rawConflicts = knob('WORCA_MOCK_CONFLICTS');
  const conflicts = Array.isArray(rawConflicts)
    ? rawConflicts.filter((c) => c?.round === undefined || c.round === round).map(({ round: _r, ...c }) => c) : null;
  const dispositions = [];
  for (const [, id] of findingsText.matchAll(FINDING_ID_RE)) {
    const status = table[id] || 'fixed';
    if (status === 'omit') continue;
    dispositions.push(status === 'disputed' ? { id, status, reason: 'mock: the plan already covers this' } : { id, status: 'fixed' });
  }
  await ensureDir(path);
  await writeFile(path, JSON.stringify({ dispositions, ...(Array.isArray(conflicts) ? { conflicts } : {}) }, null, 2) + '\n', 'utf8');
  return dispositions.filter((d) => d.status === 'fixed').map((d) => d.id);
}

async function mockImplementer(m, cwd, onEvent, workspaceWriteTargets) {
  await emitLog(onEvent, '[mock] implementer applying plan via TDD (red-green-refactor)');
  if (m.MOCK_IN) await mockDispositions(await readFile(m.MOCK_IN, 'utf8').catch(() => ''));
  const targets = Array.isArray(workspaceWriteTargets) && workspaceWriteTargets.length
    ? workspaceWriteTargets
    : [cwd];
  const stamp = new Date().toISOString();
  const written = [];
  for (const target of targets) {
    const srcDir = join(target, 'src');
    const testDir = join(target, 'test');
    await mkdir(srcDir, { recursive: true });
    await mkdir(testDir, { recursive: true });

    const srcFile = join(srcDir, 'feature.mjs');
    const testFile = join(testDir, 'feature.test.mjs');

    const srcContent =
      `// generated by mock implementer @ ${stamp}\n` +
      `export function feature(input) {\n` +
      `  if (input == null) throw new Error('input required');\n` +
      `  return String(input).trim();\n` +
      `}\n`;
    if (await exists(srcFile)) {
      await appendFile(srcFile, `\n// fix pass @ ${stamp}\n`, 'utf8');
    } else {
      await writeFile(srcFile, srcContent, 'utf8');
    }

    const testContent =
      `// generated by mock implementer @ ${stamp}\n` +
      `import { feature } from '../src/feature.mjs';\n` +
      `import assert from 'node:assert';\n` +
      `assert.equal(feature('  hi '), 'hi');\n` +
      `assert.throws(() => feature(null));\n`;
    if (await exists(testFile)) {
      await appendFile(testFile, `\n// fix pass @ ${stamp}\n`, 'utf8');
    } else {
      await writeFile(testFile, testContent, 'utf8');
    }

    safeEmit(onEvent, { type: 'tool_use', text: `edited ${srcFile} and ${testFile}`, raw: { mock: true } });
    written.push({ srcFile, testFile });
  }
  if (written.length === 1) {
    return `[mock] implemented feature in ${written[0].srcFile} with test ${written[0].testFile}`;
  }
  return `[mock] implemented feature in ${written.length} member checkouts: ` +
    written.map((w) => w.srcFile).join(', ');
}

async function planChecklistReport(m, cycle) {
  let items = [];
  if (m.MOCK_IN) { try { items = extractChecklist(await readFile(m.MOCK_IN, 'utf8')); } catch { items = []; } }
  if (!items.length) return null;
  const met = (id) => ({ id, status: 'met', evidence: 'test/feature.test.mjs (mock)' });
  return items.map((it, i) => (cycle <= 1
    ? (i === 0 ? { id: it.id, status: 'unmet', evidence: 'mock: no test covers it yet' } : met(it.id))
    : (i === items.length - 1 && items.length > 1 ? { id: it.id, status: 'na', evidence: 'mock: does not apply here' } : met(it.id))));
}

async function mockReviewer(m, cycle, onEvent) {
  const mdPath = m.MOCK_OUT;
  const jsonPath = m.MOCK_JSON;
  await emitLog(onEvent, `[mock] reviewer reviewing git diff (cycle ${cycle})`);

  const review =
    cycle <= 1
      ? {
          summary: 'Implementation works but a major issue needs a fix.',
          issues: [
            {
              severity: 'major',
              title: 'Unhandled empty-string input',
              detail: 'feature("") returns "" but the plan expects a thrown error.',
              location: 'src/feature.mjs',
            },
          ],
        }
      : {
          summary: 'Looks good. Only a suggestion remains.',
          issues: [
            {
              severity: 'suggestion',
              title: 'Add a usage example',
              detail: 'A short example in the README would help.',
              location: 'README.md',
            },
          ],
        };

  const checklist = await planChecklistReport(m, cycle);
  if (checklist) review.checklist = checklist;

  if (mdPath) {
    const md =
      `# Implementation Review (cycle ${cycle})\n\n` +
      `## Summary\n\n${review.summary}\n\n` +
      `## Issues\n\n` +
      review.issues
        .map((i) => `- **[${i.severity}]** ${i.title} — ${i.detail} (\`${i.location}\`)`)
        .join('\n') +
      '\n';
    await ensureDir(mdPath);
    await writeFile(mdPath, md, 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${mdPath}`, raw: { mock: true, file: mdPath } });
  }
  if (jsonPath) {
    await ensureDir(jsonPath);
    await writeFile(jsonPath, JSON.stringify(review, null, 2) + '\n', 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${jsonPath}`, raw: { mock: true, file: jsonPath } });
  }
  return JSON.stringify(review);
}

const COMPONENT_PATH_RE = /([\w./-]+\.(?:mjs|js|jsx|tsx|vue|svelte))\b/;
const stemOf = (p) => p.split('/').pop().replace(/\.(?:mjs|js|jsx|tsx|vue|svelte)$/, '');

export function fitDuplicates(planText, briefText) {
  const comps = [];
  let inComponents = false;
  for (const line of String(briefText || '').split('\n')) {
    if (/^##\s/.test(line)) { inComponents = line.trim() === '## Components'; continue; }
    const m = inComponents && /^- /.test(line) ? COMPONENT_PATH_RE.exec(line.slice(2)) : null;
    if (m && m.index === 0) comps.push(m[1]);
  }
  const out = [];
  for (const line of String(planText || '').split('\n')) {
    if (!line.includes('(new)')) continue;
    for (const [, added] of line.matchAll(/`([\w./-]+\.(?:mjs|js|jsx|tsx|vue|svelte))`/g)) {
      if (/^test\/|\.test\./.test(added)) continue;
      const hit = comps.find((c) => c !== added && stemOf(added).includes(stemOf(c)));
      if (hit && !out.some((d) => d.existing === hit)) out.push({ existing: hit, added });
    }
  }
  return out;
}

function roleSeverity(role, cycle) {
  let table = {};
  try { table = JSON.parse(process.env.WORCA_MOCK_ROLE_REVIEW || '{}') || {}; } catch { table = {}; }
  const v = table?.[role]?.[String(cycle)];
  if (v && typeof v === 'object') {
    return { severity: v.severity || 'minor', requirement: typeof v.requirement === 'string' ? v.requirement : null,
      count: Number.isInteger(v.findings) && v.findings > 1 ? Math.min(v.findings, 4) : 1 };
  }
  return { severity: v || 'minor', requirement: null, count: 1 };
}

async function mockPlanReview(m, cycle, onEvent, prompt = '', { planChecklist = false } = {}) {
  const role = m.MOCK_PERSPECTIVE || null;
  if (role) {
    const { severity, requirement, count } = roleSeverity(role, cycle);
    const blocking = severity === 'critical' || severity === 'major';
    const ids = String(m.MOCK_CHECKLIST || '').split(',').map((s) => s.trim()).filter(Boolean);
    const dups = role === 'fit' && m.MOCK_IN ? fitDuplicates(await readFile(m.MOCK_IN, 'utf8').catch(() => ''), prompt) : [];
    const uncovered = role === 'requirements' && cycle <= 1
      ? new Set(String(process.env.WORCA_MOCK_DIFF_UNCOVERED || '').split(',').map((x) => x.trim()).filter((id) => ids.includes(id)))
      : new Set();
    const review = role === 'requirements'
      ? {
        summary: `[mock] requirements coverage, round ${cycle}`,
        issues: [...uncovered].map((id) => ({ severity: 'major', title: uncoveredTitle(id), section: id, fix: `Deliver ${id} in the diff.`, detail: 'mock' })),
        checklist: ids.map((id) => (uncovered.has(id) ? { id, status: 'unmet', evidence: 'not in the diff' } : { id, status: 'met', evidence: 'mock' })),
      }
      : dups.length
      ? {
        summary: `[mock] ${role} review, round ${cycle}`,
        issues: dups.map((d) => ({ severity: 'major', title: `Second component: ${d.added} repeats ${d.existing}`, section: 'Fit',
          fix: `Reuse ${d.existing} and drop ${d.added}.`, detail: 'mock' })),
        checklist: ids.map((id) => (id === 'R-fit-1'
          ? { id, status: 'unmet', evidence: `${dups[0].existing} already exists` }
          : { id, status: 'met', evidence: 'mock' })),
      }
      : {
        summary: `[mock] ${role} review, round ${cycle}`,
        issues: severity === 'none' ? [] : Array.from({ length: count }, (_, i) => ({ severity, title: `${role}: mock finding${i ? ` ${i + 1}` : ''}`,
          section: 'Testing', fix: 'Add the missing case.', detail: 'mock', ...(requirement ? { requirement } : {}) })),
        checklist: ids.map((id) => ({ id, status: blocking ? 'unmet' : 'met', evidence: 'mock' })),
      };
    if (planChecklist && role !== 'requirements') review.checklist = [...review.checklist, ...((await planChecklistReport(m, cycle)) || [])];
    await emitLog(onEvent, `[mock] ${role} role review (round ${cycle})`);
    if (m.MOCK_JSON) { await ensureDir(m.MOCK_JSON); await writeFile(m.MOCK_JSON, JSON.stringify(review, null, 2) + '\n', 'utf8'); }
    if (m.MOCK_OUT) { await ensureDir(m.MOCK_OUT); await writeFile(m.MOCK_OUT, `# ${role} findings (mock)\n`, 'utf8'); }
    return JSON.stringify(review);
  }
  const mdPath = m.MOCK_OUT;
  const jsonPath = m.MOCK_JSON;
  await emitLog(onEvent, `[mock] plan reviewer reviewing the plan (cycle ${cycle})`);

  const review =
    cycle <= 1
      ? {
          summary: 'Plan is close but one major gap blocks implementation.',
          issues: [
            {
              severity: 'major',
              title: 'Missing error-path coverage in the plan',
              detail: 'The plan does not specify a test for the invalid-input branch.',
              location: 'Steps / Code Snippets',
            },
          ],
        }
      : {
          summary: 'Plan is correct, complete, and testable.',
          issues: [
            {
              severity: 'suggestion',
              title: 'Add a short rationale',
              detail: 'A one-line rationale per step would aid the reviewer.',
              location: 'Overview',
            },
          ],
        };

  if (mdPath) {
    const md =
      `# Plan Review (cycle ${cycle})\n\n## Summary\n\n${review.summary}\n\n## Issues\n\n` +
      review.issues.map((i) => `- **[${i.severity}]** ${i.title} — ${i.detail} (\`${i.location}\`)`).join('\n') +
      '\n';
    await ensureDir(mdPath);
    await writeFile(mdPath, md, 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${mdPath}`, raw: { mock: true, file: mdPath } });
  }
  if (jsonPath) {
    await ensureDir(jsonPath);
    await writeFile(jsonPath, JSON.stringify(review, null, 2) + '\n', 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${jsonPath}`, raw: { mock: true, file: jsonPath } });
  }
  return JSON.stringify(review);
}

async function mockWorkspaceSurvey(m, onEvent) {
  if (!m.MOCK_OUT) return '[mock] workspace-scan: no MOCK_OUT given';
  const r = await writeMockSurvey({ briefPath: m.MOCK_IN, outPath: m.MOCK_OUT });
  await emitLog(onEvent, `[mock] workspace survey: ${r.investigated} investigated, ${r.skipped} skipped`);
  safeEmit(onEvent, { type: 'tool_use', text: `wrote ${m.MOCK_OUT}`, raw: { mock: true, file: m.MOCK_OUT } });
  return `[mock] workspace survey written to ${m.MOCK_OUT}`;
}

async function mockWorkspaceUsage(m, onEvent) {
  if (!m.MOCK_OUT) return '[mock] workspace-usage: no MOCK_OUT given';
  const r = await writeMockUsage({ briefPath: m.MOCK_IN, outPath: m.MOCK_OUT });
  await emitLog(onEvent, `[mock] workspace usage: ${Object.keys(r.doc.members).length} member(s), ${r.uses} use(s) confirmed`);
  safeEmit(onEvent, { type: 'tool_use', text: `wrote ${m.MOCK_OUT}`, raw: { mock: true, file: m.MOCK_OUT } });
  return `[mock] workspace usage written to ${m.MOCK_OUT}`;
}

async function mockWorkspaceSynth(m, onEvent) {
  if (!m.MOCK_OUT) return '[mock] workspace-synth: no MOCK_OUT given';
  const r = await writeMockSynthesis({ briefPath: m.MOCK_IN, outPath: m.MOCK_OUT });
  await emitLog(onEvent, `[mock] workspace synthesis: ${Object.keys(r.doc.roles).length} role(s) filled`);
  safeEmit(onEvent, { type: 'tool_use', text: `wrote ${m.MOCK_OUT}`, raw: { mock: true, file: m.MOCK_OUT } });
  return `[mock] workspace synthesis written to ${m.MOCK_OUT}`;
}

async function mockAgentGen(m, onEvent) {
  const name = m.MOCK_BASE || 'Custom Agent';
  await emitLog(onEvent, `DRAFTING agent metadata for ${name}`);
  const words = name.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.toLowerCase());
  const key = words.length
    ? words[0] + words.slice(1).map((w) => w[0].toUpperCase() + w.slice(1)).join('')
    : 'customAgent';
  const meta = {
    metaVersion: 2, key, displayName: name, description: `mock-generated agent for ${name}`,
    color: 'amber', runnerType: 'producer', domain: 'general', fanOut: false,
    asksQuestions: true, questionsLocked: false, questionsDefault: false, order: 99,
    inputs: [{ id: 'plan', type: 'md', label: 'Plan' }],
    outputs: [{ id: 'review', type: 'md', filename: 'review-{cycle}.md' }],
  };
  if (m.MOCK_OUT) {
    const md = `# Agent: ${name}\n\nYou are ${name} (deterministic mock body).\n\n`
      + '## Ports\n\n- `plan` (in, md) — the plan to review.\n- `review` (out, md) — the review this agent writes.\n';
    await ensureDir(m.MOCK_OUT);
    await writeFile(m.MOCK_OUT, md, 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${m.MOCK_OUT}`, raw: { mock: true, file: m.MOCK_OUT } });
  }
  if (m.MOCK_JSON) {
    await ensureDir(m.MOCK_JSON);
    await writeFile(m.MOCK_JSON, JSON.stringify(meta, null, 2) + '\n', 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${m.MOCK_JSON}`, raw: { mock: true, file: m.MOCK_JSON } });
  }
  return '[mock] agent draft written';
}

async function mockWorkspaceReviewer(m, cycle, onEvent) {
  const mdPath = m.MOCK_OUT;
  const jsonPath = m.MOCK_JSON;
  await emitLog(onEvent, `[mock] workspace reviewer synthesizing per-project reviews (cycle ${cycle})`);

  const review =
    cycle <= 1
      ? {
          summary: 'Across the member projects, two major issues need a fix before acceptance.',
          issues: [
            {
              severity: 'major',
              title: 'Unhandled empty-string input',
              detail: 'feature("") returns "" but the plan expects a thrown error.',
              location: 'project-a: src/feature.mjs',
            },
            {
              severity: 'major',
              title: 'Missing contract validation',
              detail: 'The consumer does not validate the provider response shape.',
              location: 'project-b: src/client.mjs',
            },
          ],
        }
      : {
          summary: 'All member projects look good. Only a suggestion remains.',
          issues: [
            {
              severity: 'suggestion',
              title: 'Add a usage example',
              detail: 'A short cross-project example in the README would help.',
              location: 'project-a: README.md',
            },
          ],
        };

  if (mdPath) {
    const md =
      `# Workspace Implementation Review (cycle ${cycle})\n\n` +
      `## Summary\n\n${review.summary}\n\n` +
      `## Issues (union across all member projects)\n\n` +
      review.issues
        .map((i) => `- **[${i.severity}]** ${i.title} — ${i.detail} (\`${i.location}\`)`)
        .join('\n') +
      '\n';
    await ensureDir(mdPath);
    await writeFile(mdPath, md, 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${mdPath}`, raw: { mock: true, file: mdPath } });
  }
  if (jsonPath) {
    await ensureDir(jsonPath);
    await writeFile(jsonPath, JSON.stringify(review, null, 2) + '\n', 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${jsonPath}`, raw: { mock: true, file: jsonPath } });
  }
  return JSON.stringify(review);
}

async function mockManualTestsChecklist(m, onEvent) {
  const out = m.MOCK_OUT;
  await emitLog(onEvent, '[mock] manual-tests author drafting checklist');
  if (!out) return '[mock] manual-tests-checklist: no MOCK_OUT given';
  const md =
    `# Manual Test Checklist\n\n` +
    `- [ ] App boots without errors — open the app; expect no console errors.\n` +
    `- [ ] Core flow works — exercise the new feature; expect the documented result.\n` +
    `- [ ] Invalid input is handled — submit bad input; expect a clear error.\n`;
  await ensureDir(out);
  await writeFile(out, md, 'utf8');
  safeEmit(onEvent, { type: 'tool_use', text: `wrote ${out}`, raw: { mock: true, file: out } });
  return `[mock] manual checklist written to ${out}`;
}

async function mockManualWebUiTesting(m, cycle, onEvent) {
  const mdPath = m.MOCK_OUT;
  const jsonPath = m.MOCK_JSON;
  await emitLog(onEvent, `[mock] manual web UI testing run (cycle ${cycle})`);
  const review =
    cycle <= 1
      ? {
          summary: 'One manual case failed in the live UI.',
          issues: [
            {
              severity: 'major',
              title: 'Core flow case failed',
              detail: 'The documented result did not appear when exercising the feature.',
              location: 'manual-tests-checklist.md',
            },
          ],
        }
      : {
          summary: 'All manual cases passed.',
          issues: [
            {
              severity: 'suggestion',
              title: 'Add an accessibility pass',
              detail: 'Consider a keyboard-only walkthrough next time.',
              location: 'manual-tests-checklist.md',
            },
          ],
        };
  if (mdPath) {
    const md =
      `# Manual Web UI Test Result (cycle ${cycle})\n\n## Summary\n\n${review.summary}\n\n## Issues\n\n` +
      review.issues.map((i) => `- **[${i.severity}]** ${i.title} — ${i.detail} (\`${i.location}\`)`).join('\n') +
      '\n';
    await ensureDir(mdPath);
    await writeFile(mdPath, md, 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${mdPath}`, raw: { mock: true, file: mdPath } });
  }
  if (jsonPath) {
    await ensureDir(jsonPath);
    await writeFile(jsonPath, JSON.stringify(review, null, 2) + '\n', 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${jsonPath}`, raw: { mock: true, file: jsonPath } });
  }
  return JSON.stringify(review);
}
