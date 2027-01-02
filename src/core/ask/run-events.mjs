import { PLAN_INDEX_FILE } from '../plan-index.mjs';
import { redactAskText } from './redact.mjs';
import { plainTags } from './card-event-text.mjs';
import { endSentence, reviewReasonText } from '../../shared/reviewer-stop-words.mjs';
import { CHANGED_NOTHING_CLAUSE } from '../../shared/run-sequence-words.mjs';

export const RUN_EVENT_LIMITS = Object.freeze({ toolCalls: 12, budgetUsd: 0.5, perRunPerHour: 6, perChatPerHour: 20 });
export const RUN_EVENT_SLOT_WAIT_MS = 600_000;
export const RUN_EVENT_RULE = 'Reply in at most three sentences, or not at all: what the run produced or why it stopped, then the one next step that fits, as a widget button or a card. Do not repeat what the run\'s card shows. Do not start, resume, pause or change anything yourself: nothing you propose here starts by itself, and a button you write here posts its card.';
export const PLAN_INDEX_SENTENCE = 'It is a plan index: one plan is built with propose_run and plan, several with propose_run_sequence and fromRun.';
export const PLAN_WIDGET_SENTENCE = 'A widget can list the plans, each row opening its file, with one button that carries that proposal.';
export const RUN_EVENT_NOT_APPLIED = 'Not applied: a reply to a run event does not act. Ask again in this chat.';
export const RUN_EVENT_PARENT_REFUSED = Object.freeze(['change_setting', 'pause_run', 'resume_run', 'send_direction']);

const ALLOWED_THOUGH_NOBODY_ASKED = {
  reads: [
    'get_run', 'get_run_diff', 'get_run_progress', 'get_run_logs', 'get_step_transcript', 'get_run_timeline', 'get_run_checkout', 'list_runs', 'list_run_artifacts', 'read_run_artifact',
    'list_running_actions', 'list_people',
    'read_attachment', 'list_diff_comments', 'list_worktrees', 'list_blocks', 'read_output', 'read_file', 'grep', 'glob',
    'list_projects', 'get_project_profile', 'list_workflows', 'get_workflow', 'get_agent', 'list_presets', 'list_scripts', 'get_script', 'list_models',
    'get_providers', 'get_network_proxy', 'list_mcp_servers', 'get_project_actions', 'get_workspace_stacks', 'get_away_mode',
    'list_settings', 'list_task_sources', 'list_schedules', 'get_schedule',
    'list_schedule_activity', 'preview_schedule', 'get_design', 'get_canvas',
    'get_security_posture', 'get_execution_environments', 'get_project_environment', 'get_secrets_status',
  ],
  postsACardForThePerson: [
    'propose_run', 'propose_run_sequence', 'propose_workflow', 'propose_scope_switch', 'propose_stop_run',
    'propose_pull_request', 'propose_changes', 'propose_metrics_change', 'propose_policy_change', 'propose_away_mode_change',
    'propose_schedule_change', 'propose_model_change', 'propose_network_proxy_change', 'propose_corporate_proxy_on',
    'propose_clone_project', 'propose_project_change', 'propose_workspace_change', 'propose_actions_change',
    'propose_mcp_change', 'propose_web_access', 'propose_environment_spec_change', 'propose_environment_build',
  ],
  showsInThisChat: ['show_files', 'set_widgets', 'get_widgets'],
};

const REFUSED_AS_NOBODY_ASKED = {
  changesSomething: [
    'change_setting', 'pause_run', 'resume_run', 'send_direction', 'pause_schedule', 'resume_schedule', 'skip_next_run',
    'mark_schedule_activity_read', 'set_away_now', 'set_run_away_mode', 'push_team_metrics', 'remember', 'forget',
    'save_script', 'add_diff_comment', 'reply_to_diff_comment', 'resolve_diff_comment', 'delete_diff_comment', 'track_run',
    'git', 'open_worktree', 'remove_worktree',
  ],
  runsSomething: ['run_command', 'wait_for', 'stop_command', 'test_script', 'test_provider', 'test_network_proxy'],
  startsWorkOrAsks: [
    'start_design', 'start_design_build', 'change_design', 'design_questions', 'edit_canvas', 'build_workflow', 'draft_agent',
    'draft_script', 'ask_question',
  ],
  callsOut: [
    'web_fetch', 'web_search', 'open_tab', 'screenshot_tab', 'read_tab', 'list_copilot_models', 'list_endpoint_models',
    'list_branches', 'find_tasks', 'get_task', 'get_team_metrics', 'list_team_metrics_runs', 'get_team_policy',
    'discover_mcp_servers',
  ],
};

