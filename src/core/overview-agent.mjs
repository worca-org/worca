import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { runClaude } from './claude-runner.mjs';
import { normalizingOnEvent } from './engines/claude-events.mjs';
import { resolveModelEnv, modelForEngine } from './config.mjs';
import { modelForJob, JobModelRefusal } from './model-roles.mjs';
import { helperCost } from './title.mjs';
import { forgetBridgeTag } from './bridge/telemetry.mjs';
import { safeParseJson } from './protocol.mjs';
import { helperEngineFor, AUX_EFFORT } from './model-env.mjs';
import { lookupPipelineRow, runDirForRow, projectDirOfRow } from './runs/run-rows.mjs';
import { upsertSubAgent } from './runs/run-parts.mjs';
import { readPipelineExtras } from './runs/run-record.mjs';
import { runEngineOfRow } from './runs/run-state.mjs';
import { RESULTS_FILE, DIFF_PATCH_FILE, OVERVIEW_FILE } from './results.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { readRegularText } from './regular-file.mjs';

const PATCH_CAP = 60_000;

export const OVERVIEW_SYSTEM_PROMPT =
  'You summarize a finished code-change pipeline for a busy engineer. ' +
  'Be precise and terse. Only report diff findings that are NOT already in the ' +
  'provided review issues. Output ONLY the requested JSON object, nothing else.';

export function buildOverviewPrompt({ patch, results, reviews }) {
  const known = (reviews || []).flatMap((r) => (r.issues || []).map(
    (i) => `- [${i.severity}] ${i.title} (${i.location})`)).join('\n') || '(none)';
  let body = patch || '';
  let truncated = false;
  if (body.length > PATCH_CAP) {
    body = body.split('\n').filter((l) =>
      l.startsWith('diff --git') || l.startsWith('@@') ||
      l.startsWith('+++') || l.startsWith('---')).join('\n');
    truncated = true;
  }
  return [
    'Summarize this pipeline run.',
    '',
    `## File summary\n${JSON.stringify(results?.summary || {}, null, 2)}`,
    '',
    `## Already-flagged review issues (do NOT repeat these)\n${known}`,
    '',
    `## Diff ${truncated ? '(TRUNCATED to hunk headers — set diffCheckTruncated:true)' : ''}\n\`\`\`diff\n${body}\n\`\`\``,
    '',
    '## Output contract',
    'Return ONLY this JSON object:',
    '{',
    '  "narrative": "2-4 sentences: what this run did and why it matters",',
    '  "diffFindings": [ { "severity": "warn|note", "file": "path", "line": 0, "title": "...", "detail": "...", "newVsReview": true } ],',
    `  "diffCheckTruncated": ${truncated}`,
    '}',
  ].join('\n');
}

const FINDING_SEV = new Set(['warn', 'note']);

export function normalizeOverview(parsed) {
  if (!parsed || typeof parsed !== 'object') return { narrative: '', diffFindings: [], diffCheckTruncated: false };
  const list = Array.isArray(parsed.diffFindings) ? parsed.diffFindings : [];
  const diffFindings = [];
  for (const f of list) {
    if (!f || typeof f !== 'object' || !f.title) continue;
    diffFindings.push({
      severity: FINDING_SEV.has(f.severity) ? f.severity : 'note',
      file: typeof f.file === 'string' ? f.file : '',
      line: Number.isFinite(Number(f.line)) ? Number(f.line) : null,
      title: String(f.title).trim(),
      detail: typeof f.detail === 'string' ? f.detail.trim() : '',
      newVsReview: f.newVsReview === true,
    });
  }
  return {
    narrative: typeof parsed.narrative === 'string' ? parsed.narrative.trim() : '',
    diffFindings,
    diffCheckTruncated: parsed.diffCheckTruncated === true,
  };
}

export async function generateOverview(key, id, { model, signal, force = false, runClaudeImpl = runClaude, pickModel = modelForJob } = {}) {
  const row = lookupPipelineRow(key, id);
  if (!row) throw new Error('pipeline not found');
  const dir = await runDirForRow(row);
  const engine = helperEngineFor(runEngineOfRow(row));
  const onClaude = engine === 'claude';
  if (!force) {
    try { return JSON.parse(await readRegularText(join(dir, OVERVIEW_FILE))); } catch {}
  }
  const explicit = modelForEngine(model, engine) || '';
  const scope = String(key).startsWith('workspaces/') ? { workspace: true } : { projectKey: key, projectDir: projectDirOfRow(row) };
  const pick = await pickModel('overview', { engine, scope, ...(explicit ? { explicit: { model: explicit } } : {}) });
  if (pick.refusal) throw new JobModelRefusal(pick.refusal);
  const runModel = pick.model || undefined;

  const patch = await readRegularText(join(dir, DIFF_PATCH_FILE)).catch(() => '');
  const results = await readRegularText(join(dir, RESULTS_FILE)).then(JSON.parse).catch(() => null);
  const reviews = readPipelineExtras(row.id).reviews || [];

  const prompt = buildOverviewPrompt({ patch, results, reviews });
  let costUsd = null;
  let usage = null;
  const startedAt = new Date().toISOString();
  const bridgeTag = `overview:${row.id}:${randomUUID().slice(0, 8)}`;
  const { text } = await runClaudeImpl({
    cwd: dir,
    systemPrompt: OVERVIEW_SYSTEM_PROMPT,
    prompt,
    allowedTools: [],
    // Why: Without an empty tool list the CLI grants its default tools, and text in the diff could use them.
    ...(onClaude ? { tools: [], strictMcpConfig: true } : {}),
    model: runModel,
    effort: pick.effort ?? AUX_EFFORT,
    modelEnv: onClaude ? resolveModelEnv(runModel, { tag: bridgeTag }) : undefined,
    ...(onClaude ? {} : { engine, sandbox: 'read-only' }),
    spawnKind: 'aux',
    signal,
    onEvent: normalizingOnEvent((e) => {
      if (e.type !== 'result' || e.costUsd == null) return;
      costUsd = e.costUsd;
      usage = e.usage ?? null;
    }),
  }).catch((err) => { forgetBridgeTag(bridgeTag); throw err; });

  const overview = normalizeOverview(safeParseJson(text));
  await writeFileAtomic(join(dir, OVERVIEW_FILE), JSON.stringify(overview, null, 2));

  costUsd = helperCost({ model: runModel, costUsd, usage, bridgeTag });
  upsertSubAgent(row.id, {
    id: `overview-${id}`,
    label: 'overview',
    status: 'finished',
    startedAt,
    finishedAt: new Date().toISOString(),
    costUsd,
    subagentType: 'overview',
  });

  return overview;
}
