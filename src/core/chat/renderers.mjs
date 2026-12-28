import { pauseConsequences, describePauseReason, giveUpOption } from '../failure-policy.mjs';
import { pauseDetailLine } from '../../shared/cli-finding.mjs';
import { projectForm } from '../../shared/forms/project.mjs';
import { CHAT_PROJECTION_MAX } from '../ask-projection.mjs';
import { awayAnswersSummary } from '../../shared/away-mode/labels.mjs';
import { usageLimitSwitches, engineLabel, runCostLabel, runCostKnown } from '../../shared/engine-switch.mjs';
import { readyEnginesCached } from '../engines/ready-cache.mjs';
import { runHeadlineMs } from '../../shared/run-elapsed.mjs';
import { fmtUsd as usdText } from '../../shared/format.mjs';
import { proseHead, redactAskText, redactProse } from '../ask/redact.mjs';

const md = (value) => ({ kind: 'markdown', value });

const outside = (value, max = Infinity) => cut(redactAskText(value), max);
const said = (value, max = Infinity) => cut(redactProse(value), max);
const cut = (s, max) => (s.length > max ? `${s.slice(0, max)}…` : s);

export function fmtMs(ms) {
  if (ms == null || !Number.isFinite(ms)) return null;
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return m > 0 ? `${m}m${String(s).padStart(2, '0')}s` : `${s}s`;
}

export function fmtUsd(usd) {
  return usd == null ? null : usdText(usd, { empty: null, round: 'fixed' });
}

export function fmtRunCost(engine, usd, engines = null) {
  return runCostKnown(engine, engines) === 'all' ? fmtUsd(usd) : runCostLabel(engine, usd, fmtUsd, engines);
}

function mdMsg(text, severity) {
  return { title: null, body: [md(text)], severity };
}

export function runRef(runId) {
  const id = String(runId || '');
  return id.length > 4 ? `*${id.slice(-4)}` : id || 'run';
}

function head(icon, meta) {
  const parts = [`${icon} **Run:** \`${runRef(meta.runId)}\``];
  const title = String(meta.title || '').trim();
  if (title) parts.push(`   **Title:** ${said(title, 60)}`);
  return parts;
}

export function renderDone(meta, payload = {}) {
  const status = payload.status || 'done';
  if (status === 'paused') {
    const { severity } = pauseConsequences(payload.reason);
    const isError = severity === 'error';
    const reason = payload.reason ? (describePauseReason(payload.reason) || payload.reason) : null;
    const parts = head(isError ? '\u{1F534}' : '⏸', meta);
    parts.push(`   **Status:** paused${reason ? `: ${reason}` : ''}`);
    if (payload.detail && payload.reason) {
      parts.push(`   **${isError ? 'Error' : 'Cause'}:** ${outside(pauseDetailLine(payload.detail))}`);
    }
    pushAway(parts, meta);
    parts.push(`   Resume in the Worca UI, or reply: /resume ${runRef(meta.runId)}`);
    for (const e of usageLimitSwitches(payload, readyEnginesCached())) {
      parts.push(`   Or continue now on ${engineLabel(e)}: /resume ${runRef(meta.runId)} ${e} (may need Allow unguarded in the Worca UI)`);
    }
    if (payload.reason === 'usage_limit') parts.push('   Or switch model and continue in the Worca UI (Resume › Switch model and continue…)');
    if (payload.reason === 'model_confirm') {
      const m = payload.modelConfirm?.model;
      parts.push(`   Continue on ${m || 'that model'} or switch model in the Worca UI (Resume › Continue on … / Switch model and continue…)`);
    }
    return mdMsg(parts.join('\n'), isError ? 'error' : 'warning');
  }
  if (status === 'stopped') {
    const parts = head('⏹', meta);
    parts.push('   **Status:** stopped');
    pushPending(parts, meta);
  pushAway(parts, meta);
    return mdMsg(parts.join('\n'), 'warning');
  }
  const parts = head('✅', meta);
  parts.push('   **Status:** completed');
  const dur = fmtMs(runHeadlineMs(meta));
  if (dur) parts.push(`   **Duration:** ${dur}`);
  const cost = fmtRunCost(meta.runEngine, meta.totalCostUsd, meta.runEngines);
  if (cost) parts.push(`   **Cost:** ${cost}`);
  pushPending(parts, meta);
  pushAway(parts, meta);
  return mdMsg(parts.join('\n'), 'success');
}

function pushAway(parts, meta) {
  const line = awayAnswersSummary(meta.night);
  if (line) parts.push(`   **Away mode:** ${line}`);
}

function pushPending(parts, meta) {
  const pending = meta.directions?.pending?.length;
  if (pending) parts.push(`   **Directions pending:** ${pending}`);
}

export function renderError(meta, payload = {}) {
  const parts = head('\u{1F534}', meta);
  parts.push('   **Status:** failed');
  parts.push(`   **Error:** ${outside(payload.message || 'unknown error', 300)}`);
  pushPending(parts, meta);
  pushAway(parts, meta);
  return mdMsg(parts.join('\n'), 'error');
}

