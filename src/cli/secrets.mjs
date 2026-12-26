import { randomInt } from 'node:crypto';
import { createInterface } from 'node:readline';
import { secretVaultEnabled, vaultInUse } from '../core/secrets/flag.mjs';
import { VAULT_MESSAGES } from '../core/secrets/refs.mjs';
import { CONTAINER_TEXT, vaultUnavailableHere } from '../core/secrets/place.mjs';

export const SECRETS_HELP = `Usage: worca secrets <command>

  status                   Which OS key store holds the vault key, its state, and whether the vault can be read
  status --check           Test the OS store round trip without moving anything
  export                   Write every vaulted secret back into its config file (0600), delete the vault and its OS key, turn the vault off
  ack                      Stop showing the message about secrets moved into the vault
  reset                    Move an unreadable vault aside so a new one can start (the OS key is kept)

export, reset and ack run only in your own terminal: each asks you to type a word it shows. They never run from a
script, a pipe or an agent.

The vault is on by default on a native install: provider and model keys, MCP and plugin secrets and the proxy login
saved while it is on go into the vault. export turns it off; Settings › General › Secret vault turns it on again.
`;

const VERBS = new Set(['status', 'reset', 'export', 'ack']);
const OPTIONS = Object.freeze({ status: ['--check'], reset: [], export: [], ack: [] });
export const TERMINAL_VERBS = Object.freeze(['export', 'reset', 'ack']);
export const NEEDS_TERMINAL_TEXT = 'worca: run this in your own terminal: it asks you to type a word to confirm, so it never runs from a script, a pipe or an agent';
export const NO_YES_TEXT = 'worca: --yes is not accepted: this command asks you to type a word in your own terminal';

const WORD_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
// Why: With a fixed word, a script written in advance could confirm the export of the secrets.
export function confirmWord(verb, pick = (n) => randomInt(n)) {
  let tail = '';
  for (let i = 0; i < 4; i++) tail += WORD_CHARS[pick(WORD_CHARS.length)];
  return `${verb.toUpperCase()}-${tail}`;
}

function readLineFrom(input, output) {
  return (prompt) => new Promise((resolve) => {
    const rl = createInterface({ input, output, terminal: true });
    let done = false;
    const finish = (v) => { if (done) return; done = true; rl.close(); resolve(v); };
    rl.on('SIGINT', () => finish(null));
    rl.on('close', () => finish(null));
    rl.question(prompt, (a) => finish(a));
  });
}

async function typedConfirm(question, verb, { output, readLine }) {
  const word = confirmWord(verb);
  output.write(`${question}\n`);
  const a = await readLine(`Type ${word} to confirm, or press Enter to cancel: `);
  return typeof a === 'string' && a.trim() === word;
}

const REFUSALS = Object.freeze({
  readable: 'the vault can be read; reset only moves an unreadable vault aside',
});

const EXPORT_REFUSALS = Object.freeze({
  'server-running': 'the Worca app is running for this home; stop it, then run export again',
  changed: 'a secret changed while exporting; run export again',
});

const EXPORT_CONFIRM = 'Write every vaulted secret back into its config file and delete the vault and its OS key? Entries no setting uses any more are deleted with it. Stop the Worca app first.';
const KEEP_FILES_CONFIRM = 'Keep saved keys in the config files and turn the secret vault off?';
const NOW_OFF_LINE = 'The secret vault is now off: keys are saved in the config files. Turn it on again in Settings › General › Secret vault.';

const STORE_LINES = Object.freeze({ settings: 'Provider and model keys', mcp: 'MCP secrets', plugin: 'Plugin secrets', proxy: 'Proxy login' });

