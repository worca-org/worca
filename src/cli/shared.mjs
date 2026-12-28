import { createInterface } from 'node:readline';
import { pauseNoteOf } from '../shared/cli-finding.mjs';
import { fstatSync } from 'node:fs';
import process from 'node:process';
import { formatExecLine, formatGateHeader, formatRunSummary, formatWorkflowProposal, formatResumeHints, formatSessionHostLine, manifestLabelOf, formatFormErrors, FORM_REPROMPT_MAX } from './render.mjs';
import { projectForm } from '../shared/forms/project.mjs';
import { createFormAsker } from './forms.mjs';
import { flagArgs } from './args.mjs';
import { kindLabel } from '../shared/away-mode/labels.mjs';
import { fmtUsd } from '../shared/format.mjs';
import { compactLogText } from '../shared/log-line.mjs';
import { pauseExitCode, describePauseReason, promptOptions, REASON } from '../core/failure-policy.mjs';
import { sigtermGraceMs } from '../core/drain.mjs';
import { actorOf } from '../core/identity.mjs';
import { cliChecksApply, startBootCheck, bootWarnings, otherSideProjects } from '../core/cli-check.mjs';

export const argsWith = (fail) => (argv, valueFlags = [], boolFlags = [], repeatFlags = []) =>
  flagArgs(argv, { value: valueFlags, bool: boolFlags, repeat: repeatFlags }, ({ kind, flag }) =>
    kind === 'inline' || fail(kind === 'missing' ? `Flag ${flag} requires a value.` : `Unknown flag: ${flag}`));

export async function confirmPlugin(msg, yes, { out, c }) {
  if (yes) return true;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.on('SIGINT', () => { rl.close(); out(''); process.exit(130); });
  try {
    const a = (await question(rl, c('cyan', `${msg} [y/N] `))).trim();
    return /^y(es)?$/i.test(a);
  } finally {
    rl.close();
  }
}

const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

export function benchStopper() {
  let live = null;
  let requested = false;
  const onSignal = () => { requested = true; if (live) live.stop(); };
  for (const sig of STOP_SIGNALS) process.on(sig, onSignal);
  return {
    onBench: (bench) => { live = bench; if (requested) bench.stop(); },
    requested: () => requested,
    release: () => { for (const sig of STOP_SIGNALS) process.off(sig, onSignal); },
  };
}

export async function flushed(codePromise) {
  const streams = [process.stdout, process.stderr];
  const gone = new Set();
  for (const s of streams) s.on('error', () => gone.add(s));
  const code = await codePromise;
  await Promise.all(streams.map((s) => (gone.has(s) ? null : new Promise((res) => {
    s.once('error', () => res());
    s.write('', () => res());
  }))));
  return code;
}

export function budgetRefusalDetail(b) {
  const p = (x) => String(x).padStart(2, '0');
  const d = new Date(b.windowEndMs);
  const when = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  const days = Math.floor(b.msUntilReset / 86400000);
  const hours = Math.floor((b.msUntilReset % 86400000) / 3600000);
  const periodWord = b.resetPeriod === 'weekly' ? 'week' : 'month';
  return `${fmtUsd(b.windowSpendUsd, { round: 'fixed' })} of ${fmtUsd(b.totalLimitUsd, { round: 'fixed' })} spent this ${periodWord}; `
    + `resets ${when} (in ${days}d ${hours}h)`;
}

export async function drainTeamPushes() {
  await Promise.all([
    import('../core/metrics/sync.mjs').then((m) => m.drainFlushes({ timeoutMs: 30_000 })).catch(() => {}),
    import('../core/memory-team.mjs').then((m) => m.drainTeamMemoryFlushes({ timeoutMs: 30_000 })).catch(() => {}),
  ]);
}

const LEVEL_COLOR = { info: 'reset', debug: 'gray', warn: 'yellow', error: 'red' };

function makeRl() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.on('SIGINT', () => process.emit('SIGINT'));
  return rl;
}

let promptAbort = null;
const NIGHT_ANSWERED = 'NIGHT_ANSWERED';

