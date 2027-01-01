import { parseGiteaHosts } from '../shared/gitea-remote.mjs';
import { familyForgeOfHost } from './forge.mjs';
import { flavourOf } from './gitea-flavour.mjs';
import { stripGithubCredentials } from './github-credentials.mjs';
import { stripAzureCredentials } from './azure-credentials.mjs';
import { stripBitbucketCredentials } from './bitbucket-credentials.mjs';
import { stripBitbucketServerCredentials } from './bitbucket-server-credentials.mjs';

const PREFIXES = Object.freeze(['GITEA', 'CODEBERG']);
const val = (v) => (typeof v === 'string' ? v.trim() : '');

export const isFamilyCredentialKey = (k) => PREFIXES.some((p) => String(k).startsWith(`WORCA_${p}_`) && k !== `WORCA_${p}_HOSTS`);

export function stripFamilyCredentials(env) {
  const out = { ...env };
  for (const k of Object.keys(out)) if (isFamilyCredentialKey(k)) delete out[k];
  return out;
}

export const stripAllForgeCredentials = (env) => stripFamilyCredentials(stripBitbucketServerCredentials(stripBitbucketCredentials(stripAzureCredentials(stripGithubCredentials(env)))));

export const hostSuffix = (host) => String(host).toUpperCase().replace(/[^A-Z0-9]/g, '_');

export const FAMILY_GIT_USER = 'worca';
export const helperKey = (host) => `credential.https://${host}.helper`;
const helperFor = (tokenKey) =>
  `!f() { test "$1" = get || exit 0; echo "username=${FAMILY_GIT_USER}"; echo "password=$${tokenKey}"; }; f`;

export function withFamilyToken(base, host, token, tokenKey) {
  const env = { ...base };
  if (!token) return env;
  const n = Number.parseInt(env.GIT_CONFIG_COUNT, 10);
  let i = Number.isInteger(n) && n > 0 ? n : 0;
  env[`GIT_CONFIG_KEY_${i}`] = helperKey(host); env[`GIT_CONFIG_VALUE_${i}`] = ''; i++;
  env[`GIT_CONFIG_KEY_${i}`] = helperKey(host); env[`GIT_CONFIG_VALUE_${i}`] = helperFor(tokenKey); i++;
  env.GIT_CONFIG_COUNT = String(i);
  env[tokenKey] = token;
  return env;
}

export function roles(single, r, w) {
  const mode = r || w ? 'split' : single ? 'single' : 'none';
  return { mode, read: r || single, write: w || single };
}

export function makeHostListCredentials(flavour) {
  const K = (name) => `WORCA_GITEA_${name}`;
  const listed = (env = process.env) => parseGiteaHosts(env[K('HOSTS')]);
  const hosts = (env = process.env) => listed(env).filter((h) => (flavourOf(h) === 'forgejo') === (flavour === 'forgejo'));
  const read = (host, env = process.env) => {
    const pick = (name) => val(env[`${K(name)}_${hostSuffix(host)}`]) || null;
    return roles(pick('TOKEN'), pick('READ_TOKEN'), pick('WRITE_TOKEN'));
  };
  const gitEnv = (role, host, base = process.env) => {
    const c = read(host, base);
    return withFamilyToken(stripAllForgeCredentials(base), host, role === 'write' ? c.write : c.read, `${K('GIT_TOKEN')}_${hostSuffix(host)}`);
  };
  const authHeader = (role, host, env = process.env) => {
    const c = read(host, env);
    const t = role === 'write' ? c.write : c.read;
    return t ? { authorization: `token ${t}` } : null;
  };
  const configured = (env = process.env) => hosts(env).some((h) => read(h, env).mode !== 'none');
  const warnings = (env = process.env) => {
    const known = new Set(listed(env).map(hostSuffix));
    const re = new RegExp(`^${K('(?:READ_|WRITE_)?TOKEN')}(?:_(.+))?$`);
    const out = [];
    const bySuffix = new Map();
    for (const h of listed(env)) bySuffix.set(hostSuffix(h), [...(bySuffix.get(hostSuffix(h)) || []), h]);
    for (const [suffix, hs] of bySuffix) if (hs.length > 1) out.push(`${K('HOSTS')}: ${hs.join(' and ')} share the suffix ${suffix}, so one ${K('TOKEN')}_${suffix} would serve both`);
    for (const k of Object.keys(env)) {
      const m = re.exec(k);
      if (!m) continue;
      if (!m[1]) out.push(`${k} is not read: tokens are per host (${k}_<HOST>)`);
      else if (!known.has(m[1])) out.push(`${k} names a host that is not in ${K('HOSTS')}`);
    }
    return out;
  };
  return { hostsKey: K('HOSTS'), hosts, read, gitEnv, authHeader, configured, warnings };
}

export function familyCredentialsOf(host, env = process.env) {
  const forge = familyForgeOfHost(host);
  if (!forge) return null;
  if (forge === 'codeberg') {
    const c = roles(val(env.WORCA_CODEBERG_TOKEN) || null, val(env.WORCA_CODEBERG_READ_TOKEN) || null, val(env.WORCA_CODEBERG_WRITE_TOKEN) || null);
    return { forge, mode: c.mode, tokenName: 'WORCA_CODEBERG_TOKEN' };
  }
  return { forge, mode: makeHostListCredentials(forge).read(host, env).mode, tokenName: `WORCA_GITEA_TOKEN_${hostSuffix(host)}` };
}

export const familyConfigured = (env = process.env) =>
  makeHostListCredentials('gitea').configured(env) || makeHostListCredentials('forgejo').configured(env)
  || roles(val(env.WORCA_CODEBERG_TOKEN) || null, val(env.WORCA_CODEBERG_READ_TOKEN) || null, val(env.WORCA_CODEBERG_WRITE_TOKEN) || null).mode !== 'none';

export function withFamilyReadTokens(base, source = process.env) {
  let env = stripFamilyCredentials(base);
  for (const flavour of ['gitea', 'forgejo']) {
    const c = makeHostListCredentials(flavour);
    for (const h of c.hosts(source)) {
      const t = c.read(h, source).read;
      if (t) env = withFamilyToken(env, h, t, `WORCA_GITEA_GIT_TOKEN_${hostSuffix(h)}`);
    }
  }
  const cb = val(source.WORCA_CODEBERG_READ_TOKEN) || val(source.WORCA_CODEBERG_TOKEN);
  return cb ? withFamilyToken(env, 'codeberg.org', cb, 'WORCA_CODEBERG_GIT_TOKEN') : env;
}
