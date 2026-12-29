import { makeSwitch } from './switch.mjs';
import { h, button } from './dom.mjs';
import { icon, setRunButton } from './icons.mjs';
import { toggleMenu } from './workflows/menu.mjs';
import { VIEW_PR_LABEL, VIEW_PRS_LABEL } from '../../src/shared/ship-words.mjs';
import { fmtUsd } from '../../src/shared/format.mjs';
import { DEFAULT_WORKFLOW_ID } from '../../src/shared/workflow-capabilities.mjs';

export const AUTOMATIONS_EMPTY_RULES = 'No rules of your own yet. The switches above need none; add a rule for anything else.';
export const AUTOMATIONS_EMPTY_EVENTS = 'Nothing yet. New issues and pull requests show here with what Worca did.';
export const AUTOMATIONS_EMPTY_QUEUE = 'Nothing waiting. Issues and pull requests that arrive over a limit wait here and start on their own.';
export const AUTOMATIONS_EMPTY_PROJECTS = 'No project or workspace automates anything yet. Open one and use its Automations tab.';
const WORKSPACE_HELP = Object.freeze({
  propose: 'Bug: finds the root cause across the workspace and posts a fix plan. Feature request: posts a plan. Nothing changes until someone '
    + 'approves (here, or /worca approve). Questions and unclear issues get a comment, no run.',
  fix: 'Fixes it across the workspace without asking, then opens one draft PR per changed repository, linked to each other. Only the issue\'s '
    + 'own repository\'s PR closes it. Never merges.',
});
const EVENT_NOUNS = Object.freeze({ 'issue.opened': 'new issues', 'pr.opened': 'new pull requests' });

const EVENT_WORDS = Object.freeze({ 'issue.opened': 'Issue opened', 'pr.opened': 'PR created or ready' });
const ACTION_WORDS = Object.freeze({ run: 'Run a workflow', triage: 'Run a workflow → one comment and labels', propose: 'Triage and propose', fix: 'Full fix (draft PR)', review: 'Review the PR' });
const TRIAGE_WORDS = Object.freeze({ bug: 'bug', feature: 'feature request', question: 'question', unclear: 'unclear' });
const STATUS = Object.freeze({
  skipped: ['Skipped', 'grey'], debouncing: ['Waiting for quiet', 'grey'], queued: ['Queued', 'grey'], starting: ['Starting', 'blue'], running: ['Running', 'blue'],
  resolving: ['Fixing conflicts', 'blue'], checking: ['Checking', 'grey'], refused: ['Refused', 'grey'], ignored: ['Ignored', 'grey'],
  offered: ['Offered a fix', 'grey'], cleared: ['Conflict gone', 'grey'],
  'awaiting-approval': ['Waiting for approval', 'amber'], paused: ['Paused', 'amber'], done: ['Done', 'green'], failed: ['Failed', 'red'],
});
const REASONS = Object.freeze({
  'untrusted-author': 'author is not a collaborator (add the trigger label to start it)', draft: 'a draft',
  filtered: 'labels do not match', missed: 'opened while Worca was off', closed: 'closed', 'daily-cap': 'daily limit reached · starts the next day',
  'monthly-budget': 'monthly review budget reached · starts next month',
  concurrency: 'waiting for a free slot', 'rule-off': 'rule turned off', 'queue-full': 'too many waiting (100)', removed: 'removed from the queue',
  superseded: 'a newer push replaced it', 'label-stale': 'pushed after the trigger label (add it again to review the new push)',
  'not-allowed': 'no write access · no answer posted', 'permission-unread': 'the commenter\'s access could not be read · no answer posted',
  fork: 'a pull request from a fork', merged: 'the pull request is merged', 'no-conflict': 'no conflict any more', 'watch-busy': 'Watch PR is on it',
  attempts: 'this pull request had 2 attempts', busy: 'another fix is at work', moved: 'the branch moved', commits: 'not exactly one merge commit',
  markers: 'conflict markers left', unrelated: 'files outside the conflict changed', 'no-tests': 'no tests file on the base branch', 'bad-tests': 'the tests file is not valid', 'workflow-files': 'files under .github/ are in conflict', binary: 'files in conflict are not text',
  'setup-failed': 'the setup of the tests failed', 'tests-failed': 'the tests failed', 'tests-timeout': 'the tests ran out of time',
  'push-refused': 'the push was refused', 'fetch-failed': 'the branches could not be read', 'cost-cap': 'cost cap reached', interrupted: 'interrupted',
  question: 'a question · commented, no run', 'needs-info': 'unclear · asked for details, no run',
  comment: 'a comment asked for another round',
  'already-posted': 'a review of this head was already there · not posted again', 'pr-unread': 'the pull request could not be read',
  'pr-unread-stopped': 'the pull request could not be read 5 times · no review posted', edited: 'the command was edited · not run',
});

