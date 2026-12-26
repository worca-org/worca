import { SKILL_LIMITS, SKILL_LINKS_AND_FOLDERS_MAX } from './inspect.mjs';

// Why: git archive reads a glob character here as a pattern: it would extract folders that the limits never counted.
export const PATH_SEGMENT_RE = /^(?![-:])[^\x00-\x1f\x7f*?[\]\\]+$/;
export const isRepoFolder = (p) => p.split('/').every((seg) => PATH_SEGMENT_RE.test(seg) && seg !== '.' && seg !== '..');

export function pickSkillFolder(paths, subdir) {
  const candidates = paths
    .filter((p) => p === 'SKILL.md' || p.endsWith('/SKILL.md'))
    .map((p) => p.slice(0, -'SKILL.md'.length).replace(/\/$/, ''))
    .sort();
  const offered = candidates.filter((p) => p === '' || isRepoFolder(p));
  const pick = subdir ?? (offered.includes('') ? '' : candidates.length === 1 && offered.length === 1 ? offered[0] : null);
  return { candidates, offered, pick: pick === null || !candidates.includes(pick) ? null : pick };
}

export function skillTreeProblems(rows) {
  const blobs = rows.filter((r) => r.type === 'blob');
  const bytes = blobs.reduce((n, r) => n + r.size, 0);
  let others = 0;
  let prev = '';
  for (const r of rows) {
    if (r.mode === '120000') others++;
    const dir = r.type === 'commit' ? `${r.path}/` : r.path.slice(0, r.path.lastIndexOf('/') + 1);
    let same = 0;
    for (let i = 0; i < dir.length && dir[i] === prev[i]; i++) if (dir[i] === '/') same = i + 1;
    for (let i = same; i < dir.length; i++) if (dir[i] === '/') others++;
    prev = dir;
  }
  const problems = [
    ...(blobs.length > SKILL_LIMITS.files ? [`more than ${SKILL_LIMITS.files} files`] : []),
    ...(others > SKILL_LINKS_AND_FOLDERS_MAX ? [`more than ${SKILL_LINKS_AND_FOLDERS_MAX} links and folders`] : []),
    ...(bytes > SKILL_LIMITS.totalBytes ? ['larger than 8 MB in total'] : []),
  ];
  return problems;
}
