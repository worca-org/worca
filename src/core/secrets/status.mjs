import { existsSync } from 'node:fs';
import { worcaHome } from '../projects.mjs';
import { BACKEND_LABELS, selectOsStore, storeTimeoutMs } from './os-store.mjs';
import { UNLOCK_LINE, VAULT_MESSAGES } from './refs.mjs';
import { inspectVault, moveVaultAside, vaultFile } from './vault.mjs';
import { CONTAINER_TEXT, DOCTOR_CONTAINER_LINE, vaultUnavailableHere } from './place.mjs';
import { capital } from '../../shared/text.mjs';
import { KEPT_IN_FILES_TEXT, SETTINGS_KEYS_IN_FILE_TEXT } from '../../shared/secret-vault-view.mjs';

export function containerStatus() {
  return {
    backend: 'none', label: 'Not available in a container', state: 'container', vault: 'none',
    reason: 'container', message: CONTAINER_TEXT, checkedAt: new Date().toISOString(),
  };
}

export function offStatus() {
  return { backend: 'none', label: null, state: 'off', vault: 'none', reason: null, message: null, checkedAt: new Date().toISOString() };
}

const RESETTABLE = new Set(['item-missing', 'wrong-key', 'tampered']);

export function unavailableStatus() {
  return {
    backend: 'none', label: BACKEND_LABELS.none, state: 'unavailable', vault: 'unknown',
    reason: 'store-unavailable', message: VAULT_MESSAGES['store-unavailable'], checkedAt: new Date().toISOString(),
  };
}

export async function secretsStatus({ home, env, store } = {}) {
  const e = env ?? process.env;
  if (vaultUnavailableHere(e)) return containerStatus();
  const h = home ?? worcaHome();
  const s = store ?? await selectOsStore({ env: e, home: h });
  const base = { backend: s.kind, label: s.label ?? BACKEND_LABELS[s.kind] ?? BACKEND_LABELS.none };
  const notChecked = (state, reason) => ({
    ...base, state, vault: existsSync(vaultFile(h)) ? 'unknown' : 'none',
    reason, message: VAULT_MESSAGES[reason], checkedAt: new Date().toISOString(),
  });
  if (s.kind === 'none') return notChecked('unavailable', 'store-unavailable');
  const r = await inspectVault({ home: h, store: s, timeoutMs: storeTimeoutMs(e) });
  if (r.code === 'store-locked') return notChecked('locked', 'store-locked');
  if (r.code === 'store-unavailable') return notChecked('unavailable', 'store-unavailable');
  const vault = !r.present ? 'none' : r.readable ? 'readable' : 'unreadable';
  return {
    ...base, state: 'ready', vault, reason: r.code ?? null, message: r.code ? VAULT_MESSAGES[r.code] : null,
    ...(r.readable ? { entries: r.entries } : {}), checkedAt: new Date().toISOString(),
  };
}

export async function resetVault({ home, env, store, confirm = async () => false, lockTimeoutMs, now } = {}) {
  const h = home ?? worcaHome();
  const e = env ?? process.env;
  const s = store ?? await selectOsStore({ env: e, home: h });
  const timeoutMs = storeTimeoutMs(e);
  const first = await inspectVault({ home: h, store: s, timeoutMs });
  if (!first.present) return { outcome: 'nothing' };
  if (first.readable) return { outcome: 'refused', reason: 'readable' };
  if (!RESETTABLE.has(first.code)) return { outcome: 'refused', reason: first.code };
  if (!(await confirm())) return { outcome: 'cancelled' };
  let movedTo;
  try {
    movedTo = await moveVaultAside({
      home: h, now, lockTimeoutMs,
      check: async () => {
        const again = await inspectVault({ home: h, store: s, timeoutMs });
        return again.present && RESETTABLE.has(again.code);
      },
    });
  } catch (err) {
    if (err?.name === 'VaultError') return { outcome: 'refused', reason: err.code };
    throw err;
  }
  return movedTo ? { outcome: 'moved', movedTo } : { outcome: 'nothing' };
}

export async function checkOsStore({ home, env } = {}) {
  const m = await import('./settings-vault.mjs');
  const label = () => m.settingsVaultBackend({ home, env }).label;
  try {
    const prime = await m.primeSettingsVault({ home, env });
    if (prime.state === 'locked') return { ok: false, label: label(), code: 'store-locked' };
    if (prime.state === 'unavailable') return { ok: false, label: label(), code: 'store-unavailable' };
    await m.probeSettingsVaultStore({ home, env });
    if (prime.state === 'ready' && !(await m.readBackSettingsVaultKey({ home, env }))) return { ok: false, label: label(), code: 'store-check' };
    return { ok: true, label: label() };
  } catch (err) {
    return { ok: false, label: label(), code: err?.name === 'VaultError' ? err.code : 'store-unavailable' };
  }
}


export { UNLOCK_LINE };
export const VAULT_INACTIVE_LINE = 'The vault is not active: keys are saved in settings.json, protected by its file permissions.';

export const VAULT_OFF_LINE = 'The secret vault is off: saved secrets are still read from the vault and new keys are saved in the config file. Run `worca secrets export` to move the vaulted ones back to their config files.';

export function statusLines(status, { enabled = true, inFiles = 0, moves = true, settingsKeys = true } = {}) {
  if (status.state === 'container') return ['Secrets vault: not available in a container', CONTAINER_TEXT];
  const lines = [`Secrets backend: ${status.label} (${status.state})`];
  const offLine = () => { if (!enabled && status.vault !== 'none') lines.push(VAULT_OFF_LINE); };
  if (status.state === 'ready') {
    if (status.vault === 'unreadable') {
      lines.push(`Vault: unreadable: ${status.message}`);
      lines.push('Run `worca secrets reset` to move it aside and start a new vault.');
    } else if (status.vault === 'readable' && Number.isInteger(status.entries)) {
      lines.push(`Vault: readable (${status.entries} ${status.entries === 1 ? 'entry' : 'entries'})`);
    } else {
      lines.push(`Vault: ${status.vault}`);
    }
    if (enabled && status.vault === 'none' && inFiles > 0) {
      lines.push(`Saved keys are in their config files, readable only by your user. ${moves ? 'Worca moves them into the vault at the next start.' : KEPT_IN_FILES_TEXT}`);
    }
    if (enabled && !settingsKeys) lines.push(SETTINGS_KEYS_IN_FILE_TEXT);
    offLine();
    return lines;
  }
  lines.push('Vault: not checked');
  if (status.state === 'locked') lines.push(UNLOCK_LINE);
  else if (status.backend !== 'none') lines.push(`${capital(status.message ?? VAULT_MESSAGES['store-unavailable'])}.`);
  if (enabled && status.vault === 'none') lines.push(VAULT_INACTIVE_LINE);
  offLine();
  return lines;
}

export function doctorLine(status) {
  if (status.state === 'container') return { text: DOCTOR_CONTAINER_LINE, warn: false };
  if (status.state !== 'ready') return { text: `secrets: ! ${status.label} (${status.state}); run \`worca secrets status\``, warn: true };
  if (status.vault === 'unreadable') return { text: `secrets: ! ${status.label} (ready), vault unreadable; run \`worca secrets status\``, warn: true };
  return { text: `secrets: ${status.label} (ready)`, warn: false };
}

export function createStatusCache({ probe }) {
  let inflight = null;
  let last = null;
  return {
    refresh() {
      if (inflight) return inflight;
      inflight = Promise.resolve()
        .then(() => probe())
        .catch(() => unavailableStatus())
        .then((s) => { last = s; inflight = null; return s; });
      return inflight;
    },
    last: () => last,
  };
}
