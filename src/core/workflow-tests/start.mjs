import { PROJECT_KEY_RE, testCopyKeyOf } from '../store.mjs';
import { sweepStaleStagingDirs } from './try-spawn.mjs';
import { CONNECTOR_MODES, recoverInterruptedTestRuns, readTestRun, spentOfRun } from './store.mjs';
import { createCriteriaJudge } from './criteria-runner.mjs';
import { sweepCopiesBeforeAnyStart } from './project-copy.mjs';
import { recoverRounds } from './criteria-store.mjs';
import { sweepBeforeRuns } from './before-run.mjs';
import { SETUP_TIMEOUT_MS } from './shell-step.mjs';
import { HINDSIGHT_NAME } from '../../shared/hindsight.mjs';
import { capabilitiesOf } from '../../shared/workflow-capabilities.mjs';

export { TRY_NEVER_SHIPS_TEXT, TRY_NEEDS_GIT_TEXT, TEST_TRY_PAUSE_TEXT, TEST_TRY_RESUME_TEXT } from '../../shared/workflow-tests/project-text.mjs';

export const SCAN_HAS_NO_TESTS_TEXT = `${HINDSIGHT_NAME} cannot have tests: it scans finished runs of a project`;

export function workflowTestOf(req) {
  return req._workflowTest && typeof req._workflowTest === 'object' ? req._workflowTest : null;
}

const tryProjectOf = (workflowTest) => (workflowTest && workflowTest.project && typeof workflowTest.project === 'object' ? workflowTest.project : null);

export function tryStartRefusal(workflowTest, body) {
  if (!workflowTest) return null;
  if (capabilitiesOf(body.workflowId).scansRuns) return SCAN_HAS_NO_TESTS_TEXT;
  const tryProject = tryProjectOf(workflowTest);
  if (!(body.noProject === true
    || (tryProject && typeof tryProject.key === 'string' && PROJECT_KEY_RE.test(tryProject.key)
      && typeof body.projectDir === 'string' && testCopyKeyOf(body.projectDir) === tryProject.key))) {
    return "a test try runs without a project, or in Worca's copy of one";
  }
  if (body.sameAsSource === true || body.scheduledFor != null || body.repeat != null || body.after != null || body.workspaceId) {
    return 'a test try starts now, on a branch of its own';
  }
  if (tryProject && tryProject.setupCmd != null && (typeof tryProject.setupCmd !== 'string' || /[\r\n]/.test(tryProject.setupCmd))) {
    return 'a test try names its setup command on one line';
  }
  if (!(workflowTest.use === 'draft' || (Number.isInteger(workflowTest.use) && workflowTest.use > 0))) {
    return 'a test try names the draft or a version number';
  }
  if (workflowTest.connectors !== undefined && !CONNECTOR_MODES.includes(workflowTest.connectors)) {
    return 'a test try names its connectors: pretend or real';
  }
  return null;
}

export function tryRunOptions(workflowTest, { project = false } = {}) {
  if (!workflowTest) return {};
  const tryProject = tryProjectOf(workflowTest);
  return {
    workflowUse: workflowTest.use, workflowTest: true, noMemory: true, titleLocked: true,
    testConnectors: workflowTest.connectors === 'real' ? 'real' : 'pretend',
    ...(project ? { keepCheckout: true,
      ...(tryProject && tryProject.setupCmd ? { trySetup: { cmd: tryProject.setupCmd, timeoutMs: SETUP_TIMEOUT_MS } } : {}) } : {}),
  };
}

export function holdTryOrch(workflowTest, orch, runKey) {
  if (workflowTest && typeof workflowTest.onOrch === 'function') workflowTest.onOrch(orch, { runKey });
}

export function recoverTestsAtBoot({ tmpDir } = {}) {
  const out = { runs: 0, rounds: 0, stagingDirs: 0 };
  let runIds = [];
  try {
    ({ runs: out.runs, runIds } = recoverInterruptedTestRuns());
    if (out.runs) console.log(`[worca-ui] workflow tests: ${out.runs} interrupted test(s) stopped`);
  } catch (err) {
    console.error(`[worca-ui] workflow tests sweep failed: ${err && err.message ? err.message : err}`);
  }
  const judge = runIds.length ? createCriteriaJudge() : null;
  for (const id of runIds) {
    try {
      const run = readTestRun(id);
      if (run) judge.leaveUnchecked(run, { error: run.capUsd !== null && spentOfRun(run.id) >= run.capUsd ? 'cap' : 'failed' });
    } catch (err) {
      console.error(`[worca-ui] workflow tests: could not record the unchecked criteria of test ${id}: ${err && err.message ? err.message : err}`);
    }
  }
  try {
    out.rounds = recoverRounds();
    if (out.rounds) console.log(`[worca-ui] workflow tests: ${out.rounds} unfinished check-the-checker round(s) stopped`);
  } catch (err) {
    console.error(`[worca-ui] check-the-checker round recovery failed: ${err && err.message ? err.message : err}`);
  }
  try {
    out.stagingDirs = sweepStaleStagingDirs({ dir: tmpDir }).length;
    if (out.stagingDirs) console.log(`[worca-ui] removed ${out.stagingDirs} leftover Claude staging folder(s)`);
  } catch (err) {
    console.error(`[worca-ui] Claude staging folder sweep failed: ${err && err.message ? err.message : err}`);
  }
  return out;
}

export async function sweepTestCopiesAtBoot(log) {
  let out = null;
  try {
    out = await sweepCopiesBeforeAnyStart({ log });
  } catch (err) {
    console.error(`[worca-ui] workflow tests copy sweep failed: ${err && err.message ? err.message : err}`);
  }
  let beforeRuns = null;
  try {
    beforeRuns = await sweepBeforeRuns({ log });
  } catch (err) {
    console.error(`[worca-ui] workflow tests before-run sweep failed: ${err && err.message ? err.message : err}`);
  }
  return out ? { ...out, beforeRuns } : null;
}
