// src/shared/chat-run-start.mjs — chat flow C2 (docs/chat.md): whether Worca starts a proposal the chat made by itself
// ("Worca presses Start", D1, D2) or posts its card for the person (D3). The verdict reads the setting, the chat's
// channel, who started the turn, the chat's own confirm, whether the chat read outside content, the card and the
// counts; the first match wins. Also: which tools answer with text from outside, the chat's mark, and what a card
// needs from the person. Pure, browser-safe.
import { cardTarget } from './run-card-body.mjs';

/** `settings.chat.runStart` (C1): 'auto' (the default) starts by itself, 'ask' always posts the card. */
export const RUN_START_MODES = Object.freeze(['auto', 'ask']);

/** perTurn: tries in one reply; perChatPerHour: tries in one chat in the last hour; confirm: the longest confirm line
 *  kept; startMs: how long the starter waits for the door (C5). */
export const RUN_START_LIMITS = Object.freeze({ perTurn: 3, perChatPerHour: 10, confirm: 120, startMs: 120_000 });

/** The Worca tools whose answer is text from outside: a web page, a search, a browser tab, a tracker's issue, a
 *  command's output, another MCP server's list, and the tools that answer with another server's text (a provider, a
 *  proxy, a model list, the team's server). `open_tab` is judged by its input (toolReadsOutside). */
export const OUTSIDE_TOOLS = Object.freeze([
  'web_fetch', 'web_search', 'read_tab', 'screenshot_tab', 'find_tasks', 'get_task', 'run_command', 'wait_for', 'read_output',
  'list_blocks', 'test_script', 'discover_mcp_servers',
  'test_provider', 'test_network_proxy', 'list_copilot_models', 'list_endpoint_models', 'get_team_metrics',
  'list_team_metrics_runs', 'get_team_policy',
]);

const WORCA_PREFIX = 'mcp__worca__';
/** An engine's own tools that read only what the chat may read anyway. Any other engine tool counts (its web and shell
 *  tools are denied today; if one ever runs, it counts). */
const ENGINE_INSIDE = new Set(['Read', 'Grep', 'Glob', 'ToolSearch', 'Skill', 'Task', 'Agent', 'TodoWrite']);
/** An engine's own listings of the chat's MCP servers (codex.mjs metaTools): names, not another server's text. */
const ENGINE_LISTING_RE = /__(list_mcp_resources|list_mcp_resource_templates)$/;
/** open_tab kinds that show the person's own files or terminal; a browser tab, or an input with no readable kind
 *  (a stored input cut at 2,048 characters), counts. */
const OPEN_TAB_INSIDE = new Set(['files', 'terminal']);

const OUTSIDE_WHY = 'This chat read a web page or another outside source, so it asks first.';
const LIMIT_WHY = 'Several runs were started from this chat already, so this one asks first.';

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Whether a tool call, by its full name and input, reads text from outside (C2). */
export function toolReadsOutside(fullName, input = {}) {
  const name = typeof fullName === 'string' ? fullName : '';
  if (name.startsWith(WORCA_PREFIX)) {
    const tool = name.slice(WORCA_PREFIX.length);
    if (tool === 'open_tab') return !(isObject(input) && OPEN_TAB_INSIDE.has(input.kind));
    return OUTSIDE_TOOLS.includes(tool);
  }
  if (name.startsWith('mcp__')) return !ENGINE_LISTING_RE.test(name);
  return !ENGINE_INSIDE.has(name);
}

/** Whether this chat read outside content before: its mark (C4), or a tool block of a reply stored before the mark
 *  existed whose name and stored input count. */
export function threadReadOutside(thread, messages) {
  if (thread && thread.readOutside) return true;
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || !Array.isArray(m.blocks)) continue;
    for (const b of m.blocks) {
      if (b && b.kind === 'tool' && toolReadsOutside(b.name, b.input)) return true;
    }
  }
  return false;
}

/** A card that waits for the person: proposed, and not being started by Worca (a cleared `starting` stays as null). */
export function cardAwaitsPerson(block) {
  return Boolean(block) && block.state === 'proposed' && !block.starting;
}

/** What a card needs from the person before anything runs: a warning line, a schedule of any kind, or a project whose
 *  folder is not known (what makes runBodyFromCard answer null). → null | { code }. A sequence card reads the same. */
export function cardNeedsPerson(card) {
  const c = isObject(card) ? card : {};
  if (c.warning || c.sourceWarning || (Array.isArray(c.warnings) && c.warnings.length > 0)) return { code: 'warning' };
  if (isObject(c.schedule)) return { code: 'schedule' };
  const target = cardTarget(c);
  if (target !== 'none' && target !== 'workspace' && !c.projectDir) return { code: 'folder' };
  return null;
}

const asCard = (code, why = '') => ({ start: 'card', code, why });

/**
 * C2's verdict, first match: the setting, a chat channel, a turn the person did not start ('press' is a widget
 * button press of the person's own turn), the chat's confirm, outside content, the card's needs, the counts.
 * → { start: 'now' } | { start: 'card', code, why } (`why` is the card's extra line; '' draws none).
 */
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
