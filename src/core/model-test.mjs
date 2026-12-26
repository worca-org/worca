import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runClaude } from './claude-runner.mjs';
import { resolveModelEnv, engineOfModel, PREDEFINED_MODELS } from './config.mjs';
import { listGlobalModels } from './settings.mjs';
import { listPluginModels } from './plugin-models.mjs';
import { policyCatalogModels } from './policy/cache.mjs';
import { AUX_EFFORT, OWN_SIGNIN_ENGINES } from './model-env.mjs';
import { classifyError, isFreeDailyLimit, freeDailyHint } from './recoverable-error.mjs';
import { failedBecauseSignedOut } from './claude-auth.mjs';
import { bridgeEvents } from './bridge/telemetry.mjs';
import { hasCodexEndpoint } from './engines/codex-endpoint.mjs';
import { CURSOR_SIGNED_OUT_HINT } from './engines/cursor.mjs';
import { GOOSE_SIGNED_OUT_HINT } from './engines/goose.mjs';
import { OPENCODE_SIGNED_OUT_HINT } from './engines/opencode.mjs';
import { COPILOT_SIGNED_OUT_HINT } from './engines/copilot.mjs';
import { GEMINI_SIGNED_OUT_HINT } from './engines/gemini.mjs';
import { QWEN_SIGNED_OUT_HINT } from './engines/qwen.mjs';


const TEST_TIMEOUT_MS = 60_000;
const REPLY_CAP = 100;

const SYSTEM = 'You are a connectivity check. Reply with exactly OK.';

export function hintFor(errorClass) {
  switch (errorClass) {
    case 'auth': return 'authentication failed; check the token/secret for this model';
    case 'model': return 'this model id is not served by the endpoint; pick a model the endpoint serves, or add yours on the Models page';
    case 'network': return 'endpoint unreachable; check ANTHROPIC_BASE_URL';
    case 'rate_limit': return 'the endpoint is rate-limiting or overloaded; try again shortly';
    case 'quota': return 'quota/billing problem; check the account behind this endpoint';
    case 'usage_limit': return 'usage limit reached on the account behind this endpoint';
    case 'timeout': return `no reply; the test timed out after ${TEST_TIMEOUT_MS / 1000}s`;
    default: return '';
  }
}

export const CLAUDE_SIGNED_OUT_HINT = "Claude Code isn't signed in: run `claude` in a terminal and type /login";
export const CODEX_SIGNED_OUT_HINT = "codex isn't signed in: run `codex login` in a terminal";
const SIGNED_OUT_HINTS = Object.freeze({ codex: CODEX_SIGNED_OUT_HINT, cursor: CURSOR_SIGNED_OUT_HINT, gemini: GEMINI_SIGNED_OUT_HINT, goose: GOOSE_SIGNED_OUT_HINT, opencode: OPENCODE_SIGNED_OUT_HINT, qwen: QWEN_SIGNED_OUT_HINT, copilot: COPILOT_SIGNED_OUT_HINT });
export const CODEX_ENDPOINT_NETWORK_HINT = "endpoint unreachable; check this model's Base URL, or the OpenAI-compatible provider's";

export function bridgeHintFor(reason, provider = 'the provider') {
  switch (reason) {
    case 'not_signed_in': return `sign in to ${provider} under Models › Providers (or \`worca models login ${provider}\`)`;
    case 'no_key': return `set an API key for ${provider} under Models › Providers, or on this model's Connection`;
    default: return '';
  }
}

export function canTestModel(id) {
  const lc = String(id ?? '').toLowerCase();
  if (!lc) return false;
  const has = (list) => list.some((m) => String(m.id).toLowerCase() === lc);
  return has(PREDEFINED_MODELS) || has(listGlobalModels()) || has(listPluginModels()) || has(policyCatalogModels());
}

export async function testModel(id, { signal, bin, run = runClaude, signedOut = failedBecauseSignedOut, engine = engineOfModel(id) || 'claude' } = {}) {
  const onClaude = engine === 'claude';
  const ctrl = new AbortController();
  const onOuterAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), TEST_TIMEOUT_MS);
  timer.unref?.();
  const want = String(id || '').toLowerCase();
  let bridgeFailure = null;
  const onBridgeFailure = (e) => { if (e && !e.tag && String(e.catalogId || '').toLowerCase() === want) bridgeFailure = e; };
  bridgeEvents.on('failure', onBridgeFailure);
  // Why: These CLIs read config from their folder and some keep a shell on: never the server's own folder.
  let scratch = null;
  try {
    if (OWN_SIGNIN_ENGINES.includes(engine) || engine === 'copilot') scratch = mkdtempSync(join(tmpdir(), 'worca-model-test-'));
    const { text } = await run({
      cwd: scratch || process.cwd(),
      systemPrompt: SYSTEM,
      prompt: 'Reply with exactly OK.',
      model: id,
      modelEnv: onClaude ? resolveModelEnv(id) : undefined,
      ...(onClaude ? {} : { engine, ...(engine === 'codex' || engine === 'copilot' ? { sandbox: 'read-only' } : {}) }),
      ...(engine === 'copilot' ? {} : { effort: AUX_EFFORT }),
      permissionMode: 'acceptEdits',
      allowedTools: [],
      // Why: With only allowedTools: [] every tool stays on, so a tested endpoint could edit the server's folder.
      ...(onClaude ? { tools: [], strictMcpConfig: true } : {}),
      signal: ctrl.signal,
      bin,
      onEvent: () => {},
      spawnKind: 'test',
    });
    const reply = String(text || '').split(/\r?\n/).map((l) => l.trim()).find((l) => l) || '';
    if (!reply) {
      return { ok: false, errorClass: null, message: 'the model returned an empty reply' };
    }
    return { ok: true, text: reply.slice(0, REPLY_CAP) };
  } catch (err) {
    const booked = bridgeFailure && bridgeFailure.message && !(signal && signal.aborted);
    if (err && err.name === 'AbortError' && !booked) {
      return { ok: false, errorClass: 'timeout', message: `Timed out after ${TEST_TIMEOUT_MS / 1000}s`, hint: hintFor('timeout') };
    }
    const message = bridgeFailure && bridgeFailure.message
      ? String(bridgeFailure.message)
      : (err && err.message ? err.message : String(err));
    const errorClass = bridgeFailure && bridgeFailure.message
      ? classifyError(message)
      : ((err && err.errorClass) || classifyError(message));
    const cliSignedOut = onClaude && !(err && err.bridgeReason) && !bridgeFailure
      && await signedOut({ message, model: id, ...(bin ? { bin } : {}) });
    const hint = err && err.bridgeReason ? bridgeHintFor(err.bridgeReason, err.bridgeProvider)
      : bridgeFailure && bridgeFailure.message && errorClass === 'network' ? ''
      : cliSignedOut ? CLAUDE_SIGNED_OUT_HINT
      : !onClaude && hasCodexEndpoint(id) ? (errorClass === 'network' ? CODEX_ENDPOINT_NETWORK_HINT : hintFor(errorClass))
      : !onClaude && errorClass === 'auth' ? (SIGNED_OUT_HINTS[engine] || CODEX_SIGNED_OUT_HINT)
      : isFreeDailyLimit(message) ? freeDailyHint(message)
      : hintFor(errorClass);
    return { ok: false, errorClass, message, ...(hint ? { hint } : {}) };
  } finally {
    bridgeEvents.off('failure', onBridgeFailure);
    clearTimeout(timer);
    if (signal) signal.removeEventListener?.('abort', onOuterAbort);
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}
