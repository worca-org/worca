// src/core/engines/turn.mjs
// One turn of an engine CLI, from the stored session to the reply: the part every adapter but Claude's does alike.
// runEngineTurn redacts what leaves the turn, says a stored session of another engine, runs the process, counts the
// main agent's tool calls against the turn cap, starts a session the CLI lost again once, words the failure and cleans
// up. An adapter (qwen, gemini, cursor, goose, opencode, copilot, codex) brings a spec with its own part: the stream,
// the rules, the argv, the env and the refusals. Claude keeps its own runner (engines/claude.mjs).
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readRegularTextSync } from '../regular-file.mjs';
import { worcaHome } from '../projects.mjs';
import { createRedactor } from '../redact.mjs';
import { strongestClass } from '../recoverable-error.mjs';
import { abortError } from '../async-util.mjs';
import { superviseSpawn, safeEmit } from './spawn.mjs';
import { sessionGoneEvent } from './session-errors.mjs';

// ── what the adapters' prepare step shares ───────────────────────────────────

/** The engine's own session in a stored session id (`gemini:<uuid>`), or null when the id is another engine's. */
export function storedSessionOf(prefix, sessionId) {
  return typeof sessionId === 'string' && sessionId.startsWith(prefix) && sessionId.length > prefix.length
    ? sessionId.slice(prefix.length) : null;
}

/** A spawn's --mcp-config document. Throws, naming the file, when it cannot be read. */
export function readMcpConfig(mcpConfigPath, bin) {
  try { return JSON.parse(readRegularTextSync(mcpConfigPath)); } catch (err) { throw new Error(`${bin}: cannot read the MCP config ${mcpConfigPath}: ${err.message}`); }
}

/** The --mcp-config servers of a spawn, or null when it names none. Throws when the file cannot be read. */
export function readMcpServers(mcpConfigPath, bin) {
  if (!mcpConfigPath) return null;
  const doc = readMcpConfig(mcpConfigPath, bin);
  const servers = doc && typeof doc.mcpServers === 'object' && doc.mcpServers ? doc.mcpServers : {};
  return Object.keys(servers).length ? servers : null;
}

/** The system prompt folded into the prompt behind a delimiter (no flag, or one too long for argv). */
export const foldSystemPrompt = (sys, prompt) => (sys ? `=== SYSTEM ===\n${sys}\n=== END SYSTEM ===\n\n${String(prompt ?? '')}` : String(prompt ?? ''));

/**
 * A Claude command rule's command: `Bash(git push:*)` / `Bash(git push *)` / `Bash(curl)` -> 'git push' / 'curl';
 * '' for a rule over every command (`Bash(*)`); null for anything that is not a command rule or holds a wildcard
 * mid-command (no prefix can say it).
 */
export function commandRuleBody(rule) {
  const m = /^Bash\((.*)\)$/.exec(String(rule).trim());
  if (!m) return null;
  const body = m[1].trim().replace(/(?::\*| \*)$/, '').trim();
  if (!body || body === '*') return '';
  // Why: An inner wildcard never matches in a prefix rule: passed on, the deny would block nothing yet look held.
  return /[*?]/.test(body) ? null : body;
}

/** A spawn's `maxTurns` as the turn's cap: a whole number above 0, else null (no cap). */
export const turnCapOf = (maxTurns) => (Number.isInteger(maxTurns) && maxTurns > 0 ? maxTurns : null);

// ── the turn ─────────────────────────────────────────────────────────────────

/**
 * The redaction of a turn's secret `values` (MCP registry secrets, an endpoint's key): `onEvent` hands an event on
 * redacted, `text` redacts a string, `error` an error's message and stack in place. No values: each passes its input on.
 * @param {string[]|undefined} values
 * @param {(e:object) => void} onEvent
 */
export function turnRedactor(values, onEvent) {
  if (!Array.isArray(values) || !values.length) return { onEvent, text: (s) => s, error: (err) => err };
  const { text, deep } = createRedactor(values);
  return {
    onEvent: (e) => onEvent(deep(e)),
    text,
    error: (err) => {
      if (typeof err?.message === 'string') err.message = text(err.message);
      if (typeof err?.stack === 'string') err.stack = text(err.stack);
      return err;
    },
  };
}

