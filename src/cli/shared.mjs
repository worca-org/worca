// src/cli/shared.mjs
// What more than one command of the CLI needs: the flag parser and the y/N question of the verb commands, the stop and
// flush helpers of a bench, and the terminal side of a run (attachAndDrive), which the bare run and `worca resume`
// share. Every helper that prints or refuses gets the caller's `out`, `c` and `fail`, as the commands do.
// args.mjs stays apart: tools/sync-plugin-lib.mjs uses it, and it must load alone.
import { createInterface } from 'node:readline';
import { fstatSync } from 'node:fs';
import process from 'node:process';
import { formatExecLine, formatGateHeader, formatRunSummary, formatWorkflowProposal, formatResumeHints, formatSessionHostLine, manifestLabelOf, formatFormErrors, FORM_REPROMPT_MAX } from './render.mjs';
// Ask forms: the prompt FORMATTING lives in render.mjs; the field-by-field asker lives in forms.mjs.
import { projectForm } from '../shared/forms/project.mjs';
import { createFormAsker } from './forms.mjs';
import { flagArgs } from './args.mjs';
import { kindLabel } from '../shared/away-mode/labels.mjs';
import { fmtUsd } from '../shared/format.mjs';
import { compactLogText } from '../shared/log-line.mjs';
import { pauseExitCode, describePauseReason, promptOptions, REASON } from '../core/failure-policy.mjs';
import { sigtermGraceMs } from '../core/drain.mjs';

// ── verb commands ────────────────────────────────────────────────────────────────

/** Tiny per-verb arg parser: positionals plus declared --value / --bool flags.
 *  A `repeatFlags` entry keeps EVERY occurrence, as an array (`--param`, `--input`).
 *  A switch counts whatever stands after its `=`. A bad flag ends the command through `fail`. */
export const argsWith = (fail) => (argv, valueFlags = [], boolFlags = [], repeatFlags = []) =>
  flagArgs(argv, { value: valueFlags, bool: boolFlags, repeat: repeatFlags }, ({ kind, flag }) =>
    kind === 'inline' || fail(kind === 'missing' ? `Flag ${flag} requires a value.` : `Unknown flag: ${flag}`));

/** y/N confirm via readline; --yes short-circuits to true (scripting contract). */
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

// Ctrl+C, a CI cancel (SIGTERM) and a closed terminal (SIGHUP) all STOP a bench
// run: the bench kills the child tree and resolves `stopped`. Left to the default
// action the CLI dies and the script — spawned in its own process group, so the
// terminal's Ctrl+C never reaches it — runs on until its own timeout.
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/**
 * Hold the live bench for as long as a verb runs one, and stop it on a signal.
 * ONE helper for every verb on the CLI that runs a bench: a consumer without it
 * orphans the script on Ctrl+C.
 * @returns {{onBench: Function, requested: () => boolean, release: Function}}
 */
export function benchStopper() {
  let live = null;
  let requested = false;
  const onSignal = () => { requested = true; if (live) live.stop(); };
  for (const sig of STOP_SIGNALS) process.on(sig, onSignal);
  return {
    // A signal that landed before the bench existed is honoured the moment it does.
    onBench: (bench) => { live = bench; if (requested) bench.stop(); },
    requested: () => requested,
    release: () => { for (const sig of STOP_SIGNALS) process.off(sig, onSignal); },
  };
}

/**
 * stdout and stderr over a PIPE are asynchronous on POSIX, and main() ends in
 * process.exit(): whatever is still queued past the 64 KiB pipe buffer is cut.
 * `worca script test --json | jq` got invalid JSON, `worca script show` half a
 * source. The verb's exit code therefore resolves only once both streams have
 * flushed (an empty write's callback runs after everything queued before it).
 * A reader that went away (`| head -1`) is not the verb's failure: its EPIPE
 * is swallowed and the exit code stays the verb's own.
 * @param {Promise<number>} codePromise the verb, already running
 * @returns {Promise<number>}
 */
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