const isAzure = (repo) => /^dev\.azure\.com\//i.test(String(repo || ''));

export function ruleSummary(rule, workflowNames = {}) {
  const what = rule.action === 'run' ? `Run ${workflowNames[rule.workflowId] || rule.workflowId}`
    : rule.action === 'triage' ? `Run ${rule.workflowId ? workflowNames[rule.workflowId] || rule.workflowId : 'the triage workflow'} → one comment and labels`
      : rule.action === 'review' && rule.workflowId ? `Review the PR with ${workflowNames[rule.workflowId] || rule.workflowId}`
        : ACTION_WORDS[rule.action] || rule.action;
  const f = rule.filter || {};
  const bits = [];
  if (f.labels?.length) bits.push(`labels ${f.labels.join(', ')}`);
  if (f.excludeLabels?.length) bits.push(`not ${f.excludeLabels.join(', ')}`);
  if (f.triggerLabel) bits.push(`trigger label “${f.triggerLabel}”`);
  if (f.allowLogins?.length) bits.push(`also @${f.allowLogins.join(', @')}`);
  if (f.untrustedLabels?.length) bits.push(`${f.untrustedLabels.join(', ')} only with the trigger label`);
  const o = rule.options || {};
  if (o.comments) bits.push('re-runs on comments');
  const quiet = typeof o.debounceMinutes === 'number' ? o.debounceMinutes : o.comments ? 3 : 0;
  if (quiet > 0) bits.push(`starts after ${quiet} min quiet`);
  const mapped = Object.entries(o.labelMap || {});
  if (mapped.length) bits.push(`labels ${mapped.slice(0, 4).map(([k, v]) => `${k} → “${v}”`).join(', ')}${mapped.length > 4 ? ` +${mapped.length - 4}` : ''}`);
  if (o.labelGroups?.length) bits.push(`one label per group ${o.labelGroups.map((g) => `“${g.trim()}…”`).join(', ')}`);
  if (rule.action === 'review' && o.fixConflicts) bits.push('offers to fix conflicts');
  if (rule.action === 'review' && o.replyWorkflowId) bits.push(`answers review threads with ${workflowNames[o.replyWorkflowId] || o.replyWorkflowId}`);
  return { title: `${EVENT_WORDS[rule.event] || rule.event} → ${what}`, detail: bits.join(' · '), limits: limitsLine(rule.limits) };
}

function limitsRow(doc, limits, onEdit, budget = null) {
  const row = h(doc, 'div', 'automations-limits');
  row.append(h(doc, 'span', 'hint', `Limits: ${limitsLine(budget && limits ? { ...limits, monthlyBudgetUsd: undefined } : limits)}`));
  if (onEdit) row.append(button(doc, 'Edit limits', { size: 'sm', variant: 'quiet', onClick: onEdit }));
  if (!budget) return row;
  const wrap = h(doc, 'div', 'automations-budget');
  if (budget.reached) wrap.append(h(doc, 'span', 'badge amber', isHeld(budget) ? 'Budget held' : 'Budget reached'), ' ');
  wrap.append(h(doc, 'small', 'hint', budgetLine(budget)));
  const both = h(doc, 'div');
  both.append(row, wrap);
  return both;
}

