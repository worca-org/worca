import { assertBackend } from './backend.mjs';
import { e2bBackend } from './backends/e2b.mjs';
import { dockerBackend } from './backends/docker.mjs';
import { registerHostSecretEnv } from '../host-credentials.mjs';

const BACKENDS = new Map();
function register(backend) {
  assertBackend(backend);
  if (BACKENDS.has(backend.name)) throw new Error(`execution backend "${backend.name}" is registered twice`);
  BACKENDS.set(backend.name, backend);
  registerHostSecretEnv(backend.secretEnv);
}
register(e2bBackend);
register(dockerBackend);

export const execEnvNames = () => ['local', ...BACKENDS.keys()];
export const listExecBackends = () => [...BACKENDS.values()];
export function getExecBackend(name) {
  const backend = BACKENDS.get(name);
  if (!backend) throw new Error(`unknown execution environment "${name}" (known: ${execEnvNames().join(', ')})`);
  return backend;
}
export function describeExecEnvs() {
  return [{ name: 'local', label: 'Local', title: 'Local' }, ...listExecBackends().map((b) => ({
    name: b.name, label: b.label, title: b.title, environmentNoun: b.environmentNoun,
    capabilities: { pause: b.capabilities.pause, buildEnvironment: b.capabilities.buildEnvironment },
    projectFields: (b.projectFields || []).map(({ key, label, hint }) => ({ key, label, hint })),
  }))];
}
export const defaultBuildBackend = () => listExecBackends().find((b) => b.capabilities.buildEnvironment) || null;
export function _registerExecBackendForTests(backend) { register(backend); return () => { BACKENDS.delete(backend.name); }; }