function question(rl, q) {
  const signal = promptAbort?.signal;
  if (!signal) return new Promise((res) => rl.question(q, (a) => res(a)));
  return new Promise((res, rej) => {
    const cancel = () => rej(Object.assign(new Error('answered by night mode'), { code: NIGHT_ANSWERED }));
    if (signal.aborted) { cancel(); return; }
    signal.addEventListener('abort', cancel, { once: true });
    rl.question(q, { signal }, (a) => { signal.removeEventListener('abort', cancel); res(a); });
  });
}

async function askClarify(rl, questions, { out, c }) {
  const answers = [];
  for (const q of questions) {
    out('');
    out(c('bold', `Q: ${q.question}`));
    const opts = (q.options || []).filter((o) => o && o.trim());
    opts.forEach((o, i) => out(`  ${i + 1}) ${o}`));
    const ownIndex = opts.length + 1;
    out(`  ${ownIndex}) type your own`);
    let choice = '';
    while (!choice) {
      const raw = (await question(rl, c('cyan', 'Choose [number or text]: '))).trim();
      if (!raw) {
        choice = opts[0] || '';
        if (choice) break;
        continue;
      }
      const n = Number(raw);
      if (Number.isInteger(n) && n >= 1 && n <= opts.length) {
        choice = opts[n - 1];
      } else if (Number.isInteger(n) && n === ownIndex) {
        choice = (await question(rl, c('cyan', 'Your answer: '))).trim();
      } else {
        choice = raw;
      }
    }
    answers.push({ id: q.id, choice });
  }
  return { answers };
}

async function askGate(rl, issues, header, { out, c }) {
  out('');
  out(c('yellow', c('bold', header || 'Loop gate: maximum cycles reached.')));
  out(c('yellow', 'Open critical/major issues:'));
  if (!issues || issues.length === 0) {
    out('  (none reported)');
  } else {
    for (const it of issues) {
      out(`  - ${c('red', `[${it.severity}]`)} ${it.title}${it.location ? c('gray', ` (${it.location})`) : ''}`);
      if (it.detail) out(c('gray', `      ${it.detail}`));
    }
  }
  out('  1) Don\'t have another cycle and continue');
  out('  2) I approve another cycle');
  let decision = '';
  while (!decision) {
    const raw = (await question(rl, c('cyan', 'Choose [1-2]: '))).trim();
    if (raw === '1' || /^cont/i.test(raw)) decision = 'continue';
    else if (raw === '2' || /^(another|approve)/i.test(raw)) decision = 'another';
  }
  return { decision };
}

async function askRecovery(rl, recovery, { out, c }) {
  const rec = recovery || {};
  const options = Array.isArray(rec.options) && rec.options.length ? rec.options : promptOptions({ outcome: 'pause' });
  out('');
  const finding = rec.finding || null;
  if (finding) out(c('yellow', c('bold', rec.message)));
  else out(c('yellow', c('bold', `Recoverable ${String(rec.cls || 'error').replace('_', ' ')} error. The pipeline could not reach the model.`)));
  if (rec.message && !finding) out(c('gray', `  ${rec.message}`));
  if (rec.network) {
    const until = new Date(rec.network.until).toTimeString().slice(0, 5);
    out(c('gray', `  Waiting for network… ${rec.network.host} is unreachable. worca answers Retry by itself when it answers again (until ${until}).`));
  }
  if (!finding && rec.cls === 'auth') out(c('gray', '  Fix: re-authenticate (claude setup-token or /login) in another terminal, then retry.'));
  else if (!finding) out(c('gray', '  Fix: wait out the limit / restore connectivity / top up credit, then retry.'));
  options.forEach((o, i) => out(`  ${i + 1}) ${o.label}`));
  let decision = '';
  while (!decision) {
    const raw = (await question(rl, c('cyan', `Choose [1-${options.length}]: `))).trim();
    const byNumber = options[Number(raw) - 1];
    if (byNumber) decision = byNumber.id;
    else if (/^retry/i.test(raw) && options.some((o) => o.id === 'retry')) decision = 'retry';
    else if (/^(pause|abort)/i.test(raw)) decision = options.find((o) => o.id !== 'retry')?.id || 'pause';
  }
  return { decision };
}

