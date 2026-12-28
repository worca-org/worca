import { runClaude, mockEnabled } from '../claude-runner.mjs';
import { normalizingOnEvent } from '../engines/claude-events.mjs';
import { isNormalized } from '../engines/events.mjs';
import { resolveModelEnv } from '../config.mjs';
import { bridgeCostFor, forgetBridgeTag } from '../bridge/telemetry.mjs';
import { helperCost } from '../title.mjs';
import { safeParseJson } from '../protocol.mjs';
import { memoryRoot, GLOBAL_SCOPE, projectScope, listMemory, readMemory } from '../memory-store.mjs';
import { NIGHT_CRITERIA } from './config.mjs';
import { RUN_READ_DENY_RULES } from '../ask/deny-rules.mjs';
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { writeFilesMcpConfig } from '../engines/codex-files-mcp.mjs';
import { redactAskText } from '../ask/redact.mjs';
import { readScopeHolds, readScopeOver } from '../file-read-guard.mjs';
import { abortError } from '../async-util.mjs';

export const NIGHT_DECIDER_SYSTEM_PROMPT = `You are worca's nightDecider. The developer is away and a run is waiting on a question they would normally answer.
Decide as THEY would. Their stated preferences (the "Worca memory" rules below) outrank everything else.
You may read the repository (Read, Grep, Glob) to check conventions and scope; never modify anything.
Score EVERY option of EVERY question on each criterion from 0 (worst) to 10 (best):
- matchesMemory: agrees with the developer's stated preferences and prior decisions
- reversible: easy to undo later (fewest irreversible effects: no data loss, no public API/schema commitments)
- smallestScope: the smallest change that satisfies the task
- codebaseConventions: fits how this codebase already does things
- cost: cheaper to build and run
Reply with ONLY this JSON (no prose, no fences):
{"decisions":[{"id":"<question id>","choice":"<one option, verbatim>","confidence":<0-100>,"rationale":"<2-3 sentences>","reversible":<true|false>,"scores":{"<option>":{"matchesMemory":n,"reversible":n,"smallestScope":n,"codebaseConventions":n,"cost":n}}}]}`;

export function nightDeciderSystemPrompt(engine = 'claude', cwd = '') {
  if (!engine || engine === 'claude') return NIGHT_DECIDER_SYSTEM_PROMPT;
  return NIGHT_DECIDER_SYSTEM_PROMPT.replace('You may read the repository (Read, Grep, Glob) to check conventions and scope; never modify anything.',
    `You may read the repository at ${cwd} and the plan files with the read_file, grep and glob tools (absolute paths) to check conventions and scope; never modify anything.`);
}

const MEMORY_MAX_BYTES = 24_000;
const TASK_MAX_BYTES = 16_000;
const TIMEOUT_MS = 5 * 60_000;
const MAX_TURNS = 12;
const TOOLS = ['Read', 'Grep', 'Glob'];
export const NIGHT_DENY_RULES = RUN_READ_DENY_RULES;

export function capText(text, max, note) {
  const s = String(text ?? '');
  if (Buffer.byteLength(s) <= max) return s;
  return `${Buffer.from(s, 'utf8').subarray(0, max).toString('utf8').replace(/\uFFFD+$/, '')}\n…(truncated: ${note})`;
}

export async function readMemoryText(projectKeyValue) {
  const parts = [];
  try {
    const root = memoryRoot();
    for (const [label, scope] of [['Project', projectKeyValue ? projectScope(projectKeyValue) : null], ['Global', GLOBAL_SCOPE]]) {
      if (!scope) continue;
      for (const e of await listMemory(root, scope, { forAgents: true })) {
        const m = await readMemory(root, scope, e.name).catch(() => null);
        if (m && m.body) parts.push(`### ${label}: ${e.name}\n${m.body.trim()}`);
      }
    }
  } catch {}
  const text = parts.join('\n\n');
  return capText(text, MEMORY_MAX_BYTES, 'later rules did not fit');
}

export function buildAnalysisPrompt({ questions, task, planPaths = [], memory, criteria, context = '' }) {
  const crit = Object.entries(criteria).map(([k, w]) => `- ${k} (weight ${w})`).join('\n');
  const qs = questions.map((q) => `- id: ${q.id}\n  question: ${q.question}\n  options:\n${q.options.map((o, k) => `    - ${JSON.stringify(o)}${Array.isArray(q.confidence) ? ` (agent confidence ${q.confidence[k]}%)` : ''}`).join('\n')}`).join('\n');
  return [
    '## Task', task ? capText(task, TASK_MAX_BYTES, 'the full task is in task.md when it is listed below') : '(none)',
    planPaths.length ? `## Plan files (read them)\n${planPaths.map((p) => `- ${p}`).join('\n')}` : '',
    context ? `## Context\n${context}` : '',
    '## Worca memory (the developer\'s stated preferences)', memory || '(none recorded)',
    '## Criteria and weights', crit,
    '## Questions', qs,
  ].filter(Boolean).join('\n\n');
}

export function normalizeAnalysis(parsed) {
  const out = {};
  for (const d of Array.isArray(parsed?.decisions) ? parsed.decisions : []) {
    if (!d || typeof d.id !== 'string') continue;
    const scores = {};
    for (const [opt, s] of Object.entries(d.scores && typeof d.scores === 'object' ? d.scores : {})) {
      const row = {};
      for (const k of NIGHT_CRITERIA) if (Number.isFinite(s?.[k])) row[k] = Math.min(10, Math.max(0, s[k]));
      scores[opt] = row;
    }
    out[d.id] = {
      choice: typeof d.choice === 'string' ? d.choice : '',
      confidence: Number.isFinite(d.confidence) ? Math.min(100, Math.max(0, Math.round(d.confidence))) : 0,
      rationale: typeof d.rationale === 'string' ? redactAskText(d.rationale).slice(0, 2000) : '',
      reversible: d.reversible === true,
      scores,
    };
  }
  return out;
}

