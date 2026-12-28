import { matchesAny } from './glob.mjs';

const anyMatch = (path, globs) => Boolean(globs) && globs.length > 0 && matchesAny(path, globs);

const hits = (path, entry) => anyMatch(path, entry.when) && !anyMatch(path, entry.unless);

export function mapHits(paths, checks) {
  const ids = checks.filter((c) => paths.some((p) => hits(p, c))).map((c) => c.id);
  return { ids, paths: paths.filter((p) => checks.some((c) => hits(p, c))) };
}

export function notCoveredOf(paths, checks, areas) {
  return paths.filter((p) => {
    const area = areas.find((a) => anyMatch(p, a.paths))?.id ?? 'code';
    if (area === 'docs' || area === 'tests' || anyMatch(p, ['.github/**'])) return false;
    return !checks.some((c) => hits(p, c));
  });
}
