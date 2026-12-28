import { createHash, randomBytes } from 'node:crypto';

export const VAULT_REF_PREFIX = 'worca:vault:v1:';
export const VAULT_STORES = Object.freeze(['settings', 'mcp', 'plugin', 'proxy']);

const REF_RE = /^worca:vault:v1:[A-Za-z0-9_-]{22}$/;
const MAX_FIELD = 256;

export function isVaultRef(value) {
  return typeof value === 'string' && REF_RE.test(value);
}

export function newVaultRef() {
  return VAULT_REF_PREFIX + randomBytes(16).toString('base64url');
}

export function refId(ref) {
  return isVaultRef(ref) ? ref.slice(VAULT_REF_PREFIX.length) : null;
}

export const VAULT_MESSAGES = Object.freeze({
  'store-unavailable': 'no OS key store is available for the Worca vault',
  'store-locked': 'the OS key store is locked or did not answer in time',
  'item-missing': 'the vault key is missing from the OS key store; the vault cannot be read',
  'wrong-key': 'the vault was encrypted with a different key; it was not used',
  'tampered': 'the vault file was changed outside Worca or is damaged; it was not used',
  'unsupported-format': 'the vault file was written by a newer Worca (format N)',
  'bad-ref': 'not a Worca vault reference',
  'unknown-ref': 'the vault has no entry for this reference',
  'cross-owner': 'this vault reference belongs to another setting; it was not used',
  'bad-owner': 'invalid vault owner',
  'bad-value': 'invalid vault value',
  'lock-busy': 'another Worca process holds the vault lock; try again',
  'lock-nested': 'the vault lock is already held by this operation',
  'lock-order': 'cannot wait on the NAME lock while holding the vault lock',
  'aside-exists': 'a moved-aside vault of that name already exists; try again',
  'store-check': 'the OS key store did not pass its write and read check; nothing was moved',
  'changed': 'a secret changed while exporting; nothing was removed',
  'root-changed': 'the Worca root folder changed while it was being saved',
});

export class VaultError extends Error {
  constructor(code, { reason, format, name } = {}) {
    const text = VAULT_MESSAGES[code] ?? 'the Worca vault refused the operation';
    super(text.replace('format N', `format ${Number.isInteger(format) ? format : 'N'}`).replace('NAME', String(name ?? 'other')));
    this.name = 'VaultError';
    this.code = code;
    if (reason !== undefined) this.reason = reason;
  }
}

export function ownerField(parts) {
  const joined = parts.map(String).join('/');
  return joined.length > MAX_FIELD ? 'sha256:' + createHash('sha256').update(joined).digest('hex') : joined;
}

export const UNLOCK_LINE = 'Unlock the OS key store, then run `worca secrets status` again.';

export function vaultActionLine(reason) {
  if (reason === 'root-changed') return ' Save it again.';
  return reason === 'store-locked' ? ` ${UNLOCK_LINE}` : ' Run `worca secrets status` to see why.';
}

export function checkOwner({ store, field } = {}) {
  const ok = VAULT_STORES.includes(store) && typeof field === 'string' &&
    field.length >= 1 && field.length <= MAX_FIELD && !/\p{Cc}/u.test(field);
  return ok ? null : { code: 'bad-owner', message: VAULT_MESSAGES['bad-owner'] };
}
