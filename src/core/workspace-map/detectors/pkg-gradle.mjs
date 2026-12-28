import { posix } from 'node:path';
import { splitLines, lineIndex, blankComments, fact, memberForPath, aliasable, onePerKey, cleanUnresolved, isSampleManifest } from './lib/text.mjs';
import { loadToml, tomlSections, keyLine } from './lib/toml.mjs';
import { isTestPath } from '../files.mjs';

const CONFIGS = String.raw`(?:implementation|api|compileOnly|runtimeOnly|compile|runtime|testCompile|testRuntime|annotationProcessor|kapt|ksp|classpath|developmentOnly|[a-z][A-Za-z0-9]{0,40}(?:Implementation|Api|CompileOnly|RuntimeOnly|AnnotationProcessor))`;
const WRAP = String.raw`(?:(?:platform|enforcedPlatform|testFixtures)\s*\(\s*)?`;
const HEAD = String.raw`(?:\s*\(\s*|[ \t]*)`;
const RE = {
  coord: new RegExp(String.raw`\b${CONFIGS}${HEAD}${WRAP}(['"])([^'"\n]{3,300})\1`, 'g'),
  map: new RegExp(String.raw`\b${CONFIGS}${HEAD}group\s*[:=]\s*(['"])([^'"\n]{1,200})\1\s*,\s*name\s*[:=]\s*(['"])([^'"\n]{1,200})\3`, 'g'),
  project: new RegExp(String.raw`\b${CONFIGS}${HEAD}${WRAP}project\s*\(\s*(?:path\s*[:=]\s*)?(['"])(:?[^'"\n]{1,200})\1`, 'g'),
  rootName: /\brootProject\.name\s*=\s*(['"])([^'"\n]{1,200})\1/g,
  include: /^[ \t]*include\b[ \t]*/gm,
  includeArg: /(['"])(:?[^'"\n]{1,200})\1/g,
  group: /^[ \t]*(?:project\.)?group(?:[ \t]*=[ \t]*|[ \t]+)(['"])([^'"\n]{1,200})\1/gm,
  projectDir: /project\s*\(\s*(['"])(:?[^'"\n]{1,200})\1\s*\)\s*\.projectDir\s*=\s*(?:file\s*\(\s*|(?:new\s+)?File\s*\(\s*(?:settingsDir|rootDir)\s*,\s*)?(['"])([^'"\n]{1,300})\3/g,
  libsRef: /\blibs\.([A-Za-z][\w.]{0,200})/g,
  more: /[ \t]*,\s*(['"])([^'"\n]{3,300})\1/y,
};

const leaf = (p) => p.split(':').filter(Boolean).pop() || '';
const COORD_OK = /^[\w.-]+$/;
const accessor = (alias) => String(alias).replace(/[-_.]+/g, '.').toLowerCase();
const tailAt = (m, capture) => m.index + m[0].length - 1 - capture.length;

function includedBuild(files, rel) {
  if (!files.has('settings.gradle') && !files.has('settings.gradle.kts')) return false;
  if (/^buildSrc\//.test(rel)) return true;
  for (let d = posix.dirname(rel); d && d !== '.'; d = posix.dirname(d)) {
    if (files.has(`${d}/settings.gradle`) || files.has(`${d}/settings.gradle.kts`)) return true;
  }
  return false;
}

function detectToml({ rel, text }, ctx) {
  const lines = splitLines(text);
  const { data, error } = loadToml(text);
  if (!data) return { unresolved: cleanUnresolved(ctx.state, rel, [{ kind: 'pkg', raw: rel, file: rel, line: 1, reason: `toml parse error: ${error}` }]) };
  const sections = tomlSections(lines);
  const st = ctx.state;
  st.catalog ??= [];
  st.bundles ??= new Map();
  const libraries = data.libraries && typeof data.libraries === 'object' && !Array.isArray(data.libraries) ? data.libraries : {};
  for (const [alias, v] of Object.entries(libraries)) {
    let g = null; let a = null;
    if (typeof v === 'string') [g, a] = v.split(':');
    else if (v && typeof v.module === 'string') [g, a] = v.module.split(':');
    else if (v && typeof v.group === 'string' && typeof v.name === 'string') { g = v.group; a = v.name; }
    if (!g || !a || !COORD_OK.test(g) || !COORD_OK.test(a)) continue;
    st.catalog.push({ alias, key: `maven:${g}:${a}`, rel, lines, line: keyLine(lines, sections, ['libraries'], alias) || 1 });
  }
  const bundles = data.bundles && typeof data.bundles === 'object' && !Array.isArray(data.bundles) ? data.bundles : {};
  for (const [name, list] of Object.entries(bundles)) {
    if (Array.isArray(list)) st.bundles.set(`bundles.${accessor(name)}`, list.filter((x) => typeof x === 'string').map(accessor));
  }
  return { stack: isTestPath(rel) ? [] : ['java'] };
}

function detect(file, ctx) {
  if (file.rel.endsWith('.toml')) return detectToml(file, ctx);
  const { rel, text } = file;
  const lines = splitLines(text);
  const code = blankComments(text, { slash: true });
  const lineOf = lineIndex(code);
  const st = ctx.state;
  st.projectDeps ??= [];
  st.includes ??= [];
  st.projectDirs ??= {};
  st.libRefs ??= new Set();
  const facts = [];
  const unresolved = [];
  const test = isTestPath(rel);
  st.fileSet ??= new Set(ctx.files || []);
  const included = includedBuild(st.fileSet, rel);
  const isRoot = !rel.includes('/');
  const rootSettings = /^settings\.gradle(\.kts)?$/.test(rel);
  for (const m of test || included ? [] : code.matchAll(RE.rootName)) {
    if (!st.root || (rootSettings && !st.root.rootSettings)) st.root = { name: m[2], rel, line: lineOf(tailAt(m, m[2])), lines, rootSettings };
  }
  for (const m of test || included ? [] : code.matchAll(RE.group)) {
    if (!st.group || (isRoot && !st.group.root)) st.group = { value: m[2], root: isRoot };
  }
  if (!test && /(^|\/)settings\.gradle(\.kts)?$/.test(rel)) {
    let close = -1;
    for (const m of rootSettings ? code.matchAll(RE.include) : []) {
      const at = m.index + m[0].length;
      let base = at;
      let end;
      if (code[at] === '(') {
        if (close < at) close = code.indexOf(')', at);
        if (close === -1) break;
        if (close - at > 4000) continue;
        base = at + 1;
        end = close;
      } else {
        const nl = code.indexOf('\n', at);
        end = Math.min(nl === -1 ? code.length : nl, at + 2000);
      }
      for (const a of code.slice(base, end).matchAll(RE.includeArg)) st.includes.push({ path: a[2], rel, line: lineOf(base + a.index), lines });
    }
    for (const m of code.matchAll(RE.projectDir)) st.projectDirs[m[2].replace(/^:?/, ':')] = { dir: m[4], rel };
  }
  const coords = [];
  for (const m of code.matchAll(RE.coord)) {
    coords.push({ coord: m[2], at: tailAt(m, m[2]) });
    RE.more.lastIndex = m.index + m[0].length;
    for (let n = RE.more.exec(code); n; n = RE.more.exec(code)) coords.push({ coord: n[2], at: tailAt(n, n[2]) });
  }
  for (const { coord, at } of coords) {
    const parts = coord.split(':');
    if (parts.length < 2) continue;
    const [g, a] = parts;
    const line = lineOf(at);
    if (g.includes('$') || a.includes('$')) { unresolved.push({ kind: 'pkg', raw: coord, file: rel, line, reason: 'interpolated gradle coordinate' }); continue; }
    if (!COORD_OK.test(g) || !COORD_OK.test(a)) continue;
    facts.push(fact({ kind: 'pkg', dir: 'consumes', key: `maven:${g}:${a}`, rel, lines, line, needle: coord, confidence: 'exact' }));
  }
  for (const m of code.matchAll(RE.map)) {
    if (!COORD_OK.test(m[2]) || !COORD_OK.test(m[4])) continue;
    facts.push(fact({ kind: 'pkg', dir: 'consumes', key: `maven:${m[2]}:${m[4]}`, rel, lines, line: lineOf(tailAt(m, m[4])), needle: m[4], confidence: 'exact' }));
  }
  for (const m of code.matchAll(RE.project)) st.projectDeps.push({ path: m[2].replace(/^:?/, ':'), rel, line: lineOf(tailAt(m, m[2])), lines, needle: m[2] });
  for (const m of code.matchAll(RE.libsRef)) {
    const parts = m[1].toLowerCase().split('.').filter(Boolean);
    for (let i = 1; i <= parts.length; i += 1) st.libRefs.add(parts.slice(0, i).join('.'));
  }
  const stack = test ? [] : ['java'];
  if (stack.length && /org\.jetbrains\.kotlin|kotlin\s*\(\s*"jvm"\s*\)/.test(code)) stack.push('kotlin');
  return { facts: onePerKey(facts), unresolved: cleanUnresolved(st, rel, unresolved), stack };
}

function finish(ctx) {
  const st = ctx.state;
  const facts = [];
  const aliases = [];
  const group = st.group?.value;
  if (st.root) {
    if (aliasable(st.root.rel, st.root.name)) aliases.push({ value: st.root.name, source: 'gradle' });
    if (group) facts.push(fact({ kind: 'pkg', dir: 'provides', key: `maven:${group}:${st.root.name}`, rel: st.root.rel, lines: st.root.lines, line: st.root.line, needle: st.root.name, detail: 'Gradle root project', confidence: 'exact' }));
  }
  if (group) {
    for (const inc of st.includes || []) {
      const name = leaf(inc.path);
      const dir = st.projectDirs?.[inc.path.replace(/^:?/, ':')]?.dir ?? inc.path.split(':').filter(Boolean).join('/');
      if (!name || isSampleManifest(`${dir}/`)) continue;
      facts.push(fact({ kind: 'pkg', dir: 'provides', key: `maven:${group}:${name}`, rel: inc.rel, lines: inc.lines, line: inc.line, needle: inc.path, detail: 'Gradle subproject', confidence: 'exact' }));
    }
  }
  for (const d of st.projectDeps || []) {
    const remap = st.projectDirs?.[d.path];
    if (!remap) continue;
    const other = memberForPath(ctx, remap.rel, remap.dir);
    if (!other || other.key === ctx.member.key) continue;
    facts.push(fact({ kind: 'pkg', dir: 'consumes', key: `maven:${group || other.key}:${leaf(d.path)}`, rel: d.rel, lines: d.lines, line: d.line, needle: d.needle, detail: `project dependency (${remap.dir})`, target: other.key, confidence: 'exact' }));
  }
  const refs = st.libRefs || new Set();
  for (const [bundle, list] of st.bundles || []) if (refs.has(bundle)) for (const x of list) refs.add(x);
  for (const c of st.catalog || []) {
    const used = refs.has(accessor(c.alias));
    facts.push(fact({ kind: 'pkg', dir: 'consumes', key: c.key, rel: c.rel, lines: c.lines, line: c.line, needle: c.alias,
      detail: used ? 'version catalog' : 'version catalog (no build file references it)', confidence: used ? 'exact' : 'heuristic' }));
  }
  return { facts: onePerKey(facts), aliases };
}

export default Object.freeze({
  id: 'pkg-gradle',
  claims: (rel) => (/(^|\/)(settings|build)\.gradle(\.kts)?$/.test(rel) || /(^|\/)gradle\/libs\.versions\.toml$/.test(rel)) && !isSampleManifest(rel),
  detect,
  finish,
});
