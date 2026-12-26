import { readPipelineStateById } from './runs/run-lookup.mjs';
import { readPrState } from './runs/run-record.mjs';
import { prTargetsOfRun } from './runs/run-history.mjs';
import { prUnknownFromStore } from './pr-status-read.mjs';
import { runModel } from '../shared/run-model.mjs';

export function runModelFor(pipelineId, opts = {}) {
  const state = pipelineId ? readPipelineStateById(pipelineId) : null;
  if (!state) return null;
  const pr = readPrState(pipelineId);
  return runModel({ ...state, pr, prUnknown: !pr && runPrUnknown(pipelineId) }, opts);
}

export function runPrUnknown(pipelineId) {
  return prTargetsOfRun(pipelineId).some(prUnknownFromStore);
}

export function runStatusLine(pipelineId, opts = {}) {
  const m = runModelFor(pipelineId, opts);
  return m ? m.line : null;
}