export const RUN_EVENT_TOOLS_ALLOWED = Object.freeze(Object.values(ALLOWED_THOUGH_NOBODY_ASKED).flat());
export const RUN_EVENT_TOOLS_REFUSED = Object.freeze(Object.values(REFUSED_AS_NOBODY_ASKED).flat());

const ALLOWED = new Set(RUN_EVENT_TOOLS_ALLOWED);

export function runEventToolAllowed(name) {
  return typeof name === 'string' && ALLOWED.has(name);
}

export function runEventToolDeps() {
  return { runEventToolAllowed, runEventNotApplied: RUN_EVENT_NOT_APPLIED };
}

export function capTurnLimits(base, cap, { priced }) {
  return {
    ...base,
    maxTurns: Math.min(base.maxTurns, cap.toolCalls),
    maxBudgetUsd: priced ? Math.min(base.maxBudgetUsd ?? Infinity, cap.budgetUsd) : base.maxBudgetUsd,
  };
}

const TITLE_MAX = 120;
const LINE_MAX = 300;
const LINES_MAX = 8;
const LINES_TOTAL_MAX = 2000;
const MESSAGE_MAX = 300;
const OPEN_TITLE_MAX = 80;
const OPEN_NAMED_MAX = 12;
const ASSUMED_LINE_MAX = 160;
const FILES_MAX = 12;
const UNLISTED_KINDS = new Set(['result', 'prompt']);

function flat(v) {
  return plainTags(redactAskText(v).replace(/\s+/g, ' ').trim());
}

function clip(s, n) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
const known = (v) => Number.isInteger(v) && v >= 0;

function outcomeLines(facts) {
  const out = [];
  const pr = facts.pr && typeof facts.pr === 'object' ? facts.pr : null;
  const url = pr && typeof pr.url === 'string' ? flat(pr.url) : '';
  if (url) {
    const state = typeof pr.state === 'string' ? flat(pr.state).toLowerCase() : '';
    out.push(`Pull request: ${url}${state ? ` (${state})` : ''}.`);
  }
  const c = facts.change && typeof facts.change === 'object' ? facts.change : null;
  if (c && known(c.added) && known(c.removed) && known(c.files)) {
    out.push(`Changed: +${c.added} −${c.removed} in ${c.files} ${c.files === 1 ? 'file' : 'files'}.`);
  }
  return out;
}

function askedLines(event) {
  const q = event.question && typeof event.question === 'object' ? event.question : {};
  const out = [`[worca event] run ${flat(event.pipelineId)} "${clip(flat(event.title), TITLE_MAX)}" asks the person: ${flat(q.heading)}.`];
  let total = 0;
  for (const raw of (Array.isArray(q.lines) ? q.lines : []).slice(0, LINES_MAX)) {
    const line = `- ${clip(flat(raw), LINE_MAX)}`;
    if (total + line.length + (total ? 1 : 0) > LINES_TOTAL_MAX) break;
    total += line.length + (total ? 1 : 0);
    out.push(line);
  }
  out.push('The question is on its own card in this chat; only the person answers it.');
  return out;
}

function assumedLines(list) {
  const assumed = Array.isArray(list) ? list : [];
  if (!assumed.length) return [];
  const named = assumed.slice(0, OPEN_NAMED_MAX).map((t) => `- ${clip(flat(t), ASSUMED_LINE_MAX)}`);
  const rest = assumed.length - named.length;
  return ['The plans assume the following, and the person has not confirmed it. Always reply, and list each point for the person, whatever the sentence limit says:',
    ...named, ...(rest > 0 ? [`- and ${rest} more, under "Assumptions" in the plans`] : [])];
}

