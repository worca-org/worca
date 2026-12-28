export const SITES = Object.freeze(['node', 'flow', 'budget', 'setup', 'launch', 'shell', 'resume']);

export const REASON = Object.freeze({
  USAGE_LIMIT: 'usage_limit',
  RECOVERABLE: 'recoverable',
  ERROR: 'error',
  COST_PIPELINE: 'cost_pipeline',
  COST_TOTAL: 'cost_total',
  COST_PIPELINE_POLICY: 'cost_pipeline_policy',
  COST_TOTAL_POLICY: 'cost_total_policy',
  NIGHT_GUARDRAIL: 'night_guardrail',
  DRAIN: 'drain',
  TIME_LIMIT: 'time_limit',
  TERMINATED: 'terminated',
  MODEL_CONFIRM: 'model_confirm',
});
export const REASON_CODES = Object.freeze(Object.values(REASON));

export const RECOVERY_MAX_AUTO_ATTEMPTS = (() => {
  const n = Number(process.env.WORCA_RECOVERY_MAX_ATTEMPTS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 3;
})();

const pause = (reason) => Object.freeze({ outcome: 'pause', reason });
const error = () => Object.freeze({ outcome: 'error' });
const retry = (max, then) => Object.freeze({ outcome: 'retry', max, then });
const prompt = (giveUp) => Object.freeze({ outcome: 'prompt', giveUp });

const cell = (auto, interactive) => Object.freeze({ auto, interactive });
const both = (v) => cell(v, v);

export const FAILURE_POLICY = Object.freeze({
  node: Object.freeze({
    usage_limit: both(pause(REASON.USAGE_LIMIT)),
    auth:        cell(pause(REASON.RECOVERABLE), prompt(pause(REASON.ERROR))),
    cli:         cell(pause(REASON.RECOVERABLE), prompt(pause(REASON.ERROR))),
    model:       both(pause(REASON.ERROR)),
    refusal:     both(pause(REASON.ERROR)),
    time_limit:  both(pause(REASON.TIME_LIMIT)),
    model_confirm: both(pause(REASON.MODEL_CONFIRM)),
    quota:       cell(pause(REASON.RECOVERABLE), prompt(pause(REASON.ERROR))),
    rate_limit:  cell(retry(RECOVERY_MAX_AUTO_ATTEMPTS, pause(REASON.RECOVERABLE)), prompt(pause(REASON.ERROR))),
    network:     cell(retry(RECOVERY_MAX_AUTO_ATTEMPTS, pause(REASON.RECOVERABLE)), prompt(pause(REASON.ERROR))),
    session_host: both(retry(RECOVERY_MAX_AUTO_ATTEMPTS, pause(REASON.ERROR))),
    '*':         both(pause(REASON.ERROR)),
  }),
  flow: Object.freeze({ '*': both(pause(REASON.ERROR)) }),
  budget: Object.freeze({
    cost_pipeline: both(pause(REASON.COST_PIPELINE)),
    cost_total:    both(pause(REASON.COST_TOTAL)),
    cost_pipeline_policy: both(pause(REASON.COST_PIPELINE_POLICY)),
    cost_total_policy:    both(pause(REASON.COST_TOTAL_POLICY)),
  }),
  setup: Object.freeze({ usage_limit: both(pause(REASON.USAGE_LIMIT)), '*': both(pause(REASON.ERROR)) }),
  launch: Object.freeze({ '*': both(error()) }),
  shell: Object.freeze({ usage_limit: both(pause(REASON.USAGE_LIMIT)), '*': both(pause(REASON.ERROR)) }),
  resume: Object.freeze({ '*': both(error()) }),
});

export function promptOptions(giveUp, { retry = true } = {}) {
  const giveUpId = giveUp.outcome === 'pause' ? 'pause' : 'abort';
  return Object.freeze([
    ...(retry ? [Object.freeze({ id: 'retry', label: 'Retry' })] : []),
    giveUpId === 'pause'
      ? Object.freeze({ id: 'pause', label: 'Pause the run (nothing is discarded; resume later)' })
      : Object.freeze({ id: 'abort', label: 'Abort the run' }),
  ]);
}

export function giveUpOption(options) {
  const found = Array.isArray(options) ? options.find((o) => o && o.id !== 'retry') : null;
  return found || promptOptions({ outcome: 'pause' })[1];
}

export function answerFromDecision(decision) {
  return decision === 'retry' ? 'retry' : 'giveup';
}

export function resolveFailure({ site, cls = null, auto = false, attempt = 1, answer } = {}) {
  const rows = FAILURE_POLICY[site];
  if (!rows) throw new Error(`failure-policy: unknown site '${site}'`);
  const row = (cls != null && rows[cls]) || rows['*'];
  if (!row) throw new Error(`failure-policy: no row for ${site}/${cls}`);
  let v = auto ? row.auto : row.interactive;
  if (v.outcome === 'retry') {
    v = attempt > v.max ? v.then : { outcome: 'retry' };
  }
  if (v.outcome === 'prompt') {
    if (answer === undefined) return { outcome: 'prompt', options: promptOptions(v.giveUp) };
    v = answer === 'retry' ? { outcome: 'retry' } : v.giveUp;
  }
  return v.outcome === 'pause' ? { outcome: 'pause', reason: v.reason } : { outcome: v.outcome };
}

const TERMINAL = Symbol.for('worca.failure.terminal');
export function markTerminal(err) {
  if (err && typeof err === 'object') { try { err[TERMINAL] = true; } catch {} }
  return err;
}
export function isTerminal(err) {
  return !!(err && typeof err === 'object' && err[TERMINAL] === true);
}

const CONSEQUENCES = Object.freeze({
  manual:                { reportsToSource: false, stagesResults: false, severity: 'info',    notifyPref: 'paused', exitInteractive: 0, label: null },
  [REASON.USAGE_LIMIT]:  { reportsToSource: true,  stagesResults: false, severity: 'warning', notifyPref: 'paused', exitInteractive: 0, label: 'session/usage limit reached' },
  [REASON.RECOVERABLE]:  { reportsToSource: true,  stagesResults: false, severity: 'warning', notifyPref: 'paused', exitInteractive: 0, label: 'recoverable error; resume to retry' },
  [REASON.COST_PIPELINE]:{ reportsToSource: true,  stagesResults: false, severity: 'warning', notifyPref: 'paused', exitInteractive: 0, label: 'pipeline cost limit reached' },
  [REASON.COST_TOTAL]:   { reportsToSource: true,  stagesResults: false, severity: 'warning', notifyPref: 'paused', exitInteractive: 0, label: 'total cost limit reached' },
  [REASON.COST_PIPELINE_POLICY]: { reportsToSource: true, stagesResults: false, severity: 'warning', notifyPref: 'paused', exitInteractive: 0, label: 'team cost cap reached' },
  [REASON.COST_TOTAL_POLICY]:    { reportsToSource: true, stagesResults: false, severity: 'warning', notifyPref: 'paused', exitInteractive: 0, label: 'team total cap reached' },
  [REASON.ERROR]:        { reportsToSource: true,  stagesResults: true,  severity: 'error',   notifyPref: 'error',  exitInteractive: 1, label: 'a step failed' },
  [REASON.NIGHT_GUARDRAIL]: { reportsToSource: true, stagesResults: false, severity: 'warning', notifyPref: 'paused', exitInteractive: 0, label: 'Away mode limit reached' },
  [REASON.DRAIN]:        { reportsToSource: false, stagesResults: false, severity: 'info',    notifyPref: 'paused', exitInteractive: 0, label: 'worca was restarting' },
  [REASON.TIME_LIMIT]:   { reportsToSource: true,  stagesResults: false, severity: 'warning', notifyPref: 'paused', exitInteractive: 0, label: 'node time limit reached' },
  [REASON.TERMINATED]:   { reportsToSource: true,  stagesResults: false, severity: 'warning', notifyPref: 'paused', exitInteractive: 0, label: 'worca was stopped' },
  [REASON.MODEL_CONFIRM]: { reportsToSource: true, stagesResults: false, severity: 'warning', notifyPref: 'paused', exitInteractive: 0, label: 'Waiting for you to confirm the model' },
});

export function pauseConsequences(reason) {
  if (reason == null || reason === '') return CONSEQUENCES.manual;
  return CONSEQUENCES[reason] || CONSEQUENCES[REASON.USAGE_LIMIT];
}

export function pauseExitCode(reason, auto) {
  return auto ? 3 : pauseConsequences(reason).exitInteractive;
}

export function describePauseReason(reason) {
  return pauseConsequences(reason).label;
}
