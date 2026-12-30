export const SEVERITIES = ['critical', 'major', 'minor', 'suggestion'];
const LENSES = ['security', 'core', 'tests', 'design'];

export function lensesOf(issue) {
  const parts = String(issue?.lens ?? '').split('+').map((p) => p.trim().toLowerCase()).filter(Boolean);
  return parts.length ? [...new Set(parts)] : ['core'];
}

export function countLenses({ issues, reviewers, areas = [] }) {
  const lenses = {};
  const entry = (lens) => { lenses[lens] ??= { applies: false, counts: { critical: 0, major: 0, minor: 0, suggestion: 0 } }; return lenses[lens]; };
  for (const lens of LENSES) entry(lens).applies = reviewers?.[lens]?.needed !== false;
  for (const lens of areas) entry(lens).applies = true;
  for (const i of issues) {
    for (const name of lensesOf(i)) {
      const l = entry(name);
      l.applies = true;
      if (i.severity in l.counts) l.counts[i.severity] += 1;
    }
  }
  return lenses;
}
