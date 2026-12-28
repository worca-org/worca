import process from 'node:process';

export const CRASH_ENV = 'WORCA_TEST_SECRETS_CRASH';

export const CRASH_POINTS = Object.freeze(['after-vault-write', 'after-read-back', 'before-config-rewrite', 'after-swap',
  'between-stores', 'mid-vault-write', 'after-restore', 'after-vault-unlink']);

let current = null;

export function setCrashStore(store) {
  current = store ?? null;
}

export function crashPoint(name, env = process.env) {
  if (!env.NODE_TEST_CONTEXT || !current || env[CRASH_ENV] !== `${name}@${current}`) return;
  process.kill(process.pid, 'SIGKILL');
}
