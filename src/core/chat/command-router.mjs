import { findingText, pauseDetailLine } from '../../shared/cli-finding.mjs';
import { parseCommand, MENTION_TOKEN } from './parser.mjs';
import { DIRECTIONS_CLOSED, DIRECTION_MAX_CHARS } from '../directions.mjs';
import { BOOKEND_EXECUTION_IDS } from '../../shared/graph/constants.mjs';
import { createAllowlistGuard, parseIdList } from './allowlist.mjs';
import { runRef, fmtRunCost, fmtMs } from './renderers.mjs';
import { proseHead, redactAskText } from '../ask/redact.mjs';
import { promptFields, parseAnswerLine } from '../../shared/forms/project.mjs';
import { giveUpOption, describePauseReason, pauseConsequences } from '../failure-policy.mjs';
import { chatActor } from '../identity.mjs';
import { SWITCH_ENGINES, engineLabel, engineList, engineRefusalFor } from '../../shared/engine-switch.mjs';
import { ACTION_DONE } from './receipts.mjs';

const md = (value) => ({ kind: 'markdown', value });
const reply = (text, severity = 'info') => ({ title: null, body: [md(text)], severity });
const notTaken = (ref) => reply(`\`${ref}\`: the answer was not taken: the question is no longer pending or the answer does not fit it. \`/status ${ref}\` shows what it is waiting on.`, 'warning');
const doneReply = (text) => ({ ...reply(text, 'warning'), [ACTION_DONE]: true });

export function statusEmoji(status) {
  switch (String(status || '')) {
    case 'running': case 'starting': return '🟢';
    case 'done': return '✅';
    case 'error': return '🔴';
    case 'stopped': return '⏹';
    case 'paused': case 'pausing': case 'interrupted': return '⏸';
    default: return '⚪';
  }
}

