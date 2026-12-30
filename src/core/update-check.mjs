import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const NPM_DIST_TAGS_URL = 'https://registry.npmjs.org/-/package/@worca%2Fapp/dist-tags';
export const CHANGELOG_URL = 'https://docs.worca.dev/changelog/';
export const CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
export const FAILED_RETRY_MS = 60 * 60 * 1000;
export const MIN_RECHECK_MS = 60 * 1000;
export const FETCH_TIMEOUT_MS = 5000;

const SEMVER_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function parseVersion(v) {
  if (typeof v !== 'string' || v.length > 64) return null;
  const m = SEMVER_RE.exec(v);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split('.') : [] };
}

export function formatVersion(p) {
  return `${p.major}.${p.minor}.${p.patch}${p.pre.length ? `-${p.pre.join('.')}` : ''}`;
}

const sign = (n) => (n < 0 ? -1 : n > 0 ? 1 : 0);
const NUMERIC = /^\d+$/;

export function compareVersions(a, b) {
  for (const k of ['major', 'minor', 'patch']) if (a[k] !== b[k]) return sign(a[k] - b[k]);
  if (!a.pre.length || !b.pre.length) return a.pre.length ? -1 : b.pre.length ? 1 : 0;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    if (i >= a.pre.length) return -1;
    if (i >= b.pre.length) return 1;
    const x = a.pre[i]; const y = b.pre[i];
    const xn = NUMERIC.test(x); const yn = NUMERIC.test(y);
    if (xn && yn) { if (Number(x) !== Number(y)) return sign(Number(x) - Number(y)); continue; }
    if (xn !== yn) return xn ? -1 : 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export function versionStatus(current, latest) {
  const c = parseVersion(current); const l = parseVersion(latest);
  if (!c || !l || l.pre.length) return 'unknown';
  const d = compareVersions(c, l);
  return d === 0 ? 'up-to-date' : d < 0 ? 'outdated' : 'ahead';
}

export function releaseLinks({ current, latest, status } = {}, repoUrl = '') {
  const links = { releaseNotes: CHANGELOG_URL, whatsNew: '', compare: '' };
  const c = parseVersion(current); const l = parseVersion(latest);
  if (status !== 'outdated' || !c || !l) return links;
  links.whatsNew = `${CHANGELOG_URL}${formatVersion(l)}/`;
  const repo = typeof repoUrl === 'string' ? repoUrl.replace(/\/+$/, '') : '';
  if (/^https:\/\/[^\s]+$/.test(repo)) links.compare = `${repo}/compare/worca-app-v${formatVersion(c)}...worca-app-v${formatVersion(l)}`;
  return links;
}

export async function fetchNpmLatest({ fetchImpl = globalThis.fetch, timeoutMs = FETCH_TIMEOUT_MS, url = NPM_DIST_TAGS_URL } = {}) {
  const res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`registry answered ${res.status}`);
  const body = await res.json().catch(() => null);
  const latest = body && typeof body === 'object' ? body.latest : null;
  if (!parseVersion(latest)) throw new Error('registry sent no usable latest version');
  return latest;
}

export function isSourceBuild(root, env = process.env) {
  if (parseVersion(env.WORCA_UPDATE_CHECK_LATEST)) return false;
  return existsSync(join(root, '.git'));
}

