const SEMVER = /^(v?)(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.+-]*)?$/;
const VERSION_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function nextMinor(tag) {
  const m = SEMVER.exec(String(tag || '').trim());
  if (!m) return null;
  return `${m[1]}${m[2]}.${Number(m[3]) + 1}.0`;
}

export function suggestReleaseVersion({ lastTag = null, packageVersion = null } = {}) {
  const fromTag = nextMinor(lastTag);
  if (fromTag) return { version: fromTag, from: 'tag' };
  const p = String(packageVersion || '').trim();
  if (SEMVER.test(p)) return { version: p.startsWith('v') ? p : `v${p}`, from: 'package' };
  return { version: null, from: null };
}

export function isReleaseVersion(v) {
  return typeof v === 'string' && v.length <= 64 && VERSION_RE.test(v);
}

export function parseReleaseChoice(x) {
  if (x === undefined || x === null) return { value: null };
  const v = x && typeof x === 'object' && typeof x.version === 'string' ? x.version.trim() : null;
  if (!isReleaseVersion(v)) return { error: 'release.version must look like v1.12.0' };
  return { value: { version: v } };
}
