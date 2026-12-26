import { asPersonMode, readGithubCredentials } from './github-credentials.mjs';
import { readAzureCredentials } from './azure-credentials.mjs';
import { readEgressPolicy } from './egress-proxy.mjs';
import { envOptIn } from './model-env.mjs';

export function detectDeployment(env = process.env, { remoteMode = false } = {}) {
  if (remoteMode) return 'hosted';
  if (envOptIn('WORCA_CONTAINER', env) || String(env.WORCA_DATA_DIR || '').trim()) return 'container';
  return 'local';
}

export function githubMode(env = process.env) {
  return readGithubCredentials(env).mode;
}

export function deploymentFacts(env = process.env, { remoteMode = false, projectsRoot = null } = {}) {
  const deployment = detectDeployment(env, { remoteMode });
  if (deployment === 'local') return null;
  const hosted = deployment === 'hosted';
  const ado = readAzureCredentials(env).mode;
  const egress = readEgressPolicy(env);
  const asPerson = asPersonMode(env);
  return { deployment, projectsRoot: projectsRoot || null, github: githubMode(env),
    ...(asPerson ? { githubAsPerson: asPerson } : {}),
    ...(ado !== 'none' ? { azureDevOps: ado } : {}),
    ...(egress.enforced ? { egress: egress.mode } : {}),
    ...(hosted && !envOptIn('WORCA_ACTIONS_REMOTE', env) ? { actions: 'off' } : {}),
    ...(hosted && !envOptIn('WORCA_TERMINAL_REMOTE', env) ? { terminal: 'off' } : {}) };
}
