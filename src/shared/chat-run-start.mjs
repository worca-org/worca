import { cardTarget } from './run-card-body.mjs';
import { isObj } from './is.mjs';

export const RUN_START_MODES = Object.freeze(['auto', 'ask']);

export const RUN_START_LIMITS = Object.freeze({ perTurn: 3, perChatPerHour: 10, confirm: 120, startMs: 120_000 });

// Why: A new tool that returns outside text or a run's text must be listed here or below, or that text can start a run.
export const OUTSIDE_TOOLS = Object.freeze([
  'web_fetch', 'web_search', 'read_tab', 'screenshot_tab', 'find_tasks', 'get_task', 'run_command', 'wait_for', 'read_output',
  'list_blocks', 'test_script', 'discover_mcp_servers',
  'test_provider', 'test_network_proxy', 'list_copilot_models', 'list_endpoint_models', 'get_team_metrics',
  'list_team_metrics_runs', 'get_team_policy',
]);

const WORCA_PREFIX = 'mcp__worca__';
// Why: An engine tool not named here may bring in outside text: counted as inside, a run could start unasked.
const ENGINE_INSIDE = new Set(['Read', 'Grep', 'Glob', 'ToolSearch', 'Skill', 'Task', 'Agent', 'TodoWrite']);
const ENGINE_LISTING_RE = /__(list_mcp_resources|list_mcp_resource_templates)$/;
const OPEN_TAB_INSIDE = new Set(['files', 'terminal']);

const OUTSIDE_WHY = 'This chat read a web page or another outside source, so it asks first.';
const LIMIT_WHY = 'Several runs were started from this chat already, so this one asks first.';

export function toolReadsOutside(fullName, input = {}) {
  const name = typeof fullName === 'string' ? fullName : '';
  if (name.startsWith(WORCA_PREFIX)) {
    const tool = name.slice(WORCA_PREFIX.length);
    if (tool === 'open_tab') return !(isObj(input) && OPEN_TAB_INSIDE.has(input.kind));
    return OUTSIDE_TOOLS.includes(tool);
  }
  if (name.startsWith('mcp__')) return !ENGINE_LISTING_RE.test(name);
  return !ENGINE_INSIDE.has(name);
}

export const RUN_READER_TOOLS = Object.freeze({
  get_run: Object.freeze(['id']), track_run: Object.freeze(['id']), get_run_diff: Object.freeze(['id']),
  list_diff_comments: Object.freeze(['id']),
  get_run_progress: Object.freeze(['runId', 'id']), read_run_artifact: Object.freeze(['runId', 'id']),
  get_run_logs: Object.freeze(['runId', 'id']), get_step_transcript: Object.freeze(['runId', 'id']), get_run_timeline: Object.freeze(['runId', 'id']),
});

export function runReaderId(fullName, input = {}) {
  const name = typeof fullName === 'string' ? fullName : '';
  if (!name.startsWith(WORCA_PREFIX) || !isObj(input)) return null;
  const tool = name.slice(WORCA_PREFIX.length);
  if (!Object.hasOwn(RUN_READER_TOOLS, tool)) return null;
  for (const key of RUN_READER_TOOLS[tool]) {
    const v = typeof input[key] === 'string' ? input[key].trim() : '';
    if (v) return v;
  }
  return null;
}

export const RUN_COPY_TOOLS = Object.freeze({ show_files: Object.freeze(['files', 'runArtifacts']) });

const worcaTool = (fullName) => (typeof fullName === 'string' && fullName.startsWith(WORCA_PREFIX) ? fullName.slice(WORCA_PREFIX.length) : null);

const readsRuns = (fullName) => {
  const tool = worcaTool(fullName);
  return tool != null && (Object.hasOwn(RUN_READER_TOOLS, tool) || Object.hasOwn(RUN_COPY_TOOLS, tool));
};