export async function cmdSecrets(argv, {
  out, c = (_n, s) => s, fail,
  err = (s) => process.stderr.write(`${s}\n`),
  env = process.env,
  input = process.stdin, output = process.stdout,
  readLine = readLineFrom(input, output),
} = {}) {
  const [verb = 'status', ...rest] = argv;
  if (verb === 'help' || verb === '--help' || verb === '-h') { out(SECRETS_HELP.trimEnd()); return 0; }
  if (!VERBS.has(verb)) { fail(`unknown secrets command: ${verb}. See: worca secrets help`); return 2; }
  if (TERMINAL_VERBS.includes(verb) && rest.includes('--yes')) { err(NO_YES_TEXT); return 2; }
  const unknown = rest.filter((a) => !OPTIONS[verb].includes(a));
  if (unknown.length) { fail(`unknown option for secrets ${verb}: ${unknown[0]}`); return 2; }
  const check = verb === 'status' && rest.includes('--check');
  if (env.WORCA_HOST_PID && (verb !== 'status' || check)) { err('worca: run this in your own terminal, not from an agent'); return 1; }

  if (vaultUnavailableHere(env)) {
    if (verb === 'status' && !check) { out('Secrets vault: not available in a container'); out(CONTAINER_TEXT); return 0; }
    err(`worca: the secret vault is not available in a container. ${CONTAINER_TEXT}`);
    return 2;
  }
  if (TERMINAL_VERBS.includes(verb) && !(input && input.isTTY && output && output.isTTY)) { err(NEEDS_TERMINAL_TEXT); return 1; }
  const confirm = (question) => typedConfirm(question, verb, { output, readLine });
  if (verb === 'ack') return ack({ out, err, confirm });
  if (verb === 'export') return exportVault({ out, err, confirm });
  if (check) return storeCheck({ out, err });

  if (verb === 'status' && !vaultInUse()) { out('Secrets vault: off (turn it on in Settings › General › Secret vault)'); return 0; }
  if (verb === 'reset' && !vaultInUse()) { err('worca: the secret vault is off; nothing to reset'); return 2; }
  const { secretsStatus, statusLines, resetVault } = await import('../core/secrets/status.mjs');
  try {
    if (verb === 'status') {
      const { secretCounts, settingsKeysHere } = await import('../core/secrets/summary.mjs');
      const inFiles = Object.values(secretCounts().files).reduce((a, b) => a + b, 0);
      const { movesSavedKeys } = await import('../core/secrets/moves.mjs');
      for (const line of statusLines(await secretsStatus(), { enabled: secretVaultEnabled(), inFiles, moves: movesSavedKeys(env), settingsKeys: settingsKeysHere() })) out(line);
      return 0;
    }
    const r = await resetVault({ confirm: () => confirm('Move the unreadable vault aside? Secrets stored in it will need to be entered again; the old file is kept.') });
    if (r.outcome === 'moved') {
      out(`Moved the vault aside to ${r.movedTo}. ${secretVaultEnabled() ? 'The next secret Worca stores starts a new vault.' : 'New keys are saved in the config file.'}`);
      return 0;
    }
    if (r.outcome === 'nothing') { out('Nothing to reset: no unreadable vault was found.'); return 0; }
    if (r.outcome === 'cancelled') { err('worca: reset cancelled; nothing was moved'); return 2; }
    err(`worca: cannot reset: ${REFUSALS[r.reason] ?? VAULT_MESSAGES[r.reason] ?? 'the vault cannot be reset'}`);
    return 1;
  } catch (e) {
    err(`worca: secrets ${verb} failed: ${e?.name === 'VaultError' ? e.message : 'unexpected error'}`);
    return verb === 'status' ? 0 : 1;
  }
}

async function ack({ out, err, confirm }) {
  const { ackNotice, readNotice } = await import('../core/secrets/notice.mjs');
  const n = readNotice();
  if (!n) { out('No message to acknowledge.'); return 0; }
  if (!(await confirm('Stop showing the message about the secrets moved into the vault?'))) { err('worca: ack cancelled; the message stays'); return 2; }
  out(await ackNotice({ id: n.id }) ? 'Done: the message will not be shown again.' : 'No message to acknowledge.');
  return 0;
}

async function storeCheck({ out, err }) {
  if (!vaultInUse()) { err('worca: the secret vault is off; nothing to check'); return 2; }
  const { checkOsStore } = await import('../core/secrets/status.mjs');
  const r = await checkOsStore();
  if (r.ok) { out(`OS store check: passed (${r.label})`); return 0; }
  err(`OS store check: failed (${VAULT_MESSAGES[r.code] ?? VAULT_MESSAGES['store-check']})`);
  return 1;
}

async function exportVault({ out, err, confirm }) {
  const { exportSecrets } = await import('../core/secrets/export.mjs');
  let r;
  try {
    r = await exportSecrets({ confirm: ({ nothingVaulted = false } = {}) => confirm(nothingVaulted ? KEEP_FILES_CONFIRM : EXPORT_CONFIRM) });
  } catch {
    err('worca: secrets export failed: unexpected error');
    return 1;
  }
  if (r.outcome === 'cancelled') { err('worca: export cancelled; nothing was changed'); return 2; }
  if (r.outcome === 'refused') {
    const text = r.reason === 'unresolved'
      ? `these saved secrets cannot be read from the vault: ${(r.unresolved ?? []).join(', ')}; clear them in Settings, then run export again`
      : r.message ?? EXPORT_REFUSALS[r.reason] ?? VAULT_MESSAGES[r.reason] ?? 'the vault cannot be exported';
    err(`worca: cannot export: ${text}`);
    return 1;
  }
  if (r.outcome === 'nothing') { out('Nothing to export: no vault.'); return 0; }
  for (const [store, n] of Object.entries(r.restored)) if (n) out(`${STORE_LINES[store]}: ${n} written back to the config file.`);
  if (r.outcome === 'key-removed') {
    if (r.keyError) out(`The OS key item could not be removed (${r.keyError}). It opens nothing.`);
    else if (r.label) out(r.keyRemoved ? `Removed the leftover vault key from ${r.label}.` : `No vault key was left in ${r.label}.`);
  } else {
    if (r.keyError) {
      err(`The OS key item could not be removed (${r.keyError}); run \`worca secrets export\` again.`);
      return 1;
    }
    out(r.keyRemoved ? `Removed the vault and its key from ${r.label}.` : `Removed the vault; no vault key was left in ${r.label}.`);
  }
  if (r.setting === 'off') out(NOW_OFF_LINE);
  return 0;
}
