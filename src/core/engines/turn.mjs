import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readRegularTextSync } from '../regular-file.mjs';
import { worcaHome } from '../projects.mjs';
import { createRedactor } from '../redact.mjs';
import { strongestClass } from '../recoverable-error.mjs';
import { abortError } from '../async-util.mjs';
import { superviseSpawn, safeEmit } from './spawn.mjs';
import { sessionGoneEvent } from './session-errors.mjs';

export function storedSessionOf(prefix, sessionId) {
  return typeof sessionId === 'string' && sessionId.startsWith(prefix) && sessionId.length > prefix.length
    ? sessionId.slice(prefix.length) : null;
}

export function readMcpConfig(mcpConfigPath, bin) {
  try { return JSON.parse(readRegularTextSync(mcpConfigPath)); } catch (err) { throw new Error(`${bin}: cannot read the MCP config ${mcpConfigPath}: ${err.message}`); }
}

export function readMcpServers(mcpConfigPath, bin) {
  if (!mcpConfigPath) return null;
  const doc = readMcpConfig(mcpConfigPath, bin);
  const servers = doc && typeof doc.mcpServers === 'object' && doc.mcpServers ? doc.mcpServers : {};
  return Object.keys(servers).length ? servers : null;
}

export const foldSystemPrompt = (sys, prompt) => (sys ? `=== SYSTEM ===\n${sys}\n=== END SYSTEM ===\n\n${String(prompt ?? '')}` : String(prompt ?? ''));

export function commandRuleBody(rule) {
  const m = /^Bash\((.*)\)$/.exec(String(rule).trim());
  if (!m) return null;
  const body = m[1].trim().replace(/(?::\*| \*)$/, '').trim();
  if (!body || body === '*') return '';
  // Why: An inner wildcard never matches in a prefix rule: passed on, the deny would block nothing yet look held.
  return /[*?]/.test(body) ? null : body;
}

export const turnCapOf = (maxTurns) => (Number.isInteger(maxTurns) && maxTurns > 0 ? maxTurns : null);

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

    let heard = false;
    const attempt = async (id) => {
      heard = false;
      const { args, normalizer, stagedDir = plan.stagedDir ?? null } = await plan.attempt(id);
      const stop = new AbortController();
      let toolCalls = 0; let capped = false; let stopped = null;
      const take = (e) => {
        emit(e);
        if (e.type === 'session') {
          if (gone?.gate !== 'output') heard = true;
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
      // Why: No throw here for a stop after a good end: the finished step would be lost and run again.
      if (!signal?.aborted) {
        if (stopped) throw stopped;
        if (overCap(final)) throw Object.assign(new Error(`${bin}: stopped after ${cap} ${spec.capUnit ?? 'tool calls'} (the turn cap)`), { turnCap: true });
      }
      if (failed) {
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
    for (const fn of cleanUps.reverse()) { try { await fn(); } catch {} }
  }
}
