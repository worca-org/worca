import { existsSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { relative, basename } from 'node:path';

import { fencedBlocks, normalizeReview } from '../protocol.mjs';
import { readRegularText } from '../regular-file.mjs';
import { isKnownSeverity, stoppedOf } from '../../shared/graph/verdict.mjs';
import { firedOutputs } from '../../shared/graph/ports.mjs';

const BAD_VERDICT_TAIL = 'expected { "issues": [ \u2026 ] }';

function parseVerdictText(text) {
  const raw = String(text ?? '').trim();
  try { return JSON.parse(raw); } catch {}
  const fences = fencedBlocks(raw, 2);
  if (fences.length !== 1) return undefined;
  try { return JSON.parse(fences[0]); } catch { return undefined; }
}

export async function readVerdict(verdictPath) {
  if (!verdictPath) return { issues: [], summary: '' };
  if (!existsSync(verdictPath)) return { issues: [], summary: '', missing: true };
  let text;
  try {
    text = await readRegularText(verdictPath);
  } catch (err) {
    throw Object.assign(new Error(`verdict file unreadable: ${verdictPath}: ${err?.message || err}`),
      { code: 'BAD_VERDICT' });
  }
  const data = parseVerdictText(text);
  if (!data || typeof data !== 'object' || !Array.isArray(data.issues)) {
    throw Object.assign(new Error(`verdict file is not a review JSON: ${verdictPath}: ${BAD_VERDICT_TAIL}`),
      { code: 'BAD_VERDICT' });
  }
  const unknown = [...new Set(data.issues
    .filter((i) => i && typeof i === 'object' && !isKnownSeverity(i.severity))
    .map((i) => (typeof i.severity === 'string' ? i.severity : JSON.stringify(i.severity ?? null))))];
  const review = normalizeReview(data);
  const stoppedIgnored = data.stopped !== undefined && stoppedOf(data.stopped) === undefined;
  return unknown.length || stoppedIgnored
    ? { ...review, ...(unknown.length ? { unknownSeverities: unknown } : {}), ...(stoppedIgnored ? { stoppedIgnored: true } : {}) }
    : review;
}

export function unknownSeverityWarning(ctx, review) {
  const vals = review?.unknownSeverities || [];
  return vals.length
    ? `${ctx?.nodeId || ctx?.node?.id || '?'}: verdict severity ${vals.map((v) => JSON.stringify(v)).join(', ')} is not one of critical/major/minor/suggestion; read as major`
    : null;
}

export function missingVerdictWarning(ctx, verdictPath) {
  const rel = ctx?.pipelineDir ? relative(ctx.pipelineDir, verdictPath) : basename(verdictPath);
  return `verdict file missing: ${ctx?.nodeId || ctx?.node?.id || '?'} ${rel}; treated as clean`;
}

export const verdictOptional = (ctx) => ctx?.node?.config?.verdictOptional === true;

export function missingVerdictError(ctx, verdictPath) {
  const rel = ctx?.pipelineDir ? relative(ctx.pipelineDir, verdictPath) : basename(verdictPath);
  return Object.assign(new Error(`verdict file missing: ${ctx?.nodeId || ctx?.node?.id || '?'} never wrote ${rel} ` +
    '(turn cap, API error or a wrong path); not read as approval'), { code: 'VERDICT_MISSING', errorClass: null });
}

export function checkVerdict(ctx, verdictPath, review, warnings) {
  if (!review) return;
  if (review.missing) {
    if (!verdictOptional(ctx)) throw missingVerdictError(ctx, verdictPath);
    warnings.push(missingVerdictWarning(ctx, verdictPath));
  }
  const unknown = unknownSeverityWarning(ctx, review);
  if (unknown) warnings.push(unknown);
  if (review.stoppedIgnored) {
    warnings.push(`${ctx?.nodeId || ctx?.node?.id || '?'}: verdict "stopped" needs a reason (one or two sentences); ignored`);
  }
}

export async function clearAllocated({ outputs = {}, verdict = null, bindings = {} } = {}) {
  const inputs = new Set(Object.values(bindings || {}).map((b) => b?.path).filter(Boolean));
  const paths = new Set(Object.values(outputs || {}).map((o) => o?.path).filter(Boolean));
  if (verdict?.path) paths.add(verdict.path);
  // Why: An output path can also be a bound input; deleting it would destroy what the node must read.
  for (const p of paths) if (!inputs.has(p)) await rm(p, { force: true }).catch(() => {});
}

export async function assertOutputsWritten(ctx, ports, outputs, review) {
  const missing = [];
  for (const port of firedOutputs(ports?.outputs || [], review)) {
    const path = outputs?.[port?.id]?.path;
    if (!path) continue;
    const st = await stat(path).catch(() => null);
    if (!st || !st.isFile() || st.size === 0) {
      missing.push(`${port.id} (${ctx?.pipelineDir ? relative(ctx.pipelineDir, path) : basename(path)})`);
    }
  }
  if (missing.length) {
    throw Object.assign(new Error(`${ctx?.nodeId || ctx?.node?.id || '?'} did not write output ${missing.join(', ')}; ` +
      'nothing to publish downstream'), { code: 'OUTPUT_MISSING', errorClass: null });
  }
}

export function publishable(ports, outputs) {
  const out = {};
  for (const port of ports?.outputs || []) {
    if (!port) continue;
    out[port.id] = outputs[port.id]?.path ? { path: outputs[port.id].path } : {};
  }
  return out;
}