// ── a run in this terminal ───────────────────────────────────────────────────────

/** Budget-refusal line: "$X of $Y spent this week; resets 2026-09-01 00:00 (in 24d 12h)". */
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

/** Await in-flight team-branch pushes (metrics records, team-memory notes) before the CLI exits (decision 24). Never
 *  blocks past its own budget and never changes the exit code — team data must not gate the CLI. */
export async function drainTeamPushes() {
  // Both at once: the exit waits 30 s at most, not one budget per branch kind.
  await Promise.all([
    import('../core/metrics/sync.mjs').then((m) => m.drainFlushes({ timeoutMs: 30_000 })).catch(() => { /* never blocks the exit */ }),
    import('../core/memory-team.mjs').then((m) => m.drainTeamMemoryFlushes({ timeoutMs: 30_000 })).catch(() => { /* never blocks the exit */ }),
  ]);
}

const LEVEL_COLOR = { info: 'reset', debug: 'gray', warn: 'yellow', error: 'red' };

// ── interactive prompts (readline) ───────────────────────────────────────────────

function makeRl() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // In a real TTY, readline consumes Ctrl+C itself: with no rl 'SIGINT' listener it
  // silently close()s and the process-level pause/stop ladder in attachAndDrive never
  // sees the 1st Ctrl+C. Forward it so Ctrl+C — including during an open question
  // prompt — routes to pause() (which rejects the pending question with the pause
  // sentinel and unwinds to paused). Not unit-testable without a PTY; verified manually.
  rl.on('SIGINT', () => process.emit('SIGINT'));
  return rl;
}

// The open prompt's cancel switch: night mode may answer a question while its readline
// prompt is still open, and that prompt must go away or the next one stacks on it.
let promptAbort = null;
const NIGHT_ANSWERED = 'NIGHT_ANSWERED';

function question(rl, q) {
  const signal = promptAbort?.signal;
  if (!signal) return new Promise((res) => rl.question(q, (a) => res(a)));
  return new Promise((res, rej) => {
    // An aborted readline question never calls its callback: settle here instead.
    const cancel = () => rej(Object.assign(new Error('answered by night mode'), { code: NIGHT_ANSWERED }));
    if (signal.aborted) { cancel(); return; }
    signal.addEventListener('abort', cancel, { once: true });
    rl.question(q, { signal }, (a) => { signal.removeEventListener('abort', cancel); res(a); });
  });
}

/**
 * Ask the clarify questions interactively. Each question shows its options (2–4) plus a
 * "type your own" choice. Returns { answers: [{ id, choice }] }.
 */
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
        // Empty input defaults to the first option.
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
        // Treat any other free text as the answer directly.
        choice = raw;
      }
    }
    answers.push({ id: q.id, choice });
  }
  return { answers };
}

/**
 * Ask a loop gate interactively. Shows the open blocking issues and the two choices.
 * Returns { decision: "continue" | "another" }.
 */