const AUTO_HANDLE_KEY = Object.freeze({ 'issue.opened:propose': 'propose', 'issue.opened:fix': 'fix', 'pr.opened:review': 'review' });
export const autoHandleKey = (r) => AUTO_HANDLE_KEY[`${r.event}:${r.action}`] || null;
export function limitsLine(l) {
  if (!l) return '';
  return `Max ${l.dailyRuns} run${l.dailyRuns === 1 ? '' : 's'}/day · $${l.maxCostUsd} per run · ${l.maxConcurrent} at a time`
    + (typeof l.monthlyBudgetUsd === 'number' ? ` · $${l.monthlyBudgetUsd} a month` : '');
}
const unknownSuffix = (b) => (b.unknown > 0 ? ` · cost not known for ${b.unknown} run${b.unknown === 1 ? '' : 's'}` : '');
const resetsLine = (b) => {
  const d = new Date(b.resetsAt);
  return `starts ${d.getUTCDate()} ${d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })} 00:00 UTC`;
};
const spentOf = (b) => `${fmtUsd(b.spentUsd, { round: 'fixed' })} of ${fmtUsd(b.limitUsd, { round: 'fixed' })}`;
const isHeld = (b) => Boolean(b?.reached) && b.running > 0 && b.spentUsd - (b.heldUsd || 0) < b.limitUsd;
const heldOf = (b) => `Monthly review budget held · ${fmtUsd(b.spentUsd - b.heldUsd, { round: 'fixed' })} spent · ${fmtUsd(b.heldUsd, { round: 'fixed' })} held for ${b.running} running ${b.running === 1 ? 'review' : 'reviews'} · limit ${fmtUsd(b.limitUsd, { round: 'fixed' })} · starts when a review ends`;
export function budgetLine(b) {
  if (!b) return '';
  if (isHeld(b)) return `${heldOf(b)}${unknownSuffix(b)}`;
  return b.reached ? `Monthly review budget reached · ${spentOf(b)} · ${resetsLine(b)}${unknownSuffix(b)}` : `This month ${spentOf(b)}${unknownSuffix(b)}`;
}
export const BUDGET_WAIT_TIP = 'It starts when the month changes (UTC) or the budget is raised.';
export const budgetTip = (b) => (isHeld(b) ? 'It starts when a running review ends and its cost leaves room, or when the budget is raised.' : BUDGET_WAIT_TIP);
export const BUDGET_ADD_FIELD = Object.freeze({ id: 'monthlyBudgetUsd', label: 'Monthly review budget (USD, for "review it")', placeholder: 'none',
  hint: 'All reviews, re-reviews and replies of a calendar month (UTC). Empty: no budget.' });
export const budgetEditField = (rule) => (rule.action === 'review' ? [{ id: 'monthlyBudgetUsd', label: 'Monthly review budget (USD)', value: String(rule.limits?.monthlyBudgetUsd ?? ''), placeholder: 'none',
  hint: '0.1 to 100000, empty for none. Past it, new reviews and replies wait until the month changes (UTC) or the budget is raised.' }] : []);
export const budgetLimits = (action, v, { keepEmpty = false } = {}) => (action !== 'review' || (!keepEmpty && !String(v.monthlyBudgetUsd ?? '').trim()) ? {} : { monthlyBudgetUsd: v.monthlyBudgetUsd });

export const FIX_CONFLICTS_FIELD = Object.freeze({ id: 'fixConflicts', switch: true,
  label: 'Offer to fix merge conflicts (GitHub, PR review rules that run again on comments)',
  hint: 'When a reviewed pull request conflicts, the review offers a fix. A collaborator with write access replies /worca fix conflicts. Worca merges the base branch, runs the pull request\'s tests on this machine and pushes one merge commit.' });