export function createUpdateChecker({
  currentVersion, fetchLatest, enabled = () => true, sourceBuild = () => false, now = Date.now,
  intervalMs = CHECK_INTERVAL_MS, failedRetryMs = FAILED_RETRY_MS, minRecheckMs = MIN_RECHECK_MS,
}) {
  let cache = null;
  let inflight = null;
  let generation = 0;

  const snapshot = (on) => {
    const latest = on && cache ? cache.latest : null;
    return {
      current: currentVersion || '',
      latest,
      status: latest ? versionStatus(currentVersion, latest) : 'unknown',
      checkedAt: on && cache ? new Date(cache.checkedAt).toISOString() : null,
      enabled: on,
    };
  };
  const stale = () => !cache || now() - cache.checkedAt >= (cache.latest ? intervalMs : failedRetryMs);
  const attempt = () => {
    if (!inflight) {
      const mine = generation;
      const p = (async () => {
        let latest = null;
        try {
          const v = await fetchLatest();
          const parsed = parseVersion(v);
          latest = parsed ? formatVersion(parsed) : null;
        } catch {}
        if (mine === generation) cache = { latest, checkedAt: now() };
      })().finally(() => { if (inflight === p) inflight = null; });
      inflight = p;
    }
    return inflight;
  };
  const clear = () => { generation++; cache = null; inflight = null; };

  return {
    async status({ force = false } = {}) {
      if (sourceBuild()) return { current: currentVersion || '', latest: null, status: 'source', checkedAt: null, enabled: !!enabled() };
      if (!enabled()) { clear(); return snapshot(false); }
      if (inflight) await inflight;
      else if (stale() || (force && now() - cache.checkedAt >= minRecheckMs)) await attempt();
      return snapshot(true);
    },
    clear,
  };
}

export const NPM_PACKUMENT_URL = 'https://registry.npmjs.org/@worca%2Fapp';
export const AUTO_RESTART_MIN = '1.14.0';
const VERSIONS_TIMEOUT_MS = 10_000;

export function canonicalVersion(raw) {
  const p = parseVersion(raw);
  return p ? formatVersion(p) : null;
}

export function versionChannel(p) {
  if (!p) return null;
  if (!p.pre.length) return 'stable';
  if (p.pre.length === 2 && p.pre[0] === 'rc' && /^\d+$/.test(String(p.pre[1]))) return 'rc';
  return null;
}

export function canAutoRestart(v) {
  const p = parseVersion(v);
  if (!p) return false;
  return compareVersions({ ...p, pre: [] }, parseVersion(AUTO_RESTART_MIN)) >= 0;
}

export function parseVersionList(doc) {
  if (!doc || typeof doc !== 'object' || !doc.versions || typeof doc.versions !== 'object') {
    throw new Error('registry sent no package document');
  }
  const time = doc.time && typeof doc.time === 'object' ? doc.time : {};
  const rows = [];
  for (const [raw, meta] of Object.entries(doc.versions)) {
    const p = parseVersion(raw);
    const channel = versionChannel(p);
    if (!channel || (meta && meta.deprecated)) continue;
    const at = typeof time[raw] === 'string' && !Number.isNaN(Date.parse(time[raw])) ? new Date(time[raw]).toISOString() : null;
    rows.push({ p, version: formatVersion(p), channel, publishedAt: at });
  }
  rows.sort((a, b) => compareVersions(b.p, a.p));
  const tags = doc['dist-tags'] && typeof doc['dist-tags'] === 'object' ? doc['dist-tags'] : {};
  return {
    distTags: { latest: canonicalVersion(tags.latest), rc: canonicalVersion(tags.rc) },
    versions: rows.map(({ p, ...v }) => v),
  };
}

export async function fetchNpmVersions({ fetchImpl = globalThis.fetch, timeoutMs = VERSIONS_TIMEOUT_MS, url = NPM_PACKUMENT_URL } = {}) {
  const res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`registry answered ${res.status}`);
  const body = await res.json().catch(() => null);
  return parseVersionList(body);
}

export function fakeVersionList(current, latest) {
  const vs = [...new Set([current, latest].map(canonicalVersion).filter(Boolean))];
  return parseVersionList({ 'dist-tags': { latest }, versions: Object.fromEntries(vs.map((v) => [v, {}])), time: {} });
}