export function runReaderIds(fullName, input = {}) {
  const one = runReaderId(fullName, input);
  if (one) return [one];
  const tool = worcaTool(fullName);
  if (tool == null || !Object.hasOwn(RUN_COPY_TOOLS, tool) || !isObj(input)) return [];
  const ids = new Set();
  for (const key of RUN_COPY_TOOLS[tool]) {
    for (const item of Array.isArray(input[key]) ? input[key] : []) {
      const v = isObj(item) ? item.runId : null;
      const id = v ? String(v).trim() : '';
      if (id) ids.add(id);
    }
  }
  return [...ids];
}

export const OUTSIDE_SOURCE_TYPES = Object.freeze(['plugin', 'github', 'azure']);
export const OUTSIDE_STARTERS = Object.freeze(['pr-watch']);
export const RUN_LINK_HOPS = 4;

const rowOutside = (row) => OUTSIDE_SOURCE_TYPES.includes(row.source_type) || OUTSIDE_STARTERS.includes(row.started_by);

function runLinks(row) {
  const out = [];
  if (typeof row.rerun_of === 'string' && row.rerun_of) out.push(row.rerun_of);
  let branch = row.branch;
  if (typeof branch === 'string') { try { branch = JSON.parse(branch); } catch { branch = null; } }
  if (!isObj(branch)) return out;
  const of = isObj(branch.roundOf) ? branch.roundOf.pipelineId : null;
  if (typeof of === 'string' && of) out.push(of);
  const resolves = isObj(branch.resolves) ? branch.resolves.runId : null;
  if (typeof resolves === 'string' && resolves) out.push(resolves);
  return out;
}

export function runRowFromOutside(row, rowOf = null) {
  if (!isObj(row)) return false;
  if (rowOutside(row)) return true;
  if (typeof rowOf !== 'function') return false;
  const queue = runLinks(row);
  const seen = new Set([row.id]);
  let hops = 0;
  while (queue.length > 0 && hops < RUN_LINK_HOPS) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    hops += 1;
    const r = rowOf(id);
    if (!isObj(r)) continue;
    if (rowOutside(r)) return true;
    queue.push(...runLinks(r));
  }
  return false;
}

export function threadReadOutside(thread, messages, { runFromOutside = null } = {}) {
  if (thread && thread.readOutside) return true;
  const judged = new Set();
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || !Array.isArray(m.blocks)) continue;
    for (const b of m.blocks) {
      if (!b || b.kind !== 'tool') continue;
      if (toolReadsOutside(b.name, b.input)) return true;
      if (typeof runFromOutside !== 'function' || !readsRuns(b.name)) continue;
      if (isObj(b.input) && b.input._truncated) return true;
      for (const id of runReaderIds(b.name, b.input)) {
        if (judged.has(id)) continue;
        judged.add(id);
        try { if (runFromOutside(id) === true) return true; } catch { return true; }
      }
    }
  }
  return false;
}

export function cardAwaitsPerson(block) {
  return Boolean(block) && block.state === 'proposed' && !block.starting;
}

export function cardNeedsPerson(card) {
  const c = isObj(card) ? card : {};
  if (c.warning || c.sourceWarning || (Array.isArray(c.warnings) && c.warnings.length > 0)) return { code: 'warning' };
  if (isObj(c.schedule)) return { code: 'schedule' };
  const target = cardTarget(c);
  if (target !== 'none' && target !== 'workspace' && !c.projectDir) return { code: 'folder' };
  return null;
}

const asCard = (code, why = '') => ({ start: 'card', code, why });

export function runStartVerdict({ mode, origin, channel = false, confirm = '', card, readOutside = false, tries = 0, triesThisHour = 0 } = {}) {
  if (mode !== 'auto') return asCard('setting');
  if (channel) return asCard('channel');
  if (origin !== 'person' && origin !== 'press') return asCard('event');
  if (typeof confirm === 'string' && confirm !== '') return asCard('confirm', confirm.trim().slice(0, RUN_START_LIMITS.confirm));
  if (readOutside) return asCard('outside', OUTSIDE_WHY);
  const needs = cardNeedsPerson(card);
  if (needs) return asCard(needs.code);
  if (tries >= RUN_START_LIMITS.perTurn || triesThisHour >= RUN_START_LIMITS.perChatPerHour) return asCard('limit', LIMIT_WHY);
  return { start: 'now' };
}