async function askWorkflow(rl, workflow, { out, c }) {
  out('');
  for (const line of formatWorkflowProposal(workflow)) out(c('yellow', line));
  out('  a) Accept and run');
  out('  r) Revise: describe what to change');
  out('  c) Cancel the run');
  for (;;) {
    const raw = (await question(rl, c('cyan', 'Choose [a/r/c]: '))).trim().toLowerCase();
    if (raw === '' || raw === 'a' || raw === 'accept') return { decision: 'accept' };
    if (raw === 'c' || raw === 'cancel') return { decision: 'cancel' };
    if (raw === 'r' || raw === 'revise') {
      const text = (await question(rl, c('cyan', 'What should change? '))).trim();
      if (text) return { decision: 'revise', text };
    }
  }
}

function stdinCanAnswer() {
  if (process.stdin.isTTY) return true;
  try {
    return !fstatSync(0).isCharacterDevice();
  } catch {
    return true;
  }
}

let warned = false;

export async function warnCliProblems({ mock = false, write = (s) => process.stderr.write(s), apply = cliChecksApply, check = startBootCheck, side = () => otherSideProjects() } = {}) {
  try {
    if (mock || warned || !apply()) return;
    warned = true;
    for (const line of bootWarnings({ rows: await check(), side: await side() })) write(`worca: warning: ${line}\n`);
  } catch {}
}

const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143 };

export const signalExitCode = (signal, code) => SIGNAL_EXIT[signal] ?? code;

export async function awaitBackgroundChecks(orch, { proc = process } = {}) {
  let received = null;
  const on = (signal) => () => { received ||= signal; orch.stopBackgroundChecks?.(); };
  const onInt = on('SIGINT');
  const onTerm = on('SIGTERM');
  proc.on('SIGINT', onInt);
  proc.on('SIGTERM', onTerm);
  try { await orch.backgroundChecks?.(); } finally {
    proc.off('SIGINT', onInt);
    proc.off('SIGTERM', onTerm);
  }
  return received;
}