export function renderQuestion(meta, payload = {}) {
  const ref = runRef(meta.runId);
  const kind = payload.kind || 'questions';
  const parts = head('❓', meta);

  if (kind === 'gate' || kind === 'recovery') {
    parts.push(`   **Status:** waiting for ${kind === 'gate' ? 'approval' : 'a recovery decision'}${payload.agent ? ` (${payload.agent})` : ''}`);
    const issues = Array.isArray(payload.issues) ? payload.issues : [];
    for (const i of issues.slice(0, 5)) {
      const sev = i?.severity ? `[${i.severity}] ` : '';
      const text = said(String(i?.summary || i?.message || i?.title || '').trim(), 120);
      if (text) parts.push(`   • ${sev}${text}`);
    }
    if (issues.length > 5) parts.push(`   • …and ${issues.length - 5} more`);
    if (kind === 'recovery' && payload.recovery?.message) {
      parts.push(`   **Cause:** ${outside(payload.recovery.message, 200)}`);
    }
    const retryOffered = !Array.isArray(payload.recovery?.options) || payload.recovery.options.some((o) => o.id === 'retry');
    const giveUp = giveUpOption(payload.recovery?.options).id === 'abort' ? 'abort the run' : 'pause the run';
    parts.push(kind === 'gate'
      ? `   Reply: \`/approve ${ref}\`: no more cycles, continue · \`/retry ${ref}\`: run another cycle`
      : retryOffered ? `   Reply: \`/approve ${ref}\` to retry · \`/abort ${ref}\` to ${giveUp}`
        : `   Reply: \`/abort ${ref}\` to ${giveUp}`);
    return mdMsg(parts.join('\n'), 'warning');
  }

  if (kind === 'workflow') {
    const wf = payload.workflow && typeof payload.workflow === 'object' ? payload.workflow : {};
    const name = String(wf.name || '').replace(/[*_`~]/g, '').trim();
    const n = wf.nodes && typeof wf.nodes === 'object' ? Object.keys(wf.nodes).length : 0;
    parts.push(`   **Status:** waiting for you to accept the proposed workflow${name ? ` **${name}**` : ''}${n ? ` (${n} agent${n === 1 ? '' : 's'})` : ''}`);
    parts.push(`   Reply: \`/approve ${ref}\` to accept · \`/answer ${ref} <what to change>\` to revise · \`/cancel ${ref}\` to cancel the run`);
    return mdMsg(parts.join('\n'), 'warning');
  }

  if (kind === 'form') {
    parts.push(`   **Status:** waiting on a form${payload.agent ? ` from ${payload.agent}` : ''}`);
    const webOnly = payload.surface === 'web';
    let projection;
    try {
      projection = projectForm(payload, { ...(webOnly ? {} : { ref }), maxChars: CHAT_PROJECTION_MAX });
    } catch {
      projection = `${String(payload.title || payload.form || 'form')}${payload.agent ? ` (${payload.agent})` : ''}`;
    }
    for (const line of redactProse(projection).split('\n')) parts.push(line ? `   ${line}` : '');
    if (webOnly) parts.push('   Answer this form in the worca web UI.');
    return mdMsg(parts.join('\n'), 'warning');
  }

  parts.push(`   **Status:** has questions${payload.agent ? ` from ${payload.agent}` : ''}`);
  const questions = Array.isArray(payload.questions) ? payload.questions : [];
  questions.forEach((q, qi) => {
    parts.push(`   **Q${qi + 1}.** ${said(q?.question || q?.id || '').trim()}`);
    (Array.isArray(q?.options) ? q.options : []).forEach((opt, oi) => {
      parts.push(`      ${oi + 1}. ${said(opt).trim()}`);
    });
  });
  const example = questions.map((q) => ((Array.isArray(q.options) && q.options.length) ? '1' : '<your answer>')).join(' | ') || '1';
  parts.push(`   Reply: /answer ${ref} ${example}${questions.length > 1 ? '  (one answer per question, in order, separated by |)' : ''}`);
  return mdMsg(parts.join('\n'), 'warning');
}

export function renderSchedule(n = {}) {
  const icon = n.severity === 'info' ? '\u{1F552}' : '\u{26A0}\u{FE0F}';
  const title = String(n.title || 'Scheduled run').trim();
  const name = said(title, 60);
  const kind = String(n.kind || '');
  const label = kind.startsWith('automation_') ? 'Automation' : kind === 'sequence_stopped' ? 'Run sequence' : 'Schedule';
  return mdMsg(`${icon} **${label}:** ${name}\n   ${said(n.message || '', 300)}`, n.severity === 'info' ? 'info' : 'warning');
}

export function renderAway(text) {
  return mdMsg(`\u{1F552} **Away mode:** ${proseHead(text || '', 300)}`, 'info');
}

export function renderPrWatch({ kind = 'needs-person', title = 'Pull request', message = '' } = {}) {
  const icon = kind === 'published' ? '✅' : kind === 'started' ? '🔧' : '⚠️';
  const severity = kind === 'needs-person' ? 'warning' : 'info';
  return mdMsg(`${icon} **PR watch (${said(title, 80)}):** ${said(message, 300)}`, severity);
}

export function renderTest() {
  return {
    title: 'Worca test message',
    body: [md('✅ Chat channel connectivity works. Notifications will appear here.')],
    severity: 'info',
  };
}