export const FIX_TESTS_FIELD = Object.freeze({ id: 'fixTestsFile', label: 'Tests file for fixing conflicts (on the base branch)', placeholder: '.worca/fix.json',
  hint: 'Read from the base branch. Empty: nothing is tested, so nothing is pushed. The tests of the pull request run on this machine with an empty home and no key or token in their environment, but with the rights of the user who runs Worca, so they can reach what this user can reach. Use it only for pull requests from people you trust; for others, use the GitHub way.' });

export function reviewOptions(v) {
  if (v.comments !== 'yes') return {};
  return { comments: true, ...(v.replyWorkflowId && v.replyWorkflowId !== 'none' ? { replyWorkflowId: v.replyWorkflowId } : {}),
    ...(v.fixConflicts === 'yes' ? { fixConflicts: true } : {}), ...(v.fixConflicts === 'yes' && String(v.fixTestsFile ?? '').trim() ? { fixTestsFile: String(v.fixTestsFile).trim() } : {}) };
}

export function ruleGuardrailField(sets) {
  if (!Array.isArray(sets) || !sets.some((s) => s.id === 'confined')) return null;
  return { id: 'guardrailsId', label: 'Guardrail set (for "review it" with a workflow other than Default or a reply workflow)', value: 'confined',
    options: sets.map((s) => ({ value: s.id, text: s.name || s.id })) };
}

export function replyWorkflowField(workflows) {
  const answering = (Array.isArray(workflows) ? workflows : []).filter((w) => w.answersThreads === true);
  if (!answering.length) return null;
  return { id: 'replyWorkflowId', label: 'Answer review threads with (PR review rules that run again on comments)', value: 'none',
    options: [{ value: 'none', text: 'None' }, ...answering.map((w) => ({ value: w.id, text: w.name }))] };
}

export function ruleGuardrailsId(values) {
  const v = values || {};
  const named = (v.workflowId && v.workflowId !== DEFAULT_WORKFLOW_ID)
    || (v.comments === 'yes' && v.replyWorkflowId && v.replyWorkflowId !== 'none');
  return v.when === 'pr.opened:review' && v.guardrailsId && named ? v.guardrailsId : undefined;
}

const commentOwed = (e) => e.status === 'skipped' && (e.reason === 'question' || e.reason === 'needs-info') && e.posted === false;

function stoppedWords(e) {
  const host = isAzure(e.repo) ? 'Azure DevOps' : 'GitHub';
  const item = isAzure(e.repo) ? 'work item' : 'issue';
  const code = e.commentStopped;
  if (code === 'attempts') return 'the comment could not be posted after 10 tries, Worca stopped trying';
  if (code === '401') return `${host} did not accept Worca's credential (401)`;
  if (code === '403') return `${host} refused it: no permission to comment (403)`;
  if (code === '404') return `${host} could not find the ${item} (404)`;
  if (code === '410') return `the ${item} was deleted (410)`;
  if (code === '422') return `${host} rejected the comment (422)`;
  return `${host} refused it (HTTP ${code})`;
}

export function eventStatus(e, budget = null) {
  if (commentOwed(e)) {
    const what = e.reason === 'question' ? 'a question' : 'unclear';
    if (e.commentStopped) return { word: 'Comment not posted', family: 'red', reason: `${what} · ${stoppedWords(e)}` };
    return { word: 'Comment pending', family: 'amber', reason: `${what} · the comment is not posted yet, Worca tries again later` };
  }
  const [word, family] = STATUS[e.status] || [e.status, 'grey'];
  const reason = e.reason === 'monthly-budget' && isHeld(budget) ? 'monthly review budget held by running reviews · starts when a review ends' : e.reason ? (REASONS[e.reason] || e.reason) : '';
  return { word, family, reason };
}

