import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { readSettingsStrict, secretVaultSettingOn, settingsFile } from '../settings.mjs';
import { VAULT_FILE } from './files.mjs';
import { vaultUnavailableHere } from './place.mjs';
import { watchSettingsVaultFile } from './settings-resolver.mjs';

export function secretVaultEnabled() {
  return vaultUnavailableHere(process.env) === null && secretVaultSettingOn();
}

export function vaultFilePresent({ home } = {}) {
  if (vaultUnavailableHere(process.env)) return false;
  try {
    return existsSync(join(home ?? worcaHome(), VAULT_FILE));
  } catch {
    return false;
  }
}

export function vaultInUse({ home } = {}) {
  if (vaultUnavailableHere(process.env)) return false;
  try {
    const h = home ?? worcaHome();
    return secretVaultEnabled() || vaultFilePresent({ home: h });
  } catch {
    return false;
  }
}

export function watchForVault({ home, env } = {}) {
  if (vaultUnavailableHere(process.env)) return;
  try {
    const h = resolve(home ?? worcaHome());
    watchSettingsVaultFile(join(h, VAULT_FILE), () => {
      import('./settings-vault.mjs').then((m) => m.primeSettingsVault({ home: h, env })).catch(() => {});
    });
  } catch {}
}

const NOTHING = () => ({ moved: { settings: 0, mcp: 0, plugin: 0, proxy: 0 }, left: 0, keys: [] });

export const START_TIMEOUT_LINE = '[worca] vault: the OS key store did not answer in time; Worca started without it and tries again at the next start';

export async function startSecretVault({ reason = 'start', deployment, home, env = process.env, log } = {}) {
  try {
    if (!vaultInUse({ home })) {
      watchForVault({ home, env });
      return { state: 'off' };
    }
    const { storeTimeoutMs } = await import('./os-store.mjs');
    const abort = new AbortController();
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => {
        abort.abort();
        try { (log ?? ((l) => console.warn(l)))(START_TIMEOUT_LINE); } catch {}
        resolve({ state: 'skipped', reason: 'timeout', ...NOTHING() });
      }, storeTimeoutMs(env) + 250);
    });
    const work = (async () => {
      if (secretVaultEnabled() && !vaultFilePresent({ home })) {
        const { secretCounts } = await import('./summary.mjs');
        if (!Object.values(secretCounts({ home }).files).some((n) => n > 0)) {
          watchForVault({ home, env });
          return { state: 'done', ...NOTHING() };
        }
      }
      if (abort.signal.aborted) return { state: 'skipped', reason: 'timeout', ...NOTHING() };
      const { primeSettingsVaultIfEnabled } = await import('../settings.mjs');
      await primeSettingsVaultIfEnabled({ home, env, settle: true });
      if (existsSync(settingsFile()) && !readSettingsStrict()) return { state: 'skipped', reason: 'settings-unreadable', ...NOTHING() };
      return migrateSecretsIfEnabled({ reason, deployment, home, env, log, signal: abort.signal });
    })().catch(() => ({ state: 'failed', code: 'io', ...NOTHING() }));
    return await Promise.race([work, late]).finally(() => clearTimeout(timer));
  } catch {
    return { state: 'failed', code: 'io', ...NOTHING() };
  }
}

export async function migrateSecretsIfEnabled(opts = {}) {
  if (!secretVaultEnabled()) return { state: 'off' };
  try {
    const { migrateSecrets } = await import('./migrate.mjs');
    return await migrateSecrets(opts);
  } catch {
    return { state: 'failed', code: 'io', moved: { settings: 0, mcp: 0, plugin: 0, proxy: 0 }, left: 0 };
  }
}
