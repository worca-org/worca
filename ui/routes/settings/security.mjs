import { securityPosture } from '../../../src/core/security-posture.mjs';
import { describeExecEnvs } from '../../../src/core/exec-env/index.mjs';
import { currentSpecHash } from '../../../src/core/exec-env/box-image.mjs';
import { execEnvSetting } from '../../../src/core/settings.mjs';

// Why: Asking the OS key store here would open a Keychain prompt when Settings opens.
export async function secretVaultFacts() {
  const { vaultInUse } = await import('../../../src/core/secrets/flag.mjs');
  const { vaultUnavailableHere } = await import('../../../src/core/secrets/place.mjs');
  const container = vaultUnavailableHere(process.env) !== null;
  let vaultOn = false;
  let settingsKeys;
  if (vaultInUse()) {
    try {
      const { secretCounts, settingsKeysHere } = await import('../../../src/core/secrets/summary.mjs');
      if (!settingsKeysHere()) settingsKeys = false;
      const { vault } = secretCounts();
      vaultOn = Object.values(vault).some((n) => n > 0);
    } catch { vaultOn = false; }
  }
  return { vaultOn, container, ...(settingsKeys === false ? { settingsKeys } : {}) };
}

export async function postureNow(ctx, { env = process.env, remoteMode = ctx.REMOTE_MODE, proxyStatus = () => ctx.proxyHost.status(), vaultFacts = secretVaultFacts } = {}) {
  let proxy = null;
  try { proxy = await proxyStatus(); } catch { proxy = null; }
  let secretVault = null;
  try { secretVault = await vaultFacts(); } catch { secretVault = null; }
  const name = execEnvSetting() || 'local';
  const label = describeExecEnvs().find((e) => e.name === name)?.label || name;
  return securityPosture({ env, remoteMode, execEnvDefault: name, execEnvLabel: label, proxy, specHashOf: currentSpecHash, secretVault });
}

export function register(app, ctx) {
app.get('/api/security/posture', async (_req, res) => {
  res.set('Cache-Control', 'no-store').json(await postureNow(ctx));
});
}
