export const VAULT_NOTE_TEXT = 'Stored in the secret vault.';
let pending = null;

export function vaultTakesSaves(doc = globalThis.document, fetchFn = (u) => fetch(u), { settingsKey = false } = {}) {
  pending ??= Promise.resolve()
    .then(() => fetchFn('/api/secrets/status'))
    .then((r) => (r && r.ok ? r.json() : null))
    .catch(() => null);
  return pending.then((s) => !!s && s.enabled !== false && s.state === 'ready' && s.vault !== 'unreadable'
    && !(settingsKey && s.settingsKeys === false));
}

export function forgetVaultNoteStatus() { pending = null; }

export function addVaultNote(input, { fetchFn, settingsKey = false } = {}) {
  const doc = input?.ownerDocument;
  if (!doc) return;
  vaultTakesSaves(doc, fetchFn, { settingsKey }).then((yes) => {
    const host = input.parentElement;
    if (!yes || !host) return;
    const row = input.closest('.drow');
    const label = row ? row.querySelector(':scope > .drow-label') : null;
    if ((label ? row : host).querySelector('.sv-field-note')) return;
    const n = doc.createElement('small');
    n.className = label ? 'hint drow-help sv-field-note' : 'hint sv-field-note';
    n.textContent = VAULT_NOTE_TEXT;
    if (label) label.after(n); else input.after(n);
  }, () => {});
}
