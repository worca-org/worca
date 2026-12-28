export const VAULT_FILE = 'worca-vault.enc';
export const WRAPPED_KEY_FILE = 'worca-vault.key';
export const VAULT_NAME_PREFIX = 'worca-vault';
export const VAULT_LOCK_FILE = VAULT_NAME_PREFIX + '.lock';
export const MIGRATE_LOCK_FILE = VAULT_NAME_PREFIX + '.migrate.lock';
export const VAULT_ASIDE_INFIX = '.unreadable-';
export const NOTICE_FILE = 'secrets-notice.json';
export const PROXY_LOGIN_BASENAME = 'proxy-login.json';

export const SECRET_FILE_GLOBS = Object.freeze([`${PROXY_LOGIN_BASENAME}*`, `${VAULT_NAME_PREFIX}*`]);
export const SECRET_FILE_RULE_PATHS = Object.freeze(SECRET_FILE_GLOBS.map((g) => `//**/${g}`));

export function isSecretFileName(basename) {
  const b = String(basename ?? '').toLowerCase();
  return b.startsWith(PROXY_LOGIN_BASENAME) || b.startsWith(VAULT_NAME_PREFIX);
}