function endedLines(event, facts) {
  const how = event.status === 'failed'
    ? (flat(event.message) ? `failed: ${clip(flat(event.message), MESSAGE_MAX)}` : 'failed')
    : event.status === 'stopped' ? 'stopped' : 'done';
  const out = [`[worca event] run ${flat(event.pipelineId)} "${clip(flat(event.title), TITLE_MAX)}" ended: ${how}.`];
  const resultFile = typeof facts.resultFile === 'string' && facts.resultFile ? facts.resultFile : null;
  if (resultFile) out.push(`Result file: ${flat(resultFile)}.`);
  if (resultFile === PLAN_INDEX_FILE) {
    out.push(PLAN_INDEX_SENTENCE);
    if (facts.widgets === true) out.push(PLAN_WIDGET_SENTENCE);
    const open = Array.isArray(facts.openPlans) ? facts.openPlans : [];
    if (open.length) {
      const titles = open.slice(0, OPEN_NAMED_MAX).map((t) => clip(flat(t), OPEN_TITLE_MAX)).join(', ');
      out.push(`${open.length} of its plans have open points: ${titles}. Tell the person before you offer to build.`);
    }
    out.push(...assumedLines(facts.assumed));
  }
  out.push(...outcomeLines(facts));
  const files = (Array.isArray(facts.files) ? facts.files : [])
    .filter((f) => f && typeof f.relPath === 'string' && f.relPath && !UNLISTED_KINDS.has(f.kind));
  const listed = files.slice(0, FILES_MAX);
  const more = files.length - listed.length + count(facts.more);
  if (listed.length) {
    out.push(`Files: ${listed.map((f) => `${flat(f.relPath)} (${flat(f.kind)})`).join(', ')}${more ? `, and ${more} more (list_run_artifacts)` : ''}`);
  }
  return out;
}

function sequenceStoppedLines(event) {
  const head = `[worca event] run sequence ${flat(event.sequenceId)} "${clip(flat(event.title), TITLE_MAX)}" stopped`;
  if (event.grow) return [`${head}: ${flat(event.text)}`, 'Its card offers the answers; only the person decides.', ...assumedLines(event.assumed)];
  const why = event.reason === 'stopped' && typeof event.reviewReason === 'string' ? clip(reviewReasonText(flat(event.reviewReason)), LINE_MAX) : '';
  const how = why ? `it was stopped by the reviewer: ${endSentence(why)}` : event.reason === 'stopped' ? 'it was stopped.' : event.reason === 'not-started' ? 'it could not start.' : event.reason === 'no-changes' ? `it ${CHANGED_NOTHING_CLAUSE}.` : 'it failed.';
  const member = `"${clip(flat(event.memberTitle), TITLE_MAX)}": ${how}`;
  if (event.planning) return [`${head} at its planning run, ${member}`, 'Its card offers Retry and Cancel the rest; only the person decides.'];
  const waiting = count(event.waiting);
  return [
    `${head} at run ${count(event.position)} of ${count(event.total)}, ${member}`,
    waiting === 0 ? 'It was the last run.' : waiting === 1 ? '1 run after it waits.' : `${waiting} runs after it wait.`,
    'Its card offers Retry, Skip and Cancel the rest; only the person decides.',
  ];
}

function sequencePlannedLines(event) {
  return [`[worca event] run sequence ${flat(event.sequenceId)} "${clip(flat(event.title), TITLE_MAX)}" has its plans, and the runs that build them are queued.`,
    ...assumedLines(event.assumed)];
}

function sequenceEndedLines(event) {
  const skipped = count(event.skipped);
  return [`[worca event] run sequence ${flat(event.sequenceId)} "${clip(flat(event.title), TITLE_MAX)}" is done: ${count(event.done)} of ${count(event.total)} runs built.${skipped ? ` ${skipped} skipped.` : ''}`];
}

export function runEventText(event, facts = {}) {
  const f = facts && typeof facts === 'object' ? facts : {};
  const lines = event.kind === 'asked' ? askedLines(event)
    : event.kind === 'ended' ? endedLines(event, f)
      : event.kind === 'sequence-stopped' ? sequenceStoppedLines(event)
        : event.kind === 'sequence-planned' ? sequencePlannedLines(event)
          : sequenceEndedLines(event);
  return [...lines, RUN_EVENT_RULE].join('\n');
}

export function runEventNotice(event) {
  const title = clip(flat(event.title), TITLE_MAX);
  if (event.kind === 'asked') return `Run "${title}" asked a question`;
  if (event.kind === 'ended') {
    return `Run "${title}" ${event.status === 'failed' ? 'failed' : event.status === 'stopped' ? 'was stopped' : 'finished'}`;
  }
  if (event.kind === 'sequence-stopped') {
    return event.grow || event.planning ? `Run sequence "${title}" stopped at its planning run`
      : `Run sequence "${title}" stopped at run ${count(event.position)} of ${count(event.total)}`;
  }
  if (event.kind === 'sequence-planned') return `Run sequence "${title}" builds its plans`;
  return `Run sequence "${title}" is done`;
}

export function wakeKey(threadId, event) {
  if (event.kind === 'sequence-planned') return `${threadId}|seq-plans:${event.sequenceId}`;
  return event.kind === 'sequence-stopped' || event.kind === 'sequence-ended'
    ? `${threadId}|seq:${event.sequenceId}`
    : `${threadId}|run:${event.pipelineId}`;
}