const zeroTurnUsage = () => ({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });

export async function runNightAnalysis({ questions, cwd, task, planPaths, memory, criteria, context, model = null, effort = 'medium',
  engine = 'claude', run = runClaude, bin, mock = false, envScrub, envAllowlist, signal, bridgeTag = null, settingSources, noSettingSources, readDirs = null } = {}) {
  if (mockEnabled({ mock })) {
    const byId = {};
    for (const q of questions) byId[q.id] = { choice: q.recommended || q.options[0], confidence: 70, rationale: '[mock] night analysis', reversible: true, scores: {} };
    return { byId, costUsd: 0, priced: true, usage: {}, turnUsage: zeroTurnUsage(), turnModel: null, peakContextTokens: 0 };
  }
  if (signal?.aborted) {
    throw Object.assign(abortError(), { notStarted: true, costUsd: 0, priced: false, usage: {}, turnUsage: zeroTurnUsage(), turnModel: null, peakContextTokens: 0 });
  }
  const onClaude = !engine || engine === 'claude';
  const roots = onClaude ? [] : [...new Set([cwd, ...(planPaths || []).map((p) => dirname(p))].filter(Boolean))];
  const mcpConfigPath = onClaude ? null : writeFilesMcpConfig({ dir: join(worcaHome(), 'tmp', 'night'), roots, name: 'night' });
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal?.aborted) ctrl.abort(); else signal?.addEventListener?.('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let costUsd = 0; let priced = false; let peakContextTokens = 0; const usage = { input_tokens: 0, output_tokens: 0 };
  const perMsg = new Map();
  let turnModel = null;
  let sawFrame = false;
  const turnUsage = () => {
    const t = zeroTurnUsage();
    for (const u of perMsg.values()) for (const k of Object.keys(t)) t[k] += Number(u?.[k]) || 0;
    return t;
  };
  const takeUpstream = () => {
    const up = bridgeTag ? bridgeCostFor(bridgeTag) : null;
    if (!up) return null;
    forgetBridgeTag(bridgeTag);
    return up.costUsd;
  };
  const onFrame = normalizingOnEvent((e) => {
    const mu = e.type === 'usage' && e.phase === 'message' && (e.parentId ?? null) === null ? e.usage : null;
    if (mu) {
      const ctx = (Number(mu.input_tokens) || 0) + (Number(mu.cache_read_input_tokens) || 0) + (Number(mu.cache_creation_input_tokens) || 0);
      if (ctx > peakContextTokens) peakContextTokens = ctx;
      perMsg.set(e.messageId ?? `n${perMsg.size}`, mu);
      if (typeof e.model === 'string' && e.model) turnModel = e.model;
    }
    if (e.type !== 'result') return;
    const u = e.usage;
    if (!onClaude && u) peakContextTokens = Math.max(peakContextTokens, (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0));
    if (u) { usage.input_tokens += Number(u.input_tokens) || 0; usage.output_tokens += Number(u.output_tokens) || 0; }
    if (e.costUsd == null) return;
    const c = helperCost({ model, costUsd: e.costUsd, usage: u, bridgeTag });
    if (c != null) { costUsd += c; priced = true; }
  });
  const systemPrompt = nightDeciderSystemPrompt(engine, cwd);
  const prompt = buildAnalysisPrompt({ questions, task, planPaths, memory, criteria: criteria || {}, context });
  try {
    const res = await run({
      cwd, systemPrompt, prompt,
      model, modelEnv: onClaude ? resolveModelEnv(model, { tag: bridgeTag || undefined }) : undefined, effort,
      ...(onClaude ? {} : { engine, sandbox: 'read-only', mcpConfigPath }),
      permissionMode: 'dontAsk', strictMcpConfig: true, ...(noSettingSources ? { noSettingSources: true } : { settingSources: settingSources ?? ['project'] }), disableSlashCommands: true,
      permissionRules: { deny: [...NIGHT_DENY_RULES] },
      ...(readDirs ? { allowedTools: TOOLS.filter(readScopeHolds), tools: TOOLS.filter(readScopeHolds), readGuard: readScopeOver(readDirs) }
        : { allowedTools: [...TOOLS], tools: [...TOOLS] }),
      maxTurns: MAX_TURNS,
      signal: ctrl.signal, bin, envScrub, envAllowlist, spawnKind: 'aux',
      onEvent: (e) => {
        if ((e?.raw && typeof e.raw === 'object') || (isNormalized(e) && e.type !== 'stderr' && e.type !== 'log')) sawFrame = true;
        onFrame(e);
      },
    });
    return { byId: normalizeAnalysis(safeParseJson(String(res?.text || ''))), costUsd, priced, usage, turnUsage: turnUsage(), turnModel, peakContextTokens,
      systemPrompt, prompt, rawReply: String(res?.text || '') };
  } catch (err) {
    const up = takeUpstream();
    if (up != null) { costUsd += up; priced = true; }
    if (err && typeof err === 'object') Object.assign(err, { costUsd, priced, usage, turnUsage: turnUsage(), turnModel, peakContextTokens, systemPrompt, prompt, ...(sawFrame || priced ? {} : { notStarted: true }) });
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
    if (mcpConfigPath) rmSync(mcpConfigPath, { force: true });
    if (bridgeTag) forgetBridgeTag(bridgeTag);
  }
}
