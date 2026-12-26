import { createOrchestrator } from './orchestrator.mjs';
import { V1_RUN_RETIRED } from './db.mjs';

export class EngineRetiredError extends Error {
  constructor() { super(V1_RUN_RETIRED); this.code = 'ENGINE_RETIRED'; this.status = 409; }
}

export async function createOrchestratorFor(opts = {}) {
  const rpVersion = opts?.resume?.resumePoint?.version;
  if (rpVersion !== undefined && Number(rpVersion) !== 2) throw new EngineRetiredError();
  const orch = createOrchestrator(opts);
  orch.engine = 'graph';
  return orch;
}