/**
 * Run one turn. Same resolved value and rejection contract as the Claude adapter: {text, exitCode}; an Error with
 * `errorClass` on failure, `turnCap: true` when the turn cap ended it.
 *
 * The spec is made per turn, so its functions share the turn's own state:
 * - `cli` (the CliSpec), `name` (as the log lines show the engine), `sessionOf(id)` the engine's session in a stored id,
 *   `sessionKind` ("a Qwen Code session") for the line about another engine's, `classify(text)` the error class;
 * - `refuse({emit})` throws what the engine cannot do at all; `secrets()` the values to redact (default:
 *   `redactValues`; it runs before anything can be redacted, so its own error goes out as it is); `tap(e)` sees each
 *   event before the redaction;
 * - `prepare({session, emit, defer, scratchDir})` returns the spawn: {file, cwd, env, stdin, asAgent, stagedDir,
 *   execEnv, cap, attempt, wrapEvents, spawn}. `attempt(session|null)` returns {args, normalizer, stagedDir?} for one
 *   process; `wrapEvents(onEvent)` puts a relay's metering around the events from here on; `spawn` goes to
 *   superviseSpawn as it is (agentHome, isBenignStderr, cleanup). `defer(fn)` registers a clean-up the moment there is
 *   something to clean: they run last made first when the turn is over, also when `prepare` itself throws.
 *   `scratchDir()` is a private folder under Worca's home, made on the first call and removed the same way;
 * - `namesSession`: the adapter named the session before the spawn, so the stream's own id is not said again;
 * - `onLine({normalizer})` after each stdout line: an Error it returns stops the process and is the turn's error, before
 *   the turn cap;
 * - `errorDetail(final)`, `classifyFinal(final)`: the stream's own failure as text and as a class;
 *   `mergeError(err, final)`: the message of a failed process whose stream reported a failure too, or null to keep it;
 *   `onError(err)` sees the error before the redaction;
 * - `afterAttempt({ok, capped, final, normalizer, take, emit})` after each process, `take(e)` hands on an event the
 *   stream still held; `settle({emit, final})` books what a process used, a failed one's too; `capped(final, cap)` a finished
 *   process that went past the cap by the engine's own count, `capUnit` what it counts;
 * - `gone` {re, keep, noun, gate}: how the CLI refuses a session it no longer knows. A run then starts a fresh one, once,
 *   as long as the process had named no session (gate 'output': printed no line). A chat does not: the turn's caller
 *   starts it again from the chat's history (ask/turn.mjs). `retry(err, {emit})` true: the same session once more. A
 *   spec without either has one process per turn;
 * - `finish({final, text, emit})` a good turn's end (the `result` event); it may still refuse it.
 *
 * An abort wins over the cap and over the stream's error, but not over a process that ended well before it.
 * @param {object} spec
 * @param {{bin:string, signal?:AbortSignal, onEvent?:(e:object)=>void, redactValues?:string[], resumeSessionId?:string,
 *   askLockdown?:*}} o  the spawn's own options, as the adapter got them
 */
