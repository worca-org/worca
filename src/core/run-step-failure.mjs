import { classifyError } from './recoverable-error.mjs';
import { shellCheckApplies } from './shell-file-check.mjs';
import { findingNote } from '../shared/cli-finding.mjs';

const KNOWN_NULL_CODES = new Set(['VERDICT_MISSING', 'OUTPUT_MISSING', 'BAD_DECOMPOSITION']);

export async function stepFailure(h, err, nc, ctx, attempt) {
  const engine = h._stepEngine(nc, ctx.role);
  const agentStep = nc.kind === 'agent';
  let cls = classifyError(err);
  if (cls == null && agentStep && await h._cliFindingFor(err, engine)) cls = 'cli';
  if (cls == null && agentStep && !err.shellChecked && !err.engineRefused && !KNOWN_NULL_CODES.has(err.code) && !h.execEnv
    && engine === 'claude' && (h.opts.shellFileTest || (!h.claude.mock && shellCheckApplies()))) {
    err.shellChecked = true;
    h.startShellCheck();
  }
  const verdict = await h._recover({ node: { key: nc.key || ctx.nodeId }, cls, err, attempt, engine,
    model: agentStep ? (ctx.claudeOpts?.model ?? null) : null });
  return { cls, verdict };
}

export function stepPauseDetail(err, cls) {
  return err.cliFinding && (cls === 'cli' || cls === 'network') ? findingNote(err.cliFinding) : null;
}
