import { execEnvNames } from './registry.mjs';
export { execEnvNames, getExecBackend, listExecBackends, describeExecEnvs, defaultBuildBackend } from './registry.mjs';
export { isSandboxGone, isSandboxUnreachable } from './backends/e2b.mjs';

export const DEFAULT_EXEC_ENV = 'local';
export const EXEC_ENVS = Object.freeze(execEnvNames());
export const isExecEnvName = (v) => typeof v === 'string' && execEnvNames().includes(v);

export function selectExecEnv(name) {
  const key = typeof name === 'string' && name.trim() ? name.trim() : DEFAULT_EXEC_ENV;
  if (!isExecEnvName(key)) throw new Error(`unknown execution environment "${key}" (known: ${execEnvNames().join(', ')})`);
  return key;
}

export const EXEC_ENV_CODES = Object.freeze({ lost: 'EXEC_ENV_LOST', patchRejected: 'EXEC_ENV_PATCH_REJECTED', mergeCommit: 'EXEC_ENV_MERGE_COMMIT',
  hookChange: 'EXEC_ENV_HOOK_CHANGE', configChange: 'EXEC_ENV_CONFIG_CHANGE', injectedChange: 'EXEC_ENV_INJECTED_CHANGE', syncBudget: 'EXEC_ENV_SYNC_BUDGET' });

export const LOST_HINT = 'Changes up to the last finished step are in the local worktree and are committed to the run branch. Start a new run to continue.';

export class ExecEnvLostError extends Error {
  constructor(message, { cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'ExecEnvLostError';
    this.code = EXEC_ENV_CODES.lost;
    this.execEnvFatal = true;
  }
}

export class ExecEnvSyncError extends Error {
  constructor(message, { patchFile = null, cause, code = EXEC_ENV_CODES.patchRejected } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'ExecEnvSyncError';
    this.code = code;
    this.patchFile = patchFile;
    this.execEnvFatal = true;
  }
}

export const isExecEnvFatal = (err) => !!err && err.execEnvFatal === true;
