import { isClaudeSignedOutError, probeClaudeAuth, claudeAuthFromEnv } from './preflight.mjs';
import { listModels, modelHasBaseUrlRouting, resolveModelEnv } from './config.mjs';
import { agentIdentity } from './agent-user.mjs';
import { configuredClaudeBin } from './onboarding.mjs';

export async function claudeChatSignedOut({
  model, relay = false, mock, bin = configuredClaudeBin(), probe = probeClaudeAuth, routed = modelHasBaseUrlRouting,
} = {}) {
  try {
    if (relay || (model && routed(model))) return false;
    return (await probe({ bin, mock })).state === 'signed-out';
  } catch { return false; }
}

export async function failedBecauseSignedOut({
  message, model, bin = configuredClaudeBin(), probe = probeClaudeAuth, routed = modelHasBaseUrlRouting,
} = {}) {
  try {
    if (isClaudeSignedOutError(message)) return true;
    if (model && routed(model)) return false;
    return (await probe({ bin, force: true })).state === 'signed-out';
  } catch { return false; }
}

export async function claudeRunSignedOut(dir) {
  try {
    if (agentIdentity()) return false;
    const bin = configuredClaudeBin();
    if ((await probeClaudeAuth({ bin })).state !== 'signed-out') return false;
    if ((await probeClaudeAuth({ bin, force: true })).state !== 'signed-out') return false;
    return !(await listModels(dir)).some((m) => m && !m.needsSignIn && modelHasBaseUrlRouting(m.id));
  } catch { return false; }
}

export function claudeModelRunsSignedOut(modelId, { routed = modelHasBaseUrlRouting, envOf = resolveModelEnv } = {}) {
  try {
    if (typeof modelId !== 'string' || !modelId.trim()) return false;
    const env = envOf(modelId);
    if (routed(modelId)) return true;
    return !!(env && typeof env === 'object' && claudeAuthFromEnv(env));
  } catch { return false; }
}