export async function runEngineTurn(spec, { bin, signal, onEvent = () => {}, redactValues, resumeSessionId, askLockdown } = {}) {
  if (signal?.aborted) throw abortError();
  const { name, classify, gone = null, errorDetail = (final) => final.error || '', classifyFinal = (final) => classify(final.error),
    mergeError = (err, final) => (String(err.message).includes(final.error) ? null : `${bin}: ${final.error}: ${err.message}`) } = spec;
  const redact = turnRedactor(spec.secrets ? spec.secrets() : redactValues, onEvent);
  let sink = spec.tap ? (e) => { spec.tap(e); redact.onEvent(e); } : redact.onEvent;
  const emit = (e) => safeEmit(sink, e);

  const cleanUps = [];
  const defer = (fn) => { cleanUps.push(fn); };
  let scratch = null;
  const scratchDir = () => {
    if (!scratch) {
      scratch = join(worcaHome(), 'tmp', name, `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
      defer(() => rmSync(scratch, { recursive: true, force: true }));
      mkdirSync(scratch, { recursive: true, mode: 0o700 });
    }
    return scratch;
  };

  try {
    await spec.refuse?.({ emit });
    const session = spec.sessionOf(resumeSessionId);
    if (resumeSessionId && !session) emit({ type: 'stderr', stream: 'err', text: `[worca] ${name}: stored session ${JSON.stringify(String(resumeSessionId).slice(0, 12))}… is not ${spec.sessionKind}; starting a fresh one` });
    const plan = await spec.prepare({ session, emit, defer, scratchDir });
    if (plan.wrapEvents) sink = plan.wrapEvents(sink);
    const cap = plan.cap ?? null;

    let heard = false;   // the last process named its session, or printed a line (gone.gate)
    const attempt = async (id) => {
      heard = false;
      const { args, normalizer, stagedDir = plan.stagedDir ?? null } = await plan.attempt(id);
      const stop = new AbortController();
      let toolCalls = 0; let capped = false; let stopped = null;
      const take = (e) => {
        emit(e);
        if (e.type === 'session') {
          if (gone?.gate !== 'output') heard = true;
          // Pause/Resume: a session event without `init` is the one the harness stamps on the step.
          if (!spec.namesSession) emit({ type: 'session', sessionId: e.sessionId });
        }
        if (cap && !capped && e.type === 'tool' && (e.parentId ?? null) === null && (toolCalls += Array.isArray(e.calls) ? e.calls.length : 1) > cap) { capped = true; stop.abort(); }
      };
      let code = 0; let failed = null;
      try {
        ({ code } = await superviseSpawn({
          cli: spec.cli, file: plan.file, args, displayBin: bin, cwd: plan.cwd, env: plan.env, stdin: plan.stdin ?? null, asAgent: plan.asAgent, stagedDir,
          execEnv: plan.execEnv ?? null, signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal, onEvent: emit,
          cleanup: () => {}, ...plan.spawn,
          stdoutErrorDetail: () => errorDetail(normalizer.finish()),
          classify,
          redactText: redact.text,
          onDone: (c) => ({ code: c }),
          onStdoutLine: (line) => {
            if (gone?.gate === 'output') heard = true;
            for (const e of normalizer.push(line)) take(e);
            const problem = stopped ? null : spec.onLine?.({ normalizer });
            if (problem) { stopped = problem; stop.abort(); }
          },
        }));
      } catch (err) { failed = err; }

      const overCap = (final) => capped || (!failed && !!cap && !!spec.capped?.(final, cap));
      const seen = normalizer.finish();
      await spec.afterAttempt?.({ ok: !failed, capped: overCap(seen) && !signal?.aborted, final: seen, normalizer, take, emit });
      const final = normalizer.finish();
      await spec.settle?.({ emit, final });
      // The process may have ended before the stop reached it: a good exit past the cap is still past it.
      // Why: No throw here for a stop after a good end: the finished step would be lost and run again.
      if (!signal?.aborted) {
        if (stopped) throw stopped;
        if (overCap(final)) throw Object.assign(new Error(`${bin}: stopped after ${cap} ${spec.capUnit ?? 'tool calls'} (the turn cap)`), { turnCap: true });
      }
      if (failed) {
        // The CLI's log lines on stderr can miss the failure its stream reported: that one leads, and its class counts too.
        if (final.error && failed.name !== 'AbortError') {
          failed.message = mergeError(failed, final) ?? failed.message;
          failed.errorClass = strongestClass(failed.errorClass ?? null, classifyFinal(final));
        }
        throw failed;
      }
      if (final.error) throw Object.assign(new Error(`${bin}: ${final.error}`), { errorClass: classifyFinal(final) });
      return { final, code };
    };

    const lost = (err) => gone && !askLockdown && session && !heard && err?.name !== 'AbortError' && gone.re.test(String(err?.message || ''));
    let out;
    try {
      out = await attempt(session);
    } catch (err) {
      if (spec.retry?.(err, { emit })) out = await attempt(session);
      else if (lost(err)) {
        emit(sessionGoneEvent(name, session, gone));
        out = await attempt(null);
      } else throw err;
    }
    const text = redact.text(out.final.text);
    await spec.finish?.({ final: out.final, text, emit });
    return { text, exitCode: out.code };
  } catch (err) {
    spec.onError?.(err);
    throw redact.error(err);
  } finally {
    for (const fn of cleanUps.reverse()) { try { await fn(); } catch { /* best effort: the turn's own outcome stands */ } }
  }
}
