import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { lineCount } from '../split-by-feature/css.mjs';
import { codeLineCounts } from '../split-by-feature.mjs';

export function conflictShare(rows, key) {
  const total = rows.length; const conflicted = rows.filter((r) => r[key].conflict).length;
  return { conflicted, total, pct: total ? Math.round((conflicted / total) * 1000) / 10 : 0 };
}
export const fmtShare = (s) => `${s.conflicted}/${s.total} (${s.pct}%)`;

export function codeFiles(dir) {
  const files = [{ path: 'ui/server.mjs', text: readFileSync(join(dir, 'ui/server.mjs'), 'utf8') }];
  for (const top of ['ui/server', 'ui/routes']) {
    const from = join(dir, top);
    if (!existsSync(from)) continue;
    for (const f of readdirSync(from, { recursive: true }).map((n) => String(n).split('\\').join('/')).filter((n) => n.endsWith('.mjs')).sort()) {
      files.push({ path: `${top}/${f}`, text: readFileSync(join(from, f), 'utf8') });
    }
  }
  return files;
}

const DECL = /^(?:export\s+)?(?:async\s+)?(?:function\s*\*?\s*([A-Za-z_$][\w$]*)|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=)/gm;
const IDENT = /(?<![\w$.])[A-Za-z_$][\w$]*/g;
export function deadCode(files) {
  const counts = new Map();
  for (const f of files) for (const m of f.text.matchAll(IDENT)) counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
  const dead = [];
  for (const f of files) for (const m of f.text.matchAll(DECL)) { const n = m[1] ?? m[2]; if ((counts.get(n) ?? 0) <= 1) dead.push({ name: n, path: f.path }); }
  return dead.sort((a, b) => (a.path + a.name < b.path + b.name ? -1 : 1));
}

export function parityTimings(report) {
  const row = (t) => ({ dev: t.a, migrated: t.b, deltaPct: t.deltaPct, pass: t.pass });
  return { gated: report.timingGated, boot: row(report.timings.boot),
    pages: Object.fromEntries(Object.entries(report.timings.pages).map(([p, t]) => [p, row(t)])) };
}

const OWNED = /^ui\/(?:routes\/([a-z0-9-]+)\/(?!index\.mjs$)[a-z0-9-]+\.mjs|public\/([a-z0-9-]+)\/[a-z0-9-]+\.(?:css|html))$/;

export function featureNames(files) {
  const names = new Set();
  for (const [p, t] of files) {
    if (t === null) continue;
    const m = p.match(OWNED);
    if (m) names.add(m[1] ?? m[2]);
  }
  return [...names].sort();
}

export function movedByFeature(files, names) {
  const rows = [];
  for (const f of names) {
    const mine = [...files].filter(([p, t]) => { const m = t !== null && p.match(OWNED); return !!m && (m[1] ?? m[2]) === f; }).map(([p, t]) => ({ path: p, lines: lineCount(t) })).sort((a, b) => (a.path < b.path ? -1 : 1));
    if (mine.length) rows.push({ feature: f, files: mine, lines: mine.reduce((s, x) => s + x.lines, 0) });
  }
  return rows;
}

export function largestFiles(dir, n = 10, rel = 'ui') {
  return Object.entries(codeLineCounts(dir)).filter(([p]) => p.startsWith(`${rel}/`)).map(([path, lines]) => ({ path, lines }))
    .sort((a, b) => b.lines - a.lines || (a.path < b.path ? -1 : 1)).slice(0, n);
}
