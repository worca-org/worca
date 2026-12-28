import { AsyncLocalStorage } from 'node:async_hooks';
import { _testing } from '../../src/core/graph/executor.mjs';
import { runClaude } from '../../src/core/claude-runner.mjs';
import { evaluateWrite } from '../../src/core/design/write-guard.mjs';
import { lockdownWriteFiles } from '../../src/core/graph/agent-lockdown.mjs';

const als = new AsyncLocalStorage();

export function recordGuards() {
  const guards = new Map();
  _testing.runClaude = async (o) => {
    const id = als.getStore();
    if (id) guards.set(id, o.writeGuard);
    return runClaude(o);
  };
  return {
    guards,
    inNode: (id, fn) => als.run(id, fn),
    stop: () => { _testing.runClaude = null; },
  };
}

export const allowedBy = (guard, file) => evaluateWrite({ tool_name: 'Write', tool_input: { file_path: file } }, [], { allowedFiles: guard.allowedFiles }) === null;

export const ownFiles = (ctx) => lockdownWriteFiles(ctx, null);
