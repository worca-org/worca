import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { worcaHome } from './projects.mjs';
import { writeJsonAtomic } from './json-atomic.mjs';
import { parseGiteaHosts } from '../shared/gitea-remote.mjs';
import { giteaAuthHeader } from './gitea-credentials.mjs';
import { flavourOf, setFlavour, setFlavourLoader } from './gitea-flavour.mjs';

export const PROBE_TIMEOUT_MS = 5_000;
export const RETRY_MS = 2 * 60_000;
const FORMAT = 'gitea-hosts/1';
const file = () => join(worcaHome(), 'gitea-hosts.json');
const FLAVOURS = new Set(['gitea', 'forgejo']);
const NAME = Object.freeze({ gitea: 'Gitea', forgejo: 'Forgejo' });

function readStored() {
  if (!existsSync(file())) return new Map();
  const doc = JSON.parse(readFileSync(file(), 'utf8'));
  return new Map(Object.entries(doc?.$format === FORMAT && doc.hosts ? doc.hosts : {}).filter(([, f]) => FLAVOURS.has(f)));
}
setFlavourLoader(readStored);

const listed = (env = process.env) => parseGiteaHosts(env.WORCA_GITEA_HOSTS);
const WHY = Object.freeze({
  unreachable: 'Worca could not reach it',
  'sign-in': 'it answers only signed-in users and no token is set for it',
  refused: 'it refused the token set for it',
  unknown: 'it does not answer as Gitea or Forgejo',
});
const lastWhy = new Map();

export const notIdentified = (host) =>
  `${host} has not been identified yet as Gitea or Forgejo: ${WHY[lastWhy.get(host)] || 'Worca has not asked it yet'}. Worca asks again every two minutes`;

export async function probeHost(host, { fetchImpl = fetch, auth = null } = {}) {
  const status = (path) => fetchImpl(`https://${host}${path}`, { redirect: 'error', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    headers: { accept: 'application/json', ...(auth || {}) } }).then((r) => r.status, () => 0);
  const fj = await status('/api/forgejo/v1/version');
  if (fj === 200) return { flavour: 'forgejo', why: null };
  const v = fj === 0 ? 0 : await status('/api/v1/version');
  if (v === 200) return { flavour: 'gitea', why: null };
  return { flavour: null, why: v === 0 ? 'unreachable' : v === 401 || v === 403 ? (auth ? 'refused' : 'sign-in') : 'unknown' };
}

export async function refreshHosts({ env = process.env, fetchImpl } = {}) {
  const out = await Promise.all(listed(env).map(async (host) => {
    const was = flavourOf(host);
    const auth = giteaAuthHeader('read', host, env) || giteaAuthHeader('write', host, env);
    const { flavour, why } = await probeHost(host, { fetchImpl, auth });
    if (flavour) { setFlavour(host, flavour); lastWhy.delete(host); } else lastWhy.set(host, why);
    return { host, flavour: flavour || was, was, why };
  }));
  const hosts = Object.fromEntries(out.filter((r) => r.flavour).map((r) => [r.host, r.flavour]));
  let stored = null;
  try { stored = readStored(); } catch {}
  const same = !!stored && stored.size === Object.keys(hosts).length && Object.entries(hosts).every(([h, f]) => stored.get(h) === f);
  if (!same) writeJsonAtomic(file(), { $format: FORMAT, hosts });
  return out;
}

export function watchHosts({ env = process.env, log = () => {}, fetchImpl, setTimer = setTimeout } = {}) {
  const round = async () => {
    const out = await refreshHosts({ env, fetchImpl }).catch(() => []);
    for (const r of out) {
      if (r.flavour && r.flavour !== r.was) log(`${r.host} runs ${NAME[r.flavour]}${r.was ? ` (it ran ${NAME[r.was]} before)` : ''}`);
      else if (r.why) log(r.flavour ? `${r.host}: ${WHY[r.why]}; still treated as ${NAME[r.flavour]}` : notIdentified(r.host));
    }
    if (out.some((r) => !r.flavour)) setTimer(round, RETRY_MS)?.unref?.();
  };
  return round();
}

export const _testing = { reset() { lastWhy.clear(); } };