function eventRow(doc, e, cb, { projectName = null, budget = null } = {}) {
  const st = eventStatus(e, budget);
  const row = h(doc, 'div', 'drow drow-stack automations-event');
  row.dataset.event = e.id;
  const top = h(doc, 'div', 'pl-head');
  if (projectName) top.append(h(doc, 'span', 'badge', projectName));
  const link = h(doc, 'a', '', `${e.kind === 'pr' ? 'PR' : isAzure(e.repo) ? 'Work item' : 'Issue'} #${e.number}`);
  if (/^https:\/\/(github\.com|dev\.azure\.com)\//.test(String(e.url || ''))) { link.href = e.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; }
  top.append(link, ' ', h(doc, 'span', '', e.title || ''), h(doc, 'span', `badge ${st.family}`, st.word));
  row.append(top);
  const triage = e.action === 'propose' && !commentOwed(e) && TRIAGE_WORDS[e.phase] ? `triaged as ${TRIAGE_WORDS[e.phase]}` : '';
  const meta = [e.author ? `by @${e.author}` : '', ACTION_WORDS[e.phase === 'fix' ? 'fix' : e.action] || '', e.round ? `round ${e.round + 1}` : '', triage, st.reason,
    e.costUsd ? fmtUsd(e.costUsd, { round: 'fixed' }) : '', e.via === 'webhook' ? 'webhook' : ''].filter(Boolean).join(' · ');
  row.append(h(doc, 'small', 'hint', meta));
  const acts = h(doc, 'div', 'pl-actions');
  if (e.status === 'awaiting-approval' && cb.onApprove) acts.append(button(doc, 'Approve', { size: 'sm', variant: 'primary',
    onClick: () => cb.onApprove(e) }));
  if (e.pipelineId && cb.onOpenRun) acts.append(button(doc, 'Open run', { size: 'sm', onClick: () => cb.onOpenRun(e) }));
  const pr = prControl(doc, e);
  if (pr) acts.append(pr);
  if (acts.childNodes.length) row.append(acts);
  return row;
}

export function prControl(doc, e) {
  const all = Array.isArray(e.prs) && e.prs.some((p) => p && p.url) ? e.prs : (e.prUrl ? [{ url: e.prUrl }] : []);
  const prs = all.filter((p) => p && /^https:\/\//.test(String(p.url || '')));
  if (!prs.length) return null;
  if (prs.length === 1) {
    const a = h(doc, 'a', 'btn btn-sm');
    a.href = prs[0].url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.append(icon(doc, 'pull-request', 14), VIEW_PR_LABEL);
    return a;
  }
  const b = h(doc, 'button', 'btn btn-sm automations-prs');
  b.type = 'button';
  b.setAttribute('aria-haspopup', 'menu');
  b.append(icon(doc, 'pull-request', 14), VIEW_PRS_LABEL, icon(doc, 'chevron-down', 14));
  const win = doc.defaultView || globalThis;
  b.addEventListener('click', () => toggleMenu({ doc, anchor: b, label: 'Pull requests', items: prs.map((p) => ({
    label: `${VIEW_PR_LABEL} · ${p.name || p.repo || 'repository'}`, icon: 'pull-request',
    onSelect: () => win.open(p.url, '_blank', 'noopener,noreferrer'),
  })) }));
  return b;
}

export function waitLine(e, now = Date.now(), budget = null) {
  if (e.reason === 'monthly-budget') {
    if (isHeld(budget)) return `Waiting · ${heldOf(budget)}`;
    return `Waiting · Monthly review budget reached${budget ? ` · ${spentOf(budget)} · ${resetsLine(budget)}` : ''}`;
  }
  if (e.reason === 'daily-cap') {
    const next = new Date(now); next.setUTCHours(24, 0, 0, 0);
    const h = Math.max(1, Math.round((next.getTime() - now) / 3_600_000));
    return `Waiting · daily limit · starts 00:00 UTC (in about ${h} hour${h === 1 ? '' : 's'})`;
  }
  return 'Waiting · starts when a run ends';
}
const DAILY_WAIT_TIP = 'It starts if the next day\'s limit allows; otherwise it waits another day.';

const budgetsOf = (data) => new Map((data.rules || []).filter((r) => r.budget).map((r) => [r.id, r.budget]));

function waitingSection(doc, queue = [], cb = {}, { names = null, budgets = new Map() } = {}) {
  const sec = h(doc, 'div', 'automations-queue drows');
  sec.append(h(doc, 'h3', '', queue.length ? `Waiting (${queue.length})` : 'Waiting'));
  if (!queue.length) { sec.append(h(doc, 'div', 'hist-empty', AUTOMATIONS_EMPTY_QUEUE)); return sec; }
  queue.forEach((e, i) => {
    const row = h(doc, 'div', 'drow drow-stack automations-waiting');
    row.dataset.event = e.id;
    const top = h(doc, 'div', 'pl-head');
    top.append(h(doc, 'span', 'badge grey', `#${i + 1} in line`));
    if (names) top.append(h(doc, 'span', 'badge', names.get(e.projectKey) || e.projectKey));
    const link = h(doc, 'a', '', `${e.kind === 'pr' ? 'PR' : isAzure(e.repo) ? 'Work item' : 'Issue'} #${e.number}`);
    if (/^https:\/\/(github\.com|dev\.azure\.com)\//.test(String(e.url || ''))) { link.href = e.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; }
    top.append(link, ' ', h(doc, 'span', '', e.title || ''));
    const line = h(doc, 'small', 'hint', [waitLine(e, Date.now(), budgets.get(e.ruleId)), ACTION_WORDS[e.phase === 'fix' ? 'fix' : e.action] || ''].filter(Boolean).join(' · '));
    if (e.reason === 'daily-cap') line.title = DAILY_WAIT_TIP;
    if (e.reason === 'monthly-budget') line.title = budgetTip(budgets.get(e.ruleId));
    row.append(top, line);
    const acts = h(doc, 'div', 'pl-actions');
    if (cb.onStartNow) acts.append(setRunButton(button(doc, null, { size: 'sm', onClick: () => cb.onStartNow(e) }), 'Start now'));
    if (cb.onRemoveQueued) acts.append(button(doc, 'Remove', { size: 'sm', onClick: () => cb.onRemoveQueued(e) }));
    if (acts.childNodes.length) row.append(acts);
    sec.append(row);
  });
  return sec;
}

function deliveryLine(data, azure) {
  const hooked = azure ? data.azureWebhook?.configured : data.webhook?.configured;
  if (hooked) return `${azure ? 'Azure DevOps service hooks' : 'GitHub webhooks'}, plus a poll every 5 minutes.`;
  if (data.polling === false) return 'Polling is off (WORCA_AUTOMATIONS_POLL=0) and no webhook secret is set: nothing arrives.';
  return `Worca checks ${azure ? 'Azure DevOps' : 'GitHub'} every minute.`;
}

export function overrideLine(o) {
  const events = (o.events || []).map((e) => EVENT_NOUNS[e] || e);
  return `Workspace “${o.name}” handles ${events.join(' and ')} in this repository: its rules win, so this project's rules for `
    + `${events.length === 1 ? 'that event' : 'those events'} do nothing while the workspace's are on.`;
}

export function renderAutomations(doc, data, { workflowNames = {}, ...cb } = {}) {
  const root = h(doc, 'div', 'automations');
  const ws = data.scope === 'workspace';
  const watched = ws ? (data.repos || []).filter((r) => r.repo) : [];
  if (ws ? !watched.length : !data.repo) {
    root.append(h(doc, 'p', 'hint', ws
      ? 'No project in this workspace has a GitHub or Azure DevOps remote. Automations watch repositories on them.'
      : 'This project has no GitHub or Azure DevOps remote. Automations watch a repository on one of them.'));
    return root;
  }
  const azure = ws ? watched.some((r) => r.forge === 'azure') : data.forge === 'azure';
  const head = h(doc, 'p', 'hint automations-repo');
  head.append(ws ? `Watching ${watched.length} repositor${watched.length === 1 ? 'y' : 'ies'}: ${watched.map((r) => r.repo).join(', ')}. ${deliveryLine(data, azure)} `
    : `Watching ${data.repo}. ${deliveryLine(data, azure)} `);
  head.append(button(doc, 'Check now', { size: 'sm', variant: 'quiet', onClick: () => cb.onCheckNow?.() }));
  root.append(head);
  if (ws) {
    const off = (data.repos || []).filter((r) => !r.repo).map((r) => r.name);
    root.append(h(doc, 'p', 'hint automations-scope', 'A new issue in any of them starts a workspace run: the plan may leave repositories '
      + 'untouched. A pull request is reviewed on its own. Where a member project has rules for the same event, this workspace\'s win.'
      + (off.length ? ` Not watched (no GitHub or Azure DevOps remote): ${off.join(', ')}.` : '')));
  }
  for (const o of data.overriddenBy || []) root.append(h(doc, 'p', 'hint automations-override', overrideLine(o)));

  const ah = h(doc, 'div', 'automations-switches drows');
  ah.append(h(doc, 'h3', '', 'Auto-handle'));
  for (const s of data.switches || []) {
    const sw = makeSwitch(doc, { label: s.label, checked: !!data.autoHandle?.[s.key], rowClass: 'automations-switch', data: { switch: s.key } });
    sw.input.addEventListener('change', () => cb.onSwitch?.(s.key, sw.input.checked));
    ah.append(sw.row);
    const own = (data.rules || []).find((r) => r.origin === 'auto-handle' && autoHandleKey(r) === s.key);
    const help = h(doc, 'div', 'automations-switch-help');
    help.append(h(doc, 'p', 'hint', (ws && WORKSPACE_HELP[s.key]) || s.help || ''),
      limitsRow(doc, own?.limits || data.defaultLimits, own && cb.onEditLimits ? () => cb.onEditLimits(own) : null, own?.budget));
    ah.append(help);
  }
  ah.append(h(doc, 'p', 'hint', azure
    ? 'Anyone in the organization can trigger runs; a new work item counts as a new issue, and its tags as labels. Runs use Strict guardrails.'
    : 'Only collaborators can trigger runs. Runs use Strict guardrails.'));
  root.append(ah);

  const rules = h(doc, 'div', 'automations-rules drows');
  const rh = h(doc, 'div', 'pl-head');
  rh.append(h(doc, 'h3', '', 'Rules'), button(doc, 'Add rule', { size: 'sm', onClick: () => cb.onAddRule?.() }));
  rules.append(rh);
  const own = (data.rules || []).filter((r) => r.origin !== 'auto-handle');
  if (!own.length) rules.append(h(doc, 'div', 'hist-empty', AUTOMATIONS_EMPTY_RULES));
  for (const r of own) {
    const s = ruleSummary(r, workflowNames);
    const row = h(doc, 'div', 'drow drow-stack automations-rule');
    row.dataset.rule = r.id;
    const top = h(doc, 'div', 'pl-head');
    top.append(h(doc, 'b', '', s.title));
    if (!r.enabled) top.append(h(doc, 'span', 'badge grey', 'Off'));
    row.append(top);
    if (s.detail) row.append(h(doc, 'small', 'hint', s.detail));
    row.append(limitsRow(doc, r.limits, cb.onEditLimits ? () => cb.onEditLimits(r) : null, r.budget));
    const acts = h(doc, 'div', 'pl-actions');
    acts.append(button(doc, r.enabled ? 'Turn off' : 'Turn on', { size: 'sm', onClick: () => cb.onToggleRule?.(r, !r.enabled) }));
    acts.append(button(doc, 'Delete', { size: 'sm', onClick: () => cb.onDeleteRule?.(r) }));
    row.append(acts);
    rules.append(row);
  }
  root.append(rules);

  root.append(waitingSection(doc, data.queue || [], cb, { budgets: budgetsOf(data) }));

  const evs = h(doc, 'div', 'automations-events drows');
  evs.append(h(doc, 'h3', '', 'Recent'));
  if (!(data.events || []).length) evs.append(h(doc, 'div', 'hist-empty', AUTOMATIONS_EMPTY_EVENTS));
  for (const e of data.events || []) evs.append(eventRow(doc, e, cb, { budget: budgetsOf(data).get(e.ruleId) }));
  root.append(evs);
  return root;
}

export function renderAutomationsOverview(doc, data, projects = [], cb = {}) {
  const root = h(doc, 'div', 'automations automations-overview');
  const names = new Map(projects.map((p) => [p.key, p.name]));
  const delivery = h(doc, 'p', 'hint automations-repo');
  const gh = deliveryLine(data, false); const az = deliveryLine(data, true);
  delivery.append(data.polling === false && !data.webhook?.configured && !data.azureWebhook?.configured ? gh : `GitHub: ${gh} Azure DevOps: ${az}`);
  root.append(delivery);

  const list = h(doc, 'div', 'automations-projects drows');
  list.append(h(doc, 'h3', '', 'Projects and workspaces'));
  const byProject = new Map();
  for (const r of data.rules || []) {
    if (!byProject.has(r.projectKey)) byProject.set(r.projectKey, []);
    byProject.get(r.projectKey).push(r);
  }
  const labelOf = new Map((data.switches || []).map((s) => [s.key, s.label]));
  const shown = [...byProject].filter(([, rs]) => rs.some((r) => r.enabled));
  if (!shown.length) list.append(h(doc, 'div', 'hist-empty', AUTOMATIONS_EMPTY_PROJECTS));
  for (const [key, rs] of shown) {
    const row = h(doc, 'div', 'drow drow-stack automations-project');
    row.dataset.project = key;
    const top = h(doc, 'div', 'pl-head');
    top.append(h(doc, 'b', '', names.get(key) || key), h(doc, 'span', 'hint', rs[0].scope === 'workspace' ? 'Workspace: every member repository' : rs[0].repo || ''));
    row.append(top);
    const on = rs.filter((r) => r.enabled);
    const switches = on.filter((r) => r.origin === 'auto-handle').map((r) => labelOf.get(autoHandleKey(r))).filter(Boolean);
    const custom = on.filter((r) => r.origin !== 'auto-handle').length;
    row.append(h(doc, 'small', 'hint', [...switches, ...(custom ? [`${custom} rule${custom === 1 ? '' : 's'}`] : [])].join(' · ')));
    const acts = h(doc, 'div', 'pl-actions');
    acts.append(button(doc, 'Open', { size: 'sm', onClick: () => cb.onOpenProject?.(key) }));
    row.append(acts);
    list.append(row);
  }
  root.append(list);

  root.append(waitingSection(doc, data.queue || [], cb, { names, budgets: budgetsOf(data) }));

  const evs = h(doc, 'div', 'automations-events drows');
  evs.append(h(doc, 'h3', '', 'Recent'));
  if (!(data.events || []).length) evs.append(h(doc, 'div', 'hist-empty', AUTOMATIONS_EMPTY_EVENTS));
  for (const e of data.events || []) evs.append(eventRow(doc, e, cb, { projectName: names.get(e.projectKey) || e.projectKey, budget: budgetsOf(data).get(e.ruleId) }));
  root.append(evs);
  return root;
}