export function parseDuration(str) {
  const m = /^(\d+)([mhd])$/.exec(String(str || '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] === 'm' ? n * 60000 : m[2] === 'h' ? n * 3600000 : n * 86400000;
}

const HELP_TEXT = [
  '**Worca chat commands**',
  '`/runs`: live runs · `/last`: latest finished pipeline',
  '`/status [*ref]`: run detail · `/cost [*ref]`: run cost',
  `\`/pause [*ref]\` · \`/stop [*ref]\` · \`/resume [*ref] [${SWITCH_ENGINES.join('|')}]\` (an engine continues the run on it)`,
  '`/approve [*ref]`: at a gate: no more cycles, continue · on a recovery prompt: retry · on an Auto proposal: accept',
  '`/retry [*ref]`: at a gate: run another cycle',
  '`/abort [*ref]`: give up on a recovery prompt (pauses the run; nothing is discarded)',
  '`/cancel [*ref]`: cancel an Auto workflow proposal (stops the run) or give up on a recovery prompt',
  '`/answer [*ref] <n|text> [| …]`: answer clarify questions (option number, or text for free-text); on an Auto proposal, the change you want',
  '`/answer [*ref] field=value [| field2=a,b]`: answer a form (escape a literal `|`, `,`, `=` or `:` with `\\`)',
  '`/direct [*ref] <text>`: push a direction to a live run (non-blocking; the next step reads it)',
  '`/projects` · `/use <name>`: scope commands to one project',
  '`/mute 30m|2h|1d` · `/unmute`: silence notifications for this chat',
  '`/whoami` · `/help`',
  '_`*ref` is a run-id suffix, e.g. `*2951`; omit it when only one run is live._',
].join('\n');

const LIVE = new Set(['running', 'starting', 'pausing']);

const LEADING_MENTIONS_RE = new RegExp(`^\\s*(?:${MENTION_TOKEN}\\s+)*`);
const LEADING_REF_RE = new RegExp(`^((?:${MENTION_TOKEN}\\s+)*)\\*\\S+\\s*`);

const REFUSAL_HINT_EVERY_MS = 10 * 60 * 1000;

const DIRECT_REF_HISTORY = 500;
const DIRECT_REF_MIN_LENGTH = 4;

const DIRECTABLE = new Set([...LIVE, 'paused', 'interrupted'].filter((s) => !DIRECTIONS_CLOSED.has(s)));
const isDirectable = (r) => DIRECTABLE.has(String(r.status || ''));

function directRefSuffix(firstWord) {
  const suffix = firstWord && firstWord.startsWith('*') ? firstWord.slice(1).trim() : '';
  return suffix.length >= DIRECT_REF_MIN_LENGTH ? suffix : '';
}

function directionText(messageText, { dropRef }) {
  const afterCommand = String(messageText || '')
    .replace(LEADING_MENTIONS_RE, '')
    .replace(/^\/direct(?:@\S+)?\s*/i, '');
  return (dropRef ? afterCommand.replace(LEADING_REF_RE, '$1') : afterCommand).trim();
}

function resolveTarget(arg, live, rows, { wantLive = false, targetable = LIVE, noun = 'live' } = {}) {
  if (wantLive) live = live.filter((r) => targetable.has(String(r.status || '')));
  const suffix = String(arg || '').replace(/^\*/, '').trim();
  if (!suffix) {
    const active = live.filter((r) => targetable.has(String(r.status || '')));
    const pool = active.length ? active : live;
    if (pool.length === 1) return { run: pool[0] };
    if (pool.length === 0) return { error: reply(`No ${noun} runs. \`/runs\` lists them, \`/last\` shows the latest finished one.`, 'warning') };
    return { error: disambiguate(pool.map((r) => ({ id: r.runId, title: r.title, status: r.status }))) };
  }
  const liveHits = live.filter((r) => String(r.runId).endsWith(suffix) || String(r.pipelineId || '').endsWith(suffix));
  if (liveHits.length === 1) return { run: liveHits[0] };
  if (liveHits.length > 1) return { error: disambiguate(liveHits.map((r) => ({ id: r.runId, title: r.title, status: r.status }))) };
  if (wantLive) return { error: reply(`No ${noun} run matches \`*${suffix}\`.`, 'warning') };
  const rowHits = (rows || []).filter((r) => String(r.id).endsWith(suffix));
  if (rowHits.length === 1) return { row: rowHits[0] };
  if (rowHits.length > 1) return { error: disambiguate(rowHits.map((r) => ({ id: r.id, title: r.title, status: r.status }))) };
  return { error: reply(`No run matches \`*${suffix}\`.`, 'warning') };
}

function disambiguate(candidates) {
  const lines = ['Ambiguous: use a longer suffix:'];
  for (const c of candidates.slice(0, 6)) {
    lines.push(`• ${statusEmoji(c.status)} \`${runRef(c.id)}\` ${proseHead(c.title || '', 50)}`);
  }
  return reply(lines.join('\n'), 'warning');
}

function runLine(r) {
  const title = proseHead(r.title || '(untitled)', 60);
  return `${statusEmoji(r.status)} \`${runRef(r.runId || r.id)}\` ${r.status}: ${title}`;
}

export function lastPathSegment(p) {
  return String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
}

export function createCommandRouter({ actions, chatContext, logger = () => {}, onRefused = () => {}, now = Date.now }) {
  const lastHintAt = new Map();

  function refuse({ plugin, channelId, platform, channelConfig, msg }, command) {
    const chatId = String(msg.chatId);
    try { onRefused({ plugin, channelId, platform, chatId, command }); }
    catch (err) { logger('error', `chat onRefused observer failed: ${err?.message || err}`); }
    if (!parseIdList(channelConfig?.notifyChatIds).includes(chatId)) return null;
    const key = `${plugin}/${channelId}:${chatId}`;
    const t = now();
    if (t - (lastHintAt.get(key) ?? -Infinity) < REFUSAL_HINT_EVERY_MS) return null;
    lastHintAt.set(key, t);
    return reply([
      `This chat gets worca notifications but is not allowed to send commands, so \`/${command}\` was ignored.`,
      `To control runs from here, add \`${chatId}\` to **Allowed chat IDs** in worca → Marketplace → Installed → ${plugin} → Settings.`,
    ].join('\n'), 'warning');
  }

  const projectOf = (chatKey) => chatContext.get(chatKey).active_project;

  const scopedRuns = (chatKey) => {
    const all = actions.listRuns().filter((r) => (r.kind || 'run') === 'run' || r.kind === 'workspace-run');
    const scope = projectOf(chatKey);
    if (!scope) return all;
    return all.filter((r) => lastPathSegment(r.projectDir) === scope
      || (r.projectNames || []).includes(scope));
  };

  async function directTarget(chatKey, firstWord) {
    const scoped = scopedRuns(chatKey);
    const suffix = directRefSuffix(firstWord);
    const history = suffix || !scoped.some(isDirectable)
      ? await actions.history({ limit: DIRECT_REF_HISTORY })
      : [];
    const refNamesARun = !!suffix && [...actions.listRuns(), ...history]
      .some((r) => String(r.runId || r.id || '').endsWith(suffix) || String(r.pipelineId || '').endsWith(suffix));
    const scope = projectOf(chatKey);
    const inScope = (r) => !scope || lastPathSegment(r.projectDir) === scope
      || (r.projectNames || []).includes(scope);
    const fromHistory = history
      .filter((r) => isDirectable(r) && inScope(r) && !scoped.some((x) => x.runId === r.id || x.pipelineId === r.id))
      .map((r) => ({ runId: r.id, pipelineId: r.id, title: r.title, status: r.status, projectDir: r.projectDir }));
    const target = resolveTarget(refNamesARun ? firstWord : '', [...scoped, ...fromHistory], [],
      { wantLive: true, targetable: DIRECTABLE, noun: 'running or paused' });
    return { ...target, refNamesARun };
  }

  const handlers = {
    start: async () => reply(HELP_TEXT),
    help: async () => reply(HELP_TEXT),

    whoami: async ({ chatKey, platform, msg }) =>
      reply(`platform: **${platform}** · chat: \`${msg.chatId}\` · key: \`${chatKey}\`\nThis chat is allow-listed for commands.`),

    projects: async () => {
      const projects = await actions.listProjects();
      if (!projects.length) return reply('No projects onboarded.');
      return reply(['**Projects:**', ...projects.map((p) => `• ${p.name}`)].join('\n'));
    },

    use: async ({ chatKey, args }) => {
      if (!args[0]) {
        const cur = projectOf(chatKey);
        return reply(cur ? `Active project: **${cur}** (\`/use -\` to clear)` : 'No active project. Commands see all runs. `/use <name>` to scope.');
      }
      if (args[0] === '-') {
        chatContext.set(chatKey, { active_project: null });
        return reply('Cleared. Commands see all runs.');
      }
      const projects = await actions.listProjects();
      const hit = projects.find((p) => p.name === args[0]);
      if (!hit) return reply(`Unknown project "${args[0]}". \`/projects\` lists them.`, 'warning');
      chatContext.set(chatKey, { active_project: hit.name });
      return reply(`Active project: **${hit.name}**; /runs, /status now scope to it.`);
    },

    runs: async ({ chatKey }) => {
      const live = scopedRuns(chatKey);
      const scope = projectOf(chatKey);
      let soon = [];
      try {
        soon = (typeof actions.listScheduled === 'function' ? actions.listScheduled() : [])
          .filter((t) => !scope || lastPathSegment(t.projectDir) === scope)
          .slice(0, 5);
      } catch { soon = []; }
      const sched = soon.map((t) => `\u{1F552} ${t.status === 'missed' ? '**missed** · ' : ''}${t.title || 'Scheduled run'} · ${t.when || t.runAt}`);
      if (!live.length && !sched.length) return reply('No live runs. `/last` shows the latest finished pipeline.');
      const lines = live.length ? ['**Live runs:**', ...live.map(runLine)] : ['No live runs.'];
      if (sched.length) lines.push('', '**Scheduled:**', ...sched);
      return reply(lines.join('\n'));
    },

    last: async () => {
      const rows = await actions.history({ limit: 1 });
      if (!rows.length) return reply('No pipelines yet.');
      const r = rows[0];
      const bits = [runLine({ ...r, runId: r.id })];
      const cost = fmtRunCost(r.runEngine, r.totalCostUsd, r.runEngines);
      if (cost) bits.push(`   **Cost:** ${cost}`);
      const dur = fmtMs(r.totalActiveMs);
      if (dur) bits.push(`   **Active:** ${dur}`);
      return reply(bits.join('\n'));
    },

    status: async ({ chatKey, args }) => {
      const t = resolveTarget(args[0], scopedRuns(chatKey), await actions.history({ limit: 50 }));
      if (t.error) return t.error;
      if (t.row) {
        const r = t.row;
        return reply([runLine({ ...r, runId: r.id }),
          ...(fmtRunCost(r.runEngine, r.totalCostUsd, r.runEngines) ? [`   **Cost:** ${fmtRunCost(r.runEngine, r.totalCostUsd, r.runEngines)}`] : []),
          ...(r.pauseReason ? [`   **Pause reason:** ${describePauseReason(r.pauseReason) || r.pauseReason}`] : []),
          ...(r.pauseDetail ? [`   **${pauseConsequences(r.pauseReason).severity === 'error' ? 'Error' : 'Cause'}:** ${redactAskText(pauseDetailLine(r.pauseDetail))}`] : []),
        ].join('\n'));
      }
      const r = t.run;
      const lines = [runLine(r)];
      const state = actions.runState(r.runId);
      if (state) {
        const ledger = (state.steps || []).filter((s) => !BOOKEND_EXECUTION_IDS.includes(String(s.key || '')));
        const doneSteps = ledger.filter((s) => s.status === 'done').length;
        const nodes = state.stepper?.graph?.nodes || [];
        const active = (state.active || [])
          .map((a) => nodes.find((n) => n.id === a.nodeId)?.label || a.nodeId);
        const activeLabel = active.length === 0 ? '—'
          : (active.length === 1 ? active[0] : `${active.length} agents running`);
        lines.push(`   **Executions:** ${doneSteps}/${ledger.length} done · **Active:** ${activeLabel}`);
        const cost = fmtRunCost(state.runEngine, state.totalCostUsd, state.runEngines);
        if (cost) lines.push(`   **Cost:** ${cost}`);
      }
      const pq = actions.pendingQuestion(r.runId);
      if (pq) {
        const ref = runRef(r.runId);
        lines.push(pq.kind === 'form'
          ? `   ❓ waiting on the \`${pq.form}\` form: \`/answer ${ref} <field>=<value>\``
          : pq.kind === 'workflow'
            ? `   ❓ waiting on you to accept the proposed workflow: \`/approve ${ref}\` · \`/answer ${ref} <what to change>\` · \`/cancel ${ref}\``
            : `   ❓ waiting on you: \`/approve ${ref}\` or \`/answer ${ref} <n>\``);
      }
      return reply(lines.join('\n'));
    },

    cost: async ({ chatKey, args }) => {
      const t = resolveTarget(args[0], scopedRuns(chatKey), await actions.history({ limit: 50 }));
      if (t.error) return t.error;
      if (t.row) return reply(`\`${runRef(t.row.id)}\` cost: ${fmtRunCost(t.row.runEngine, t.row.totalCostUsd, t.row.runEngines) || '$0.00'}`);
      const state = actions.runState(t.run.runId);
      return reply(`\`${runRef(t.run.runId)}\` cost so far: ${fmtRunCost(state?.runEngine, state?.totalCostUsd, state?.runEngines) || '$0.00'}`);
    },

    pause: async ({ chatKey, args, actor }) => {
      const t = resolveTarget(args[0], scopedRuns(chatKey), [], { wantLive: true });
      if (t.error) return t.error;
      await actions.pause(t.run.runId, actor);
      return doneReply(`⏸ Pausing \`${runRef(t.run.runId)}\`; resume from the UI or \`/resume ${runRef(t.run.runId)}\`.`);
    },

    stop: async ({ chatKey, args, actor }) => {
      const live = scopedRuns(chatKey);
      const t = resolveTarget(args[0], live, [], { wantLive: true });
      if (!t.error) {
        await actions.stop(t.run.runId, actor);
        return doneReply(`⏹ Stopping \`${runRef(t.run.runId)}\` (${proseHead(t.run.title || '', 50)}).`);
      }
      const suffix = String(args[0] || '').replace(/^\*/, '').trim();
      if (!suffix) return t.error;
      if (live.some((r) => LIVE.has(String(r.status || ''))
        && (String(r.runId).endsWith(suffix) || String(r.pipelineId || '').endsWith(suffix)))) return t.error;
      const byId = new Map();
      for (const r of live) {
        if (r.status !== 'paused' || !r.pipelineId) continue;
        if (String(r.runId).endsWith(suffix) || String(r.pipelineId).endsWith(suffix)) {
          byId.set(r.pipelineId, { id: r.pipelineId, title: r.title, status: 'paused' });
        }
      }
      const scope = projectOf(chatKey);
      const inScope = (r) => !scope || lastPathSegment(r.projectDir) === scope || (r.projectNames || []).includes(scope);
      for (const r of await actions.history({ limit: 50 })) {
        if ((r.status === 'paused' || r.status === 'interrupted') && inScope(r) && String(r.id).endsWith(suffix) && !byId.has(r.id)) {
          byId.set(r.id, { id: r.id, title: r.title, status: r.status });
        }
      }
      const rows = [...byId.values()];
      if (!rows.length) return t.error;
      if (rows.length > 1) return disambiguate(rows.map((r) => ({ id: r.id, title: r.title, status: r.status })));
      const row = rows[0];
      if (row.status === 'interrupted') {
        return reply(`\`${runRef(row.id)}\` is interrupted; it stays resumable: \`/resume ${runRef(row.id)}\`.`, 'warning');
      }
      const out = await actions.stopPaused(row.id, actor);
      if (out?.ok) return doneReply(`⏹ Stopped \`${runRef(row.id)}\` (${proseHead(row.title || '', 50)}).`);
      return reply(`Could not stop \`${runRef(row.id)}\`: ${redactAskText(out?.error || 'unknown error')}`, 'error');
    },

    resume: async ({ args, actor }) => {
      const engineArg = args.find((a) => SWITCH_ENGINES.includes(String(a).toLowerCase()));
      const engine = engineArg ? String(engineArg).toLowerCase() : null;
      const refs = args.filter((a) => a !== engineArg);
      if (refs.length > 1) return reply(`Unknown engine \`${refs[1]}\`; use ${engineList(SWITCH_ENGINES, (e) => e)}.`, 'warning');
      const ref = refs[0];
      const rows = (await actions.history({ limit: 50 })).filter((r) => r.status === 'paused' || r.status === 'interrupted');
      let t = resolveTarget(ref, [], rows);
      if (t.error) {
        if (!ref && rows.length > 1) {
          return disambiguate(rows.map((r) => ({ id: r.id, title: r.title, status: r.status })));
        }
        if (!ref && !rows.length) return reply('Nothing is paused.', 'warning');
        if (ref || rows.length !== 1) return t.error;
        t = { row: rows[0] };
      }
      const out = engine ? await actions.resume(t.row.id, actor, { engine }) : await actions.resume(t.row.id, actor);
      const on = engine ? ` on ${engineLabel(engine)}` : '';
      if (out?.ok) return reply(`▶️ Resuming \`${runRef(t.row.id)}\`${on}: ${proseHead(t.row.title || '', 50)}`);
      const why = out?.code === 'engine-refused' ? engineRefusalFor(out.error, 'chat') : out?.error;
      return reply(`Could not resume \`${runRef(t.row.id)}\`${on}: ${redactAskText(why || 'unknown error')}`, 'error');
    },

    approve: async (env) => answerDecision(env, 'approve'),
    retry: async (env) => answerDecision(env, 'retry'),
    abort: async (env) => answerDecision(env, 'abort'),
    cancel: async (env) => answerDecision(env, 'cancel'),

    answer: async (env) => {
      const { chatKey, args, actor } = env;
      const t = resolveTarget(args[0] && args[0].startsWith('*') ? args[0] : '', scopedRuns(chatKey), [], { wantLive: true });
      if (t.error) return t.error;
      const pq = actions.pendingQuestion(t.run.runId);
      if (!pq) return reply(`\`${runRef(t.run.runId)}\` is not waiting on a question.`, 'warning');
      const formRef = runRef(t.run.runId);
      if (pq.kind === 'workflow') {
        const hasRefArg = !!(args[0] && args[0].startsWith('*'));
        const change = (hasRefArg ? args.slice(1) : args).join(' ').trim();
        if (!change) return reply(`Say what to change: \`/answer ${formRef} <what to change>\`; or \`/approve ${formRef}\` to accept, \`/cancel ${formRef}\` to cancel.`, 'warning');
        if (await actions.answer(t.run.runId, pq.id, { decision: 'revise', text: change }, actor) === false) return notTaken(formRef);
        return reply(`✏️ \`${formRef}\`: asked Auto to revise the workflow: “${proseHead(change, 120)}”`, 'success');
      }
      if (pq.kind === 'form') {
        if (pq.surface === 'web') {
          return reply(`\`${formRef}\` is waiting on the \`${pq.form}\` form, which is answered in the worca web UI.`, 'warning');
        }
        const fields = promptFields(pq);
        const hasRefArg = !!(args[0] && args[0].startsWith('*'));
        const line = (hasRefArg ? args.slice(1) : args).join(' ').trim();
        const example = fields.filter((f) => !f.when).slice(0, 3)
          .map((f) => `${f.field}=${f.type === 'array' ? '<a,b>' : '<value>'}`).join(' | ')
          || '<field>=<value>';
        const usage = () => reply(
          `Reply: \`/answer ${formRef} ${example}\`\nSeparate fields with \`|\`, list values with \`,\`, escape a literal \`|\`, \`,\`, \`=\` or \`:\` with \`\\\`.`,
          'warning');
        if (!line) return usage();
        const parsed = parseAnswerLine(line, pq, fields.length === 1 ? { bareField: fields[0].field } : {});
        if (parsed.errors.length) {
          return reply(['Could not read that answer:',
            ...parsed.errors.map((e) => `• ${e.path ? `\`${e.path}\`: ` : ''}${e.message}`),
            '', `Reply: \`/answer ${formRef} ${example}\``].join('\n'), 'warning');
        }
        let taken;
        try {
          taken = await actions.answer(t.run.runId, pq.id, { values: parsed.values }, actor);
        } catch (err) {
          if (!err || err.code !== 'INVALID_ANSWER') throw err;
          return reply([`\`${formRef}\`: that answer was rejected:`,
            ...(Array.isArray(err.errors) ? err.errors : []).map((e) => `• ${e.path ? `\`${e.path}\`: ` : ''}${e.message}`),
            '', 'The question is still open.'].join('\n'), 'warning');
        }
        if (taken === false) return notTaken(formRef);
        return reply(`✅ Answered the \`${pq.form}\` form on \`${formRef}\`.`, 'success');
      }
      if (pq.kind !== 'clarify' && pq.kind !== 'questions') {
        return reply(`\`${runRef(t.run.runId)}\` is waiting on ${pq.kind}; use \`/approve\` or \`/retry\`.`, 'warning');
      }
      const questions = Array.isArray(pq.questions) ? pq.questions : [];
      const hasRef = !!(args[0] && args[0].startsWith('*'));
      const rest = (hasRef ? args.slice(1) : args).join(' ').trim();
      const ref = runRef(t.run.runId);
      const usage = () => reply(
        `Need ${questions.length} answer${questions.length === 1 ? '' : 's'}: option numbers, or text for free-text questions, separated by \`|\`.\nExample: \`/answer ${ref} ${questions.map((q) => (q.options?.length ? '1' : '<your answer>')).join(' | ')}\``,
        'warning');
      if (!rest) return usage();
      let parts;
      if (questions.length === 1) {
        parts = [rest];
      } else {
        const tokens = rest.split(/\s+/);
        const allOrdinals = tokens.every((tk) => /^\d+$/.test(tk));
        const everyHasOptions = questions.every((q) => (q.options || []).length > 0);
        parts = allOrdinals && everyHasOptions && !rest.includes('|')
          ? tokens
          : rest.split('|').map((s) => s.trim());
      }
      if (parts.length !== questions.length) return usage();
      const answers = [];
      for (let i = 0; i < questions.length; i++) {
        const q = questions[i];
        const opts = Array.isArray(q.options) ? q.options : [];
        const part = parts[i];
        const n = /^\d+$/.test(part) ? Number(part) : null;
        if (opts.length && n !== null) {
          if (n < 1 || n > opts.length) return reply(`Q${i + 1} has options 1–${opts.length}; got ${n}.`, 'warning');
          answers.push({ id: q.id, choice: opts[n - 1] });
        } else if (q.allowFreeText !== false && part) {
          answers.push({ id: q.id, choice: part });
        } else if (!opts.length) {
          return reply(`Q${i + 1} needs a written answer; got nothing.`, 'warning');
        } else {
          return reply(`Q${i + 1} takes an option number (1–${opts.length}), not text.`, 'warning');
        }
      }
      if (await actions.answer(t.run.runId, pq.id, { answers }, actor) === false) return notTaken(ref);
      return reply(`✅ Answered ${questions.length} question${questions.length === 1 ? '' : 's'} on \`${ref}\`.`, 'success');
    },

    direct: async ({ chatKey, args, msg, platform }) => {
      const t = await directTarget(chatKey, args[0]);
      if (t.error) return t.error;
      const text = directionText(msg.text, { dropRef: t.refNamesARun });
      if (!text) return reply('Usage: `/direct [*ref] <what to change>`', 'warning');
      if (text.length > DIRECTION_MAX_CHARS) {
        return reply(`That direction is ${text.length} characters; the limit is ${DIRECTION_MAX_CHARS}. `
          + 'Shorten it. A truncated direction reaches the agent cut off mid-sentence.', 'warning');
      }
      let rec;
      try {
        rec = await actions.direct(t.run.runId, text, platform);
      } catch (err) {
        if (err && err.code === 'RUN_FINISHED') {
          return reply(`\`${runRef(t.run.runId)}\` has finished; a direction posted now would never be read.`, 'warning');
        }
        if (err && /unknown runId/.test(String(err.message || ''))) {
          return reply(`\`${runRef(t.run.runId)}\` is no longer running. \`/runs\` lists what is.`, 'warning');
        }
        throw err;
      }
      if (!rec) {
        return reply(`Could not file that direction for \`${runRef(t.run.runId)}\`; the run is not addressable yet. Try again in a moment.`, 'warning');
      }
      return reply(`Direction **${rec.id}** recorded for \`${runRef(t.run.runId)}\`; the next step will see it.`, 'success');
    },

    mute: async ({ chatKey, args }) => {
      const ms = parseDuration(args[0]);
      if (!ms) return reply('Usage: `/mute 30m` · `/mute 2h` · `/mute 1d`', 'warning');
      const until = new Date(Date.now() + ms).toISOString();
      chatContext.set(chatKey, { mute_until: until });
      return reply(`🔇 Notifications muted for ${args[0]} (commands still work). \`/unmute\` to lift.`);
    },

    unmute: async ({ chatKey }) => {
      const { muted_messages: muted } = chatContext.get(chatKey);
      chatContext.set(chatKey, { mute_until: null, muted_messages: 0 });
      return reply(`🔔 Notifications back on${muted ? ` (${muted} suppressed while muted)` : ''}.`);
    },
  };

  const GROUP_GUARDED = new Set(['direct', 'answer', 'approve', 'retry', 'abort', 'cancel']);
  function groupRefusal({ msg, plugin, channelConfig, guard }, command) {
    if (msg?.meta?.isGroup === false || guard?.isListedSender(msg?.userId) || channelConfig?.directInGroups === 'anyone') return null;
    return reply(`\`/${command}\` is off in group chats. Send it to the bot in a direct message, `
      + `or add your user ID (\`${msg?.userId}\`) to **Allowed user IDs** in worca → Marketplace → Installed → ${plugin} → Settings.`, 'warning');
  }

  async function answerDecision({ chatKey, args, actor }, verb) {
    const t = resolveTarget(args[0], scopedRuns(chatKey), [], { wantLive: true });
    if (t.error) return t.error;
    const ref = runRef(t.run.runId);
    const pq = actions.pendingQuestion(t.run.runId);
    if (!pq) {
      return reply(`\`${ref}\` is not waiting on a decision.${verb === 'cancel' ? ` \`/stop ${ref}\` stops the run.` : ''}`, 'warning');
    }
    const givingUp = verb === 'abort' || verb === 'cancel';
    let payload;
    let what;
    if (pq.kind === 'gate') {
      if (givingUp) {
        return reply(`Gates have no ${verb}; \`/approve ${ref}\` continues without another cycle, `
          + `\`/retry ${ref}\` runs another cycle, \`/stop ${ref}\` stops the run.`, 'warning');
      }
      payload = { decision: verb === 'approve' ? 'continue' : 'another' };
      what = payload.decision === 'continue' ? 'approved; continuing' : 'sent back for another cycle';
    } else if (pq.kind === 'recovery') {
      const retryOffered = !Array.isArray(pq.recovery?.options) || pq.recovery.options.some((o) => o.id === 'retry');
      if (!givingUp && !retryOffered) {
        const fix = pq.recovery?.finding ? findingText(pq.recovery.finding).fix : '';
        return reply(`Retry can't help here${fix ? `: ${fix}` : '.'} \`/abort ${ref}\` pauses the run.`, 'warning');
      }
      payload = { decision: givingUp ? giveUpOption(pq.recovery?.options).id : 'retry' };
      what = payload.decision === 'retry' ? 'retrying' : payload.decision === 'abort' ? 'aborting the run' : 'pausing the run';
    } else if (pq.kind === 'workflow') {
      if (verb === 'retry') {
        return reply(`To change the proposed workflow, say what to change: \`/answer ${ref} <what to change>\`.`, 'warning');
      }
      payload = { decision: verb === 'approve' ? 'accept' : 'cancel' };
      what = payload.decision === 'accept' ? 'workflow accepted; the run continues' : 'workflow proposal cancelled; the run stops';
    } else {
      return reply(`\`${ref}\` is waiting on ${pq.kind}; use \`/answer ${ref} <n>\`.`, 'warning');
    }
    if (await actions.answer(t.run.runId, pq.id, payload, actor) === false) return notTaken(ref);
    return reply(`✅ \`${ref}\` ${what}.`, 'success');
  }

  return {
    async handleIncoming({ plugin, channelId, platform, channelConfig, msg, onAccepted = null }) {
      const guard = createAllowlistGuard(parseIdList(channelConfig?.allowedChatIds), {
        debug: (m) => logger('info', m),
      }, parseIdList(channelConfig?.allowedUserIds));
      const parsed = parseCommand(msg.text);
      if (!guard.isAllowed({ platform, chatId: msg.chatId })) {
        return parsed ? refuse({ plugin, channelId, platform, channelConfig, msg }, parsed.command) : null;
      }
      if (!guard.isSenderAllowed({ platform, chatId: msg.chatId, userId: msg.userId })) return null;
      if (!parsed) return null;
      const handler = Object.hasOwn(handlers, parsed.command) ? handlers[parsed.command] : null;
      const chatKey = `${platform}:${msg.chatId}`;
      if (!handler) return reply(`Unknown command \`/${parsed.command}\`; \`/help\` lists commands.`, 'warning');
      const meta = msg.meta && typeof msg.meta === 'object' ? msg.meta : {};
      const actor = chatActor({ platform, userName: meta.username || meta.name || meta.userName || null, userId: msg.userId });
      const inGroup = GROUP_GUARDED.has(parsed.command) ? groupRefusal({ msg, plugin, channelConfig, guard }, parsed.command) : null;
      if (inGroup) return inGroup;
      if (typeof onAccepted === 'function') {
        try { onAccepted(); } catch (err) { logger('error', `chat onAccepted observer failed: ${err?.message || err}`); }
      }
      try {
        return await handler({ chatKey, platform, plugin, channelId, channelConfig, guard, msg, args: parsed.args, actor });
      } catch (err) {
        logger('error', `chat command /${parsed.command} failed: ${err?.message || err}`);
        return reply(`Command failed: ${redactAskText(String(err?.message || err)).slice(0, 200)}`, 'error');
      }
    },
  };
}