export async function attachAndDrive(orch, flags, start, { out, c, fail, warnCli = warnCliProblems }) {
  void warnCli({ mock: !!orch.claude?.mock });
  const { askForm } = createFormAsker({ out, c, question });
  if (!flags.auto && !stdinCanAnswer()) {
    const hint = flags.humanInLoop === false
      ? '--no-human leaves the loop-budget and recovery gates interactive; pass --yes for a non-interactive run.'
      : 'pass --yes for a non-interactive run.';
    fail(`stdin cannot answer prompts (it is /dev/null or closed); ${hint}`);
  }
  const rl = flags.auto ? null : makeRl();
  let answering = false;
  let answerFailure = null;

  const abandonAnswer = (err) => {
    if (orch.pauseRequested || !orch.state || orch.state.status !== 'running') return;
    answerFailure = err;
    process.stderr.write('worca: cannot continue without an answer; stopping the run. '
      + 'Use --yes for a non-interactive run.\n');
    queueMicrotask(() => {
      if (orch.pauseRequested || !orch.state || orch.state.status !== 'running') return;
      orch.stop();
    });
  };

  if (rl) {
    rl.on('close', () => {
      if (!answering) return;
      if (orch.pauseRequested || !orch.state || orch.state.status !== 'running') return;
      process.stderr.write('Failed to read answer: stdin closed\n');
      abandonAnswer(new Error('stdin closed'));
    });
  }

  orch.on('exec', (ev) => {
    if (ev.status === 'error' && orch.state && orch.state.status === 'stopped') return;
    let e = ev;
    if (ev.status !== 'start') {
      const rows = Array.isArray(orch.state && orch.state.steps) ? orch.state.steps : [];
      const mine = rows.filter((s) => s && (s.executionId === ev.executionId || s.parentExecutionId === ev.executionId));
      if (mine.length) {
        e = { ...ev, durationMs: mine.reduce((a, s) => a + (s.activeMs || 0), 0) };
        if (ev.kind !== 'task') e.costUsd = mine.reduce((a, s) => a + (s.costUsd || 0), 0);
      }
    }
    const line = formatExecLine(e, orch.state && orch.state.stepper, { color: c, engine: orch.claude?.engine || null });
    if (line) out(line);
  });

  orch.on('sessionHost', (ev) => {
    if (answering) return;
    const line = formatSessionHostLine(ev, { labelOf: manifestLabelOf(orch.state && orch.state.stepper), color: c });
    if (line) out(line);
  });

  orch.on('log', ({ source, level, text, kind }) => {
    if (answering) return;
    const color = LEVEL_COLOR[level] || 'reset';
    out(c('gray', `  [${source}] `) + c(color, compactLogText({ text, kind, level })));
  });

  orch.on('artifact', ({ kind, path }) => {
    out(c('gray', `  ↳ ${kind}: ${path}`));
  });

  orch.on('error', ({ message }) => {
    process.stderr.write(c('red', `Error: ${message}`) + '\n');
  });

  orch.on('question', async (payload) => {
    const { id, kind, questions, issues, recovery, agent } = payload;
    if (kind === 'plan') {
      out(c('yellow', `The plan ${payload.plan?.file || ''} is waiting for approval in the worca app; pausing the run.`));
      queueMicrotask(() => {
        if (orch.pauseRequested || !orch.state || orch.state.status !== 'running') return;
        orch.pause();
      });
      return;
    }
    if (flags.auto || !rl) return;
    const terminalActor = actorOf(null);
    answering = true;
    const ctrl = new AbortController();
    promptAbort = ctrl;
    promptAbort.questionId = id;
    try {
      if (kind === 'clarify') {
        const answer = await askClarify(rl, questions || [], { out, c });
        orch.answer(id, answer, terminalActor);
      } else if (kind === 'gate') {
        const answer = await askGate(rl, issues || [],
          formatGateHeader(payload, orch.state && orch.state.stepper), { out, c });
        orch.answer(id, answer, terminalActor);
      } else if (kind === 'recovery') {
        const payload = await askRecovery(rl, recovery, { out, c });
        orch.answer(id, payload, terminalActor);
      } else if (kind === 'workflow') {
        const answer = await askWorkflow(rl, payload.workflow, { out, c });
        orch.answer(id, answer, terminalActor);
      } else if (kind === 'questions') {
        out(c('yellow', c('bold', `${agent || 'Agent'} has questions:`)));
        const payload = await askClarify(rl, questions || [], { out, c });
        orch.answer(id, payload, terminalActor);
      } else if (kind === 'form') {
        if (payload.surface === 'web') {
          out('');
          const projected = projectForm(payload).split('\n');
          out(c('bold', `? ${projected[0]}`));
          for (const line of projected.slice(1)) out(line);
          out(c('yellow', 'This form is answered in the worca web UI.'));
          abandonAnswer(new Error(`form "${payload.form}" is web-only`));
        } else {
          out(c('yellow', c('bold', `${agent || 'Agent'} needs a form answered:`)));
          for (let attempt = 1; ; attempt++) {
            const answer = await askForm(rl, payload);
            try {
              orch.answer(id, answer, terminalActor);
              break;
            } catch (err) {
              if (!err || err.code !== 'INVALID_ANSWER') throw err;
              for (const line of formatFormErrors(err.errors)) out(c('red', line));
              if (attempt >= FORM_REPROMPT_MAX) {
                throw new Error(`form "${payload.form}" was rejected ${attempt} times`);
              }
            }
          }
        }
      }
    } catch (err) {
      if (err?.code === NIGHT_ANSWERED) { out(''); return; }
      process.stderr.write(`Failed to read answer: ${err?.message || err}\n`);
      abandonAnswer(err);
    } finally {
      answering = false;
      if (promptAbort === ctrl) promptAbort = null;
    }
  });

  orch.on('night-decision', ({ id, kind, record }) => {
    if (promptAbort && promptAbort.questionId === id && !record?.guardrail) promptAbort.abort();
    const what = record?.guardrail
      ? `paused: ${String(record.rationale || record.guardrail).replace(/^Paused:\s*/, '')}`
      : `answered ${kindLabel(kind)} ${id}: ${String(record?.choice).slice(0, 120)}`;
    out(c('magenta', `Away mode ${what}${record?.flagged && !record?.guardrail ? ' (please check)' : ''}`));
  });

  orch.on('recovery-auto', ({ id }) => {
    if (promptAbort && promptAbort.questionId === id) promptAbort.abort();
    out(c('green', 'Network back. Retrying.'));
  });

  let sigints = 0;
  const onSigint = () => {
    sigints += 1;
    if (sigints === 1) {
      if (orch.pause()) {
        out(c('yellow', '\nPausing… (Ctrl+C again to stop instead)'));
        return;
      }
      out(c('yellow', '\nStopping…'));
      orch.stop();
      return;
    }
    if (sigints === 2) {
      out(c('yellow', '\nStopping…'));
      orch.stop();
      return;
    }
    orch.stopBackgroundChecks?.();
    process.exit(130);
  };
  process.on('SIGINT', onSigint);

  let terminated = false;
  const onSigterm = () => {
    if (terminated) return;
    terminated = true;
    const graceMs = sigtermGraceMs();
    setTimeout(() => {
      process.stderr.write(`worca: the run did not pause within ${Math.round(graceMs / 1000)} s of SIGTERM; exiting\n`);
      orch.stopBackgroundChecks?.();
      process.exit(143);
    }, graceMs).unref();
    out(c('yellow', '\nSIGTERM received; pausing the run…'));
    orch.pauseForSignal('SIGTERM');
  };
  process.on('SIGTERM', onSigterm);

  let result;
  try {
    result = await start();
  } finally {
    if (rl) rl.close();
    process.removeListener('SIGINT', onSigint);
    if (!terminated) process.removeListener('SIGTERM', onSigterm);
  }

  out('');
  if (result?.status === 'done') {
    out(c('green', c('bold', 'Pipeline complete.')));
    const summary = formatRunSummary(orch.state);
    if (summary.length) {
      out(summary[0].startsWith('Finished at quiescence') ? c('yellow', summary[0]) : summary[0]);
      for (const line of summary.slice(1)) out(line);
    }
  } else if (result?.status === 'paused') {
    const note = (result.reason === REASON.ERROR || result.reason === REASON.RECOVERABLE) ? pauseNoteOf(result.detail) : null;
    if (note) {
      const paint = result.reason === REASON.ERROR ? 'red' : 'yellow';
      const bare = (t) => t.replace(/`/g, '');
      out(c(paint, c('bold', `Pipeline paused: ${bare(note.before).replace(/\.$/, '')}.`)));
      for (const line of [note.cause, note.fix]) if (line) out(c(paint, `  ${bare(line)}`));
      out(c('yellow', 'Nothing was discarded: the worktree and the run position are kept.'));
    } else if (result.reason === REASON.ERROR) {
      out(c('red', c('bold', 'Pipeline paused after an error.')));
      if (result.detail) out(c('red', `  ${result.detail}`));
      out(c('yellow', 'Nothing was discarded: the worktree and the run position are kept.'));
    } else if (result.reason === REASON.RECOVERABLE) {
      out(c('yellow', c('bold', 'Pipeline paused on a recoverable error; resume once it clears.')));
      if (result.detail) out(c('yellow', `  ${result.detail}`));
      out(c('yellow', 'Nothing was discarded: the worktree and the run position are kept.'));
    } else if (result?.reason) {
      const label = describePauseReason(result.reason) || result.reason;
      out(c('yellow', `Pipeline paused: ${label}${result.detail ? `; ${result.detail}` : ''}`));
    } else {
      out(c('yellow', 'Pipeline paused.'));
    }
    for (const line of formatResumeHints(result, orch.state.id, { color: c })) out(line);
  } else if (result?.status === 'stopped') {
    out(c('yellow', 'Pipeline stopped.'));
  } else {
    out(c('red', `Pipeline ended with status: ${result?.status || 'unknown'}`));
  }
  if (result?.pipelineDir) {
    out(`Pipeline directory: ${c('bold', result.pipelineDir)}`);
  }
  if (terminated) return 143;
  if (answerFailure) return 1;
  if (result?.status === 'done') return 0;
  if (result?.status === 'paused') return pauseExitCode(result.reason, flags.auto);
  return 1;
}