export function annotateVersions(list, current) {
  const c = parseVersion(current);
  const l = parseVersion(list?.distTags?.latest);
  return (list?.versions || []).map((v) => {
    const p = parseVersion(v.version);
    const d = c ? compareVersions(p, c) : 1;
    return { ...v, relation: d === 0 ? 'current' : d < 0 ? 'older' : 'newer',
      belowLatest: !!(l && compareVersions(p, l) < 0), autoRestart: canAutoRestart(v.version) };
  });
}

export function findListedVersion(list, raw) {
  const v = canonicalVersion(raw);
  return v ? (list?.versions || []).find((x) => x.version === v) || null : null;
}

export function createVersionLister({ fetchList, now = Date.now, intervalMs = CHECK_INTERVAL_MS, failedRetryMs = FAILED_RETRY_MS } = {}) {
  let cache = null; let failedAt = 0; let inflight = null;
  function get({ force = false } = {}) {
    const t = now();
    if (!force && cache && t - cache.at < intervalMs) return Promise.resolve(cache.list);
    if (!force && failedAt && t - failedAt < failedRetryMs) return Promise.resolve(cache?.list ?? null);
    if (!inflight) {
      inflight = Promise.resolve().then(fetchList)
        .then((list) => { cache = { list, at: now() }; failedAt = 0; return list; },
          () => { failedAt = now(); return cache?.list ?? null; })
        .finally(() => { inflight = null; });
    }
    return inflight;
  }
  return { get, peek: () => cache?.list ?? null, clear() { cache = null; failedAt = 0; } };
}

export const CHANGELOG_FEED_URL = `${CHANGELOG_URL}index.json`;
export const CHANGELOG_RETRY_MS = 5 * 60_000;
const FEED_MAX_RELEASES = 200;
const FEED_MAX_SECTIONS = 30;
const capped = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

export function parseChangelogFeed(doc) {
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.releases)) throw new Error('changelog feed is malformed');
  const rows = [];
  for (const r of doc.releases) {
    const p = r && typeof r === 'object' ? parseVersion(r.version) : null;
    if (!p) continue;
    const version = formatVersion(p);
    const sections = (Array.isArray(r.sections) ? r.sections : [])
      .filter((s) => s && typeof s === 'object' && typeof s.title === 'string' && s.title)
      .slice(0, FEED_MAX_SECTIONS)
      .map((s) => ({ kicker: capped(s.kicker, 40), title: capped(s.title, 200) }));
    rows.push({ p, version,
      date: typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : '',
      sub: capped(r.sub, 400),
      url: typeof r.url === 'string' && r.url.length <= 200 && r.url.startsWith(CHANGELOG_URL) ? r.url : `${CHANGELOG_URL}${version}/`,
      sections });
  }
  rows.sort((a, b) => compareVersions(b.p, a.p));
  return rows.slice(0, FEED_MAX_RELEASES).map(({ p, ...r }) => r);
}

export async function fetchChangelogFeed({ fetchImpl = globalThis.fetch, timeoutMs = FETCH_TIMEOUT_MS, url = CHANGELOG_FEED_URL } = {}) {
  const res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`changelog feed answered ${res.status}`);
  return parseChangelogFeed(await res.json().catch(() => null));
}

export function changesBetween(releases, current, target) {
  const c = parseVersion(current); const t = parseVersion(target);
  const out = { state: 'unavailable', from: c ? formatVersion(c) : null, to: t ? formatVersion(t) : null, rollback: false, prerelease: !!t?.pre.length, targetListed: false, releases: [] };
  if (!c || !t) return out;
  if (compareVersions(t, c) <= 0) return { ...out, state: 'none', rollback: true };
  if (!Array.isArray(releases)) return out;
  const list = releases.filter((r) => {
    const p = parseVersion(r.version);
    if (!p || compareVersions(p, c) <= 0 || compareVersions(p, t) > 0) return false;
    return !p.pre.length || compareVersions(p, t) === 0;
  });
  return { ...out, state: list.length ? 'ok' : 'none', targetListed: list.some((r) => r.version === out.to), releases: list };
}
