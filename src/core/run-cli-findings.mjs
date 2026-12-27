import { effectiveNetworkWait } from './settings.mjs';
import { probeTargetForModel, hostOf } from './upstream-probe.mjs';
import { testShellFile, shellFinding, shellTestEnv } from './shell-file-check.mjs';
import { cliTarget, addressFinding, checkCli, cliChecksApply } from './cli-check.mjs';
import { classifyError } from './recoverable-error.mjs';
import { noticeLine, findingText, shellNote, shellNoteOf } from '../shared/cli-finding.mjs';
import { engineLabel } from '../shared/engine-switch.mjs';
import { firstLine } from './run-text.mjs';

const networkLabel = (target, engine) => {
  if (target.via !== 'ambient') return hostOf(target.origin);
  if (engine !== 'claude') return 'the endpoint';
  return target.file ? `${target.variable} in ${target.file}` : target.variable;
};

export async function networkCheck(h, model, engine = 'claude') {
  const cfg = effectiveNetworkWait();
  if (!cfg.enabled) return null;
  if (h.claude.mock && !h._netProbe) return null;
  const target = probeTargetForModel(model);
  if (!target) return null;
  const label = networkLabel(target, engine);
  h._net ||= { since: new Date(h._netClock.now()).toISOString(), origin: target.origin, label, reachable: null, waiting: false };
  let reachable;
  try { reachable = await h._probeOnce(target.origin, h._runSignal()); }
  catch { return null; }
  h._net.origin = target.origin;
  h._net.label = label;
  h._net.reachable = reachable;
  return { origin: target.origin, host: label, reachable, maxWaitMs: cfg.maxWaitMs, finding: reachable || engine !== 'claude' ? null : addressFinding(target) };
}

export async function cliFindingFor(h, err, engine) {
  if (classifyError(err) != null || h.execEnv) return null;
  if (!h.opts.cliCheck && (h.claude.mock || !cliChecksApply())) return null;
  const finding = await (h.opts.cliCheck ?? checkCli)(engine, { force: true }).catch(() => null);
  if (!finding) return null;
  err.cliFinding = finding;
  err.errorClass = 'cli';
  return finding;
}

export function noteShellFinding(h, finding) {
  if (!finding || h.state.pauseReason !== 'error' || shellNoteOf(h.state.pauseDetail)) return false;
  if (h._pausedNodeKind === 'script') return false;
  if (h.state.status === 'stopped' || h._rowHandedOff()) return false;
  const next = (detail) => `${detail ?? ''}\n${shellNote(finding)}`;
  h.state.pauseDetail = next(h.state.pauseDetail);
  if (h.state.resumePoint) h.state.resumePoint = { ...h.state.resumePoint, pauseDetail: next(h.state.resumePoint.pauseDetail) };
  h._emit('state', h.getState());
  h._persist();
  return true;
}

export function startShellCheck(h) {
  h._shellAbort ||= new AbortController();
  const run = Promise.resolve()
    .then(() => (h.opts.shellFileTest ?? testShellFile)({ env: shellTestEnv(), signal: h._shellAbort.signal }))
    .then((result) => h._noteShellFinding(shellFinding(result)))
    .catch((e) => h._log('orchestrator', 'debug', `shell file check failed: ${e?.code || 'error'}`));
  (h._shellChecks ||= []).push(run);
  return run;
}

export function backgroundChecks(h) {
  return Promise.allSettled(h._shellChecks || []);
}

export function stopBackgroundChecks(h) {
  h._shellAbort?.abort();
}

export function cliTextOpts(finding) {
  return { label: engineLabel(finding.engine), command: cliTarget(finding.engine).command, surface: 'notice' };
}

export function recoveryQuestion(cls, err, options) {
  const finding = cls === 'cli' || cls === 'network' ? err?.cliFinding || null : null;
  const message = finding ? noticeLine(finding, cliTextOpts(finding)) : firstLine(err.message);
  return { finding, message, options: finding && findingText(finding).restart ? options.filter((o) => o.id !== 'retry') : options };
}
