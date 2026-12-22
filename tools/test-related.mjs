import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { INDEX_HTML } from '../src/core/read-index-html.mjs';
import { STYLE_CSS } from '../src/core/read-style-css.mjs';

const SCAN_DIRS = ['src', 'ui', 'bin', 'agents', 'tools', 'test', 'templates', 'plugins'];
const SKIP_DIRS = new Set(['node_modules', '.git', '.worca-cc-test', 'fixtures', 'snapshots']);
const CODE = /\.(mjs|cjs|js)$/;
export const FULL_SUITE = [/^package\.json$/, /^npm-shrinkwrap\.json$/, /^tools\/test(-run|-related)?\.mjs$/, /^test\/tiers\.json$/,
  /^test\/helpers\/no-real-claude\//, /^\.nvmrc$/];
const TEST_FILE = /^test\/[^/]+\.test\.mjs$/;
const COMMENT_GUARD = 'test/comments.test.mjs';

const posix = (p) => p.split(sep).join('/');
const ROOT_DIRS = new Set(['src', 'ui', 'test', 'tools', 'docs']);
const SHELL = new Set([STYLE_CSS, INDEX_HTML]);

function walk(root, dir, out) {
  let entries;
  try { entries = readdirSync(join(root, dir), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(root, rel, out); } else if (CODE.test(e.name)) out.push(rel);
  }
  return out;
}

const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bnew\s+URL\(\s*)(['"`])(\.{1,2}\/[^'"`]*)\1/g;
const PATH_LITERAL_RE = /(['"])((?:\.{1,2}\/)*(?:src|ui|bin|agents|tools|test|templates|plugins|docs)\/[^'"`\s$]*)\1/g;
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;{}(),])\/\/.*$/gm, '$1');
const JOIN_RE = /\b(?:join|resolve)\(([^()]*)\)/g;
const SEGMENT_RE = /(['"])([^'"\s$]+)\1/g;

export function referencesOf(root, file, src) {
  const out = new Set();
  const add = (abs, { dirs = true } = {}) => {
    const rel = posix(relative(root, abs)).replace(/\/$/, '');
    if (!rel || rel.startsWith('..')) return;
    let st;
    try { st = statSync(abs); } catch { if (SHELL.has(rel)) out.add(rel); return; }
    if (st.isDirectory() && (!dirs || ROOT_DIRS.has(rel))) return;
    out.add(rel);
  };
  const dir = dirname(join(root, file));
  src = stripComments(src);
  for (const m of src.matchAll(IMPORT_RE)) add(resolve(dir, m[2].split(/[?#]/)[0]));
  for (const m of src.matchAll(PATH_LITERAL_RE)) {
    const p = m[2].split(/[?#]/)[0];
    add(resolve(dir, p), { dirs: false });
    add(resolve(root, p.replace(/^(\.{1,2}\/)+/, '')), { dirs: false });
  }
  for (const m of src.matchAll(JOIN_RE)) {
    const segs = [...m[1].matchAll(SEGMENT_RE)].map((s) => s[2]);
    if (segs.length < 2) continue;
    const p = segs.join('/').replace(/^(\.{1,2}\/)+/, '');
    add(resolve(root, p));
  }
  return out;
}

export function buildGraph(root) {
  const files = SCAN_DIRS.flatMap((d) => walk(root, d, []));
  const byTarget = new Map();
  const dirRefs = [];
  for (const f of files) {
    let src;
    try { src = readFileSync(join(root, f), 'utf8'); } catch { continue; }
    for (const ref of referencesOf(root, f, src)) {
      if (ref === f) continue;
      let isDir = false;
      try { isDir = statSync(join(root, ref)).isDirectory(); } catch {}
      if (isDir) { if (ref !== '.' && ref !== '') dirRefs.push([ref, f]); continue; }
      if (!byTarget.has(ref)) byTarget.set(ref, new Set());
      byTarget.get(ref).add(f);
    }
  }
  const referrers = (target) => {
    const out = new Set(byTarget.get(target) || []);
    for (const [d, f] of dirRefs) if (target.startsWith(`${d}/`)) out.add(f);
    return out;
  };
  return { files, referrers };
}

function assembledFiles(root, changed) {
  let manifest = {};
  try { manifest = JSON.parse(readFileSync(join(root, 'ui/public/parts.json'), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return [['css', STYLE_CSS], ['html', INDEX_HTML]].filter(([kind]) => changed.some((c) =>
    c === 'ui/public/parts.json' || (manifest[kind] || []).some((rel) => c === `ui/public/${rel}`))).map(([, file]) => file);
}

export function relatedTests(root, changed, graph = buildGraph(root)) {
  const triggers = changed.filter((c) => FULL_SUITE.some((re) => re.test(c)));
  if (triggers.length) return { full: true, reason: `${triggers.join(', ')} changed`, triggers, tests: [] };
  const seen = new Set([...changed, ...assembledFiles(root, changed)]);
  const queue = [...seen];
  while (queue.length) {
    for (const r of graph.referrers(queue.pop())) if (!seen.has(r)) { seen.add(r); queue.push(r); }
  }
  if (changed.length) seen.add(COMMENT_GUARD);
  const tests = [...seen].filter((f) => TEST_FILE.test(f) && existsSync(join(root, f))).sort();
  return { full: false, tests };
}

export function changedFiles(root, base = 'HEAD') {
  const git = (args) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${(r.stderr || '').trim()}`);
    return r.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  };
  return [...new Set([...git(['diff', '--name-only', base]), ...git(['ls-files', '--others', '--exclude-standard'])])].sort();
}