async function askGate(rl, issues, header, { out, c }) {
  out('');
  // A graph run names the wire and its budget (`? Loop gate · Reviewer → Implementer  3/3 cycles used`).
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

/**
 * Ask the user how to handle a recoverable error (auth / rate-limit / quota /
 * network). Shows the cause and the row's options (failure-policy.mjs: Retry, plus
 * what giving up does — pause or abort). Returns { decision } with the chosen
 * option's id as the wire value.
 */
async function askRecovery(rl, recovery, { out, c }) {
  const rec = recovery || {};
  const options = Array.isArray(rec.options) && rec.options.length ? rec.options : promptOptions({ outcome: 'pause' });
  out('');
  out(c('yellow', c('bold', `Recoverable ${String(rec.cls || 'error').replace('_', ' ')} error. The pipeline could not reach the model.`)));
  if (rec.message) out(c('gray', `  ${rec.message}`));
  if (rec.network) {
    const until = new Date(rec.network.until).toTimeString().slice(0, 5);
    out(c('gray', `  Waiting for network… ${rec.network.host} is unreachable. worca answers Retry by itself when it answers again (until ${until}).`));
  }
  if (rec.cls === 'auth') out(c('gray', '  Fix: re-authenticate (claude setup-token or /login) in another terminal, then retry.'));
  else out(c('gray', '  Fix: wait out the limit / restore connectivity / top up credit, then retry.'));
  options.forEach((o, i) => out(`  ${i + 1}) ${o.label}`));
  let decision = '';
  while (!decision) {
    const raw = (await question(rl, c('cyan', `Choose [1-${options.length}]: `))).trim();
    const byNumber = options[Number(raw) - 1];
    if (byNumber) decision = byNumber.id;
    else if (/^retry/i.test(raw)) decision = 'retry';
    // 'pause' and 'abort' both mean give up; the option offered names the verdict.
    else if (/^(pause|abort)/i.test(raw)) decision = options.find((o) => o.id !== 'retry')?.id || 'pause';
  }
  return { decision };
}

/**
 * Ask the Auto workflow proposal (spec §9). Empty input accepts, `r` reads one line of
 * revise text, `c` cancels the run. Returns the `workflow` answer payload.
 */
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

// ── shared drive loop ────────────────────────────────────────────────────────────

/**
 * Whether stdin could ever deliver an interactive answer.
 *
 * A TTY always can. A pipe, socket or file redirect MAY — a wrapper script that
 * feeds answers is legitimate — so those pass. `/dev/null` never can: it EOFs on
 * the first read, so the run would start, spend a real agent call, and then be
 * abandoned mid-question. Measured on darwin (and matching linux): `< /dev/null`,
 * a closed fd 0 (Node reopens it on /dev/null) and `spawn(…, {stdio:['ignore',…]})`
 * are all non-TTY CHARACTER devices, while a pipe is a fifo/socket and a redirect
 * is a regular file. An fstat that throws answers "yes" — never refuse a run on a
 * guess.
 */
function stdinCanAnswer() {
  if (process.stdin.isTTY) return true;
  try {
    return !fstatSync(0).isCharacterDevice();
  } catch {
    return true;
  }
}

/**
 * Wire readline Q&A, log/phase rendering, SIGINT pause/stop and the SIGTERM pause
 * onto an orchestrator, then drive it. `start` launches run() or resume(). Returns
 * the process exit code (pauseExitCode, failure-policy.mjs):
 *   0  done — and an INTERACTIVE pause the user chose or a limit/cap forced (they
 *      witnessed it and can resume);
 *   1  a terminal error (a launch failure, an unrecoverable resume, a stop) and an
 *      INTERACTIVE pause an error forced;
 *   2  a usage error (fail());
 *   3  any pause under --yes — the run parked itself (auth/quota/usage limit,
 *      exhausted retries, an error) with nobody attached to resume it, so a
 *      wrapper must not read success. Under --yes a parked run's cause prints
 *      on STDOUT with the pause block; only a terminal error reaches stderr.
 *   143 a SIGTERM (docker stop, a pod eviction, a CI cancel) — the run was paused
 *      for `worca resume`, or the pause did not land within WORCA_SIGTERM_GRACE_MS.
 */
export async function attachAndDrive(orch, flags, start, { out, c, fail }) {
  const { askForm } = createFormAsker({ out, c, question });
  // Refuse an unanswerable interactive run BEFORE start(). The orchestrator
  // constructor is pure (createPipeline runs inside run()), so nothing exists yet:
  // no pipelines row, no run root, no worktree, no spend. Without this, a
  // `worca --prompt … < /dev/null` reached the first clarify question, printed
  // `Failed to read answer: readline was closed` and exited 0 with the row left
  // `running` — a CI job read success on an abandoned run.
  if (!flags.auto && !stdinCanAnswer()) {
    // `--no-human` silences the Auto proposal, the clarify card and agent questions only;
    // the loop-budget and recovery gates still ask (spec D3), so a CI user who passed it
    // must be told which flag is missing (PR #434 review, finding 4).
    const hint = flags.humanInLoop === false
      ? '--no-human leaves the loop-budget and recovery gates interactive; pass --yes for a non-interactive run.'
      : 'pass --yes for a non-interactive run.';
    fail(`stdin cannot answer prompts (it is /dev/null or closed); ${hint}`);
  }
  const rl = flags.auto ? null : makeRl();
  let answering = false; // serialize interactive prompts vs. log rendering
  let answerFailure = null; // a question we could not answer -> non-zero exit

  /**
   * Abandon a prompt we cannot answer: stop the run and force a non-zero exit, so
   * the row never stays `running` and no caller reads success off an abandoned run.
   * A pause/stop already in flight owns the outcome — Ctrl+C must still end
   * `paused`, never `stopped`.
   */
  const abandonAnswer = (err) => {
    if (orch.pauseRequested || !orch.state || orch.state.status !== 'running') return;
    answerFailure = err;
    process.stderr.write('worca: cannot continue without an answer; stopping the run. '
      + 'Use --yes for a non-interactive run.\n');
    // Deferred by ONE microtask, for the same reason answers are: _ask emits
    // `question` BEFORE it parks pendingQuestion, so a SYNCHRONOUS throw in the
    // handler below would reach stop() with nothing parked to reject — and the ask
    // parked a moment later would then hang the run forever, which is the very
    // outcome this guard exists to prevent.
    queueMicrotask(() => {
      if (orch.pauseRequested || !orch.state || orch.state.status !== 'running') return;
      orch.stop();
    });
  };

  // stdin reaching EOF *while a question is open* does not throw: readline simply
  // closes and never invokes the question callback, so the awaited answer never
  // settles, the event loop drains and node exits 0 with the run abandoned. Treat
  // it as a failed answer — but ONLY while the run is still running: our own
  // rl.close() in the finally below also fires with `answering` still true when a
  // prompt was interrupted by Ctrl+C (the pause settles start() first, and the
  // parked rl.question never resolves), and that is not a lost answer.
  if (rl) {
    rl.on('close', () => {
      if (!answering) return;
      if (orch.pauseRequested || !orch.state || orch.state.status !== 'running') return;
      process.stderr.write('Failed to read answer: stdin closed\n');
      abandonAnswer(new Error('stdin closed'));
    });
  }

  // ── event wiring ──────────────────────────────────────────────────────────────
  // The run renders its `exec` stream and nothing else: the v1 `phase` event and
  // its renderer died with the v1 engine, and the preflight/done BOOKENDS are
  // exec rows now (x:preflight:1 / x:done:1) that render nothing.
  orch.on('exec', (ev) => {
    // A user STOP surfaces as `exec error 'aborted'` on the in-flight execution
    // while its ledger row is 'stopped'; the harness prints the stop line itself.
    if (ev.status === 'error' && orch.state && orch.state.status === 'stopped') return;
    // The exec payload carries no durationMs (spec §5.7) — the ledger rows do,
    // and they are final by the time a terminal exec arrives. A composite
    // parent has no row of its own: its slices (parentExecutionId) are summed,
    // time and spend alike; a slice's own event keeps its own cost.
    let e = ev;
    if (ev.status !== 'start') {
      const rows = Array.isArray(orch.state && orch.state.steps) ? orch.state.steps : [];
      // By `executionId`, never by `key` — Task 14's rule for step rows: today's
      // bookends are key-only, and a v1 row's key is a phase name.
      const mine = rows.filter((s) => s && (s.executionId === ev.executionId || s.parentExecutionId === ev.executionId));
      if (mine.length) {
        e = { ...ev, durationMs: mine.reduce((a, s) => a + (s.activeMs || 0), 0) };
        if (ev.kind !== 'task') e.costUsd = mine.reduce((a, s) => a + (s.costUsd || 0), 0);
      }
    }
    const line = formatExecLine(e, orch.state && orch.state.stepper, { color: c, engine: orch.claude?.engine || null });
    if (line) out(line);
  });

  // Session groups (Task 55): one line per transition that matters (open, degrade, dispatch, rotate, restart, resume,
  // a failed dispatch, close); formatSessionHostLine gives null for the rest.
  orch.on('sessionHost', (ev) => {
    if (answering) return; // avoid interleaving with an open question prompt
    const line = formatSessionHostLine(ev, { labelOf: manifestLabelOf(orch.state && orch.state.stepper), color: c });
    if (line) out(line);
  });

  orch.on('log', ({ source, level, text, kind }) => {
    if (answering) return; // avoid interleaving with an open question prompt
    const color = LEVEL_COLOR[level] || 'reset';
    out(c('gray', `  [${source}] `) + c(color, compactLogText({ text, kind, level })));   // a reasoning entry is one line here
  });

  orch.on('artifact', ({ kind, path }) => {
    out(c('gray', `  ↳ ${kind}: ${path}`));
  });

  orch.on('error', ({ message }) => {
    process.stderr.write(c('red', `Error: ${message}`) + '\n');
  });

  // The WHOLE payload is kept: a graph run's gate question carries `wireId`,
  // which the header formatter resolves against the manifest.
  orch.on('question', async (payload) => {
    const { id, kind, questions, issues, recovery, agent } = payload;
    if (kind === 'plan') {
      // A plan ask is answered in the worca app, by a person or by Away mode once it resumes there. Pause, so the hold
      // stays in the resume point. Deferred one microtask, like abandonAnswer: _ask emits `question`
      // before it parks pendingQuestion.
      out(c('yellow', `The plan ${payload.plan?.file || ''} is waiting for approval in the worca app; pausing the run.`));
      queueMicrotask(() => {
        if (orch.pauseRequested || !orch.state || orch.state.status !== 'running') return;
        orch.pause();
      });
      return;
    }
    if (flags.auto || !rl) return; // auto mode resolves internally
    answering = true;
    const ctrl = new AbortController();
    promptAbort = ctrl;
    promptAbort.questionId = id;
    try {
      if (kind === 'clarify') {
        const answer = await askClarify(rl, questions || [], { out, c });
        orch.answer(id, answer);
      } else if (kind === 'gate') {
        // One engine: every gate question is a graph question, so the header is
        // built unconditionally. (The `graphRun()` gate that used to guard this
        // died with the phase listener — leaving the call was a ReferenceError
        // waiting for the first interactive gate.)
        const answer = await askGate(rl, issues || [],
          formatGateHeader(payload, orch.state && orch.state.stepper), { out, c });
        orch.answer(id, answer);
      } else if (kind === 'recovery') {
        const payload = await askRecovery(rl, recovery, { out, c });
        orch.answer(id, payload);
      } else if (kind === 'workflow') {
        const answer = await askWorkflow(rl, payload.workflow, { out, c });
        orch.answer(id, answer);
      } else if (kind === 'questions') {
        out(c('yellow', c('bold', `${agent || 'Agent'} has questions:`)));
        const payload = await askClarify(rl, questions || [], { out, c });
        orch.answer(id, payload);
      } else if (kind === 'form') {
        if (payload.surface === 'web') {
          // Spec §8 (as corrected by ruling X11) lets a form declare that a text
          // answer is meaningless. Chat prints it and keeps waiting — a chat run
          // lives in ui/server.mjs's runs Map and a browser can answer it. A CLI
          // run owns its orchestrator in-process, and `question-resolved` is a
          // browser-only WebSocket broadcast, so NOTHING here can ever answer it.
          // Waiting would hang forever with the pipelines row left `running`
          // (MAJ-7). Print what was asked, say where it is answered, abandon.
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
              orch.answer(id, answer);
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
      // Night mode answered while the prompt was open: nothing to answer, nothing failed.
      if (err?.code === NIGHT_ANSWERED) { out(''); return; }
      process.stderr.write(`Failed to read answer: ${err?.message || err}\n`);
      // Never swallow: orch.answer() was not called, so the ask stays open and the
      // run would hang on it (or be abandoned at EOF with its row left `running`
      // while node exits 0). This is also the arm any THROW inside askClarify /
      // askGate / askRecovery lands in — the shape the P6 graphRun() ReferenceError
      // took — so failing loudly here is what turns that class of bug into a
      // visible failure instead of a silent hang.
      abandonAnswer(err);
    } finally {
      answering = false;
      if (promptAbort === ctrl) promptAbort = null;
    }
  });

  orch.on('night-decision', ({ id, kind, record }) => {
    // Close the readline prompt night mode just made moot.
    if (promptAbort && promptAbort.questionId === id && !record?.guardrail) promptAbort.abort();
    const what = record?.guardrail
      ? `paused: ${String(record.rationale || record.guardrail).replace(/^Paused:\s*/, '')}`
      : `answered ${kindLabel(kind)} ${id}: ${String(record?.choice).slice(0, 120)}`;
    out(c('magenta', `Away mode ${what}${record?.flagged && !record?.guardrail ? ' (please check)' : ''}`));
  });

  orch.on('recovery-auto', ({ id }) => {
    // The network came back and the harness answered Retry: close the readline prompt it made moot.
    if (promptAbort && promptAbort.questionId === id) promptAbort.abort();
    out(c('green', 'Network back. Retrying.'));
  });

  // Ctrl+C: 1st -> graceful pause (falls back to stop when not pausable);
  // 2nd -> stop; 3rd -> hard exit.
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
    process.exit(130);
  };
  process.on('SIGINT', onSigint);

  // SIGTERM: a supervisor winding the run up. Pause it like the first Ctrl+C, so it
  // stays resumable and the task source hears needs-human (reason 'terminated'),
  // let start() settle while that pause persists, then exit 143. A second SIGTERM
  // changes nothing. The grace bounds a wedged pause: an exit before the
  // supervisor's SIGKILL still runs the exit hooks that end the agent children.
  let terminated = false;
  const onSigterm = () => {
    if (terminated) return;
    terminated = true;
    const graceMs = sigtermGraceMs();
    setTimeout(() => {
      process.stderr.write(`worca: the run did not pause within ${Math.round(graceMs / 1000)} s of SIGTERM; exiting\n`);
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
    // Once terminated, the handler stays: a later SIGTERM must not kill the exit it waits for.
    if (!terminated) process.removeListener('SIGTERM', onSigterm);
  }

  out('');
  if (result?.status === 'done') {
    out(c('green', c('bold', 'Pipeline complete.')));
    // v2 runs: `Result: <path|value>` (or the amber quiescence line), then
    // `N executions · <active> active · $<cost>`; [] on a v1 run.
    const summary = formatRunSummary(orch.state);
    if (summary.length) {
      out(summary[0].startsWith('Finished at quiescence') ? c('yellow', summary[0]) : summary[0]);
      for (const line of summary.slice(1)) out(line);
    }
  } else if (result?.status === 'paused') {
    // An error-pause reads as a failure the user can pick up again: the cause on
    // its own line, then the reassurance that nothing was thrown away.
    if (result.reason === REASON.ERROR) {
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
  // An unanswered question is a failure even if the run somehow settled `done`.
  if (answerFailure) return 1;
  if (result?.status === 'done') return 0;
  // The exit code for a pause is a consequence of its reason (failure-policy.mjs):
  // 0 only when someone is attached to resume it (interactive — pinned by the
  // MAJ-7 Ctrl+C pitfall test) and no error forced it; 1 for an interactive
  // error-pause; 3 under --yes, where every pause is the run parking ITSELF with
  // nobody left to resume (0 would let a CI job go green on a run that did no
  // work; 2 is fail()'s usage-error code).
  if (result?.status === 'paused') return pauseExitCode(result.reason, flags.auto);
  return 1;
}
