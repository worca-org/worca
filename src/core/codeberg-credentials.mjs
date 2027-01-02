import { CODEBERG_HOST } from '../shared/codeberg-remote.mjs';
import { roles, stripAllForgeCredentials, withFamilyToken } from './gitea-family-credentials.mjs';

const val = (v) => (typeof v === 'string' ? v.trim() : '');

export function readCodebergCredentials(env = process.env) {
  return roles(val(env.WORCA_CODEBERG_TOKEN) || null, val(env.WORCA_CODEBERG_READ_TOKEN) || null, val(env.WORCA_CODEBERG_WRITE_TOKEN) || null);
}

export function codebergEnv(role, base = process.env) {
  const c = readCodebergCredentials(base);
  return withFamilyToken(stripAllForgeCredentials(base), CODEBERG_HOST, role === 'write' ? c.write : c.read, 'WORCA_CODEBERG_GIT_TOKEN');
}

export function codebergAuthHeader(role, host = CODEBERG_HOST, env = process.env) {
  const c = readCodebergCredentials(env);
  const t = role === 'write' ? c.write : c.read;
  return t ? { authorization: `token ${t}` } : null;
}

export const codebergConfigured = (env = process.env) => readCodebergCredentials(env).mode !== 'none';
