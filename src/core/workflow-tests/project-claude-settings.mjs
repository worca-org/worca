import { createHash, randomBytes } from 'node:crypto';
import { lstat, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { parseDocument, stringify } from 'yaml';
import { isAskpassKey, isTryStrippedKey } from './try-guard-env.mjs';
import { updateRunManifest } from '../run-manifest.mjs';
import { readRegularBytes, readRegularText } from '../regular-file.mjs';

export const PROJECT_SETTINGS_FILES = Object.freeze(['.claude/settings.json', '.claude/settings.local.json']);
export const STRIPPED_SETTINGS_KEYS = Object.freeze(['hooks', 'enabledPlugins', 'extraKnownMarketplaces']);
export const PLUGINS_OFF_STAGE = 'Switching off the project\'s hooks and plugins';

const TRY_GUARD_ENV_KEYS = new Set(['PATH', 'GIT_SSH_COMMAND', 'GH_CONFIG_DIR', 'GLAB_CONFIG_DIR', 'AZURE_CONFIG_DIR', 'GIT_TERMINAL_PROMPT',
  'GCM_INTERACTIVE', 'WSLENV', 'NODE_OPTIONS', 'NODE_PATH']);
export const isTryGuardEnvKey = (k) => {
  const u = String(k).toUpperCase();
  return TRY_GUARD_ENV_KEYS.has(u) || u.startsWith('LD_') || u.startsWith('DYLD_') || u.startsWith('GIT_CONFIG') || u.startsWith('WORCA_') || isTryStrippedKey(k)
    || isAskpassKey(k);
};

export function strippedSettingsText(text) {
  const r = settingsStrip(text);
  return r ? r.text : null;
}

function settingsStrip(text) {
  const raw = String(text ?? '');
  const body = raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw;
  let s;
  try { s = JSON.parse(body); } catch { return null; }
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  const out = { ...s };
  let changed = false;
  let envKeys = [];
  for (const k of STRIPPED_SETTINGS_KEYS) if (Object.hasOwn(out, k)) { delete out[k]; changed = true; }
  if (out.env && typeof out.env === 'object' && !Array.isArray(out.env)) {
    envKeys = Object.keys(out.env).filter((k) => isTryGuardEnvKey(k));
    if (envKeys.length) { out.env = Object.fromEntries(Object.entries(out.env).filter(([k]) => !isTryGuardEnvKey(k))); changed = true; }
  }
  return changed ? { text: `${JSON.stringify(out, null, 2)}\n`, envKeys } : null;
}

const CLI_FRONTMATTER_RE = /^---\s*\n([\s\S]*?)---\s*\n?/d;
const CLI_QUOTE_RE = /[{}[\]*&#!|>%@`]|: /;
const HOOKS_KEY_RE = /^(?:hooks|"hooks"|'hooks')[ \t]*:(?=\s|$)/;
const bare = (l) => l.replace(/\r?\n$/, '');

function cliFrontmatter(text) {
  const raw = String(text ?? '');
  const bom = raw.charCodeAt(0) === 0xFEFF ? raw[0] : '';
  const e = raw.slice(bom.length);
  if (e.indexOf('---', 3) < 0) return null;
  const m = CLI_FRONTMATTER_RE.exec(e);
  if (!m) return null;
  const [start, end] = m.indices[1];
  return { bom, head: e.slice(0, start), fm: e.slice(start, end), tail: e.slice(end) };
}

function yamlReading(src, { merge = true } = {}) {
  try {
    const doc = parseDocument(src.replace(/\r(?!\n)/g, '\n'), { merge, uniqueKeys: false });
    if (doc.errors.length) return { ok: false };
    return { ok: true, value: doc.toJS({ maxAliasCount: 1000 }) };
  } catch { return { ok: false }; }
}

function cliQuotedText(fm) {
  return fm.split('\n').map((s) => {
    const h = s.match(/^([a-zA-Z_-]+):\s+(\S.*)$/);
    if (!h) return s;
    const [, k, w] = h;
    if ((w.startsWith('"') && w.endsWith('"')) || (w.startsWith('\'') && w.endsWith('\''))) return s;
    if (w.startsWith('[') && w.endsWith(']')) { const r = yamlReading(w); if (r.ok && Array.isArray(r.value)) return s; }
    return CLI_QUOTE_RE.test(w) ? `${k}: "${w.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"` : s;
  }).join('\n').replace(/^\t+/gm, (t) => '  '.repeat(t.length));
}

const isMapping = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
function readings(fm) {
  const all = [fm, cliQuotedText(fm)].map((src) => ({ src, r: yamlReading(src) })).filter((x) => x.r.ok);
  const maps = all.filter((x) => isMapping(x.r.value));
  let mapping = null;
  if (maps.length) {
    const plain = yamlReading(maps[0].src, { merge: false });
    if (plain.ok && isMapping(plain.value)) { const { '<<': _merge, ...rest } = plain.value; mapping = rest; }
  }
  return { parses: all.length > 0, hooks: maps.some((x) => Object.hasOwn(x.r.value, 'hooks')), mapping };
}

function closedOnItsLine(v) {
  let depth = 0;
  let quote = null;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (quote) {
      if (quote === '"' && c === '\\') { i++; continue; }
      if (c === quote) { if (quote === '\'' && v[i + 1] === '\'') { i++; continue; } quote = null; }
      continue;
    }
    if (c === '#' && (i === 0 || /\s/.test(v[i - 1]))) break;
    if (c === '"' || c === '\'') quote = c;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
  }
  return !quote && depth === 0;
}

function lineStripped(fm) {
  const lines = fm.match(/[^\n]*\n|[^\n]+$/g) || [];
  const drop = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (!HOOKS_KEY_RE.test(bare(lines[i]))) continue;
    let last = i;
    for (let j = i + 1; j < lines.length; j++) {
      const b = bare(lines[j]);
      if (!b.trim()) continue;
      if (!/^[ \t]/.test(b)) break;
      last = j;
    }
    const value = bare(lines[i]).replace(HOOKS_KEY_RE, '').trim().replace(/^&\S+\s*/, '');
    if (/^[{["']/.test(value) && (last > i || !closedOnItsLine(value))) return null;
    for (let j = i; j <= last; j++) drop.add(j);
    i = last;
  }
  if (!drop.size) return null;
  const block = lines.filter((_, j) => drop.has(j)).map(bare).join('\n');
  const rest = lines.filter((_, j) => !drop.has(j)).map(bare).join('\n');
  for (const m of block.matchAll(/(?:^|[\s[{,:])&([^\s,[\]{}]+)/g)) if (rest.includes(`*${m[1]}`)) return null;
  return lines.filter((_, j) => !drop.has(j)).join('');
}

function rewrittenFrontmatter(mapping, fm) {
  const { hooks: _hooks, ...rest } = mapping;
  const y = Object.keys(rest).length ? stringify(rest, { lineWidth: 0 }) : '';
  return fm.includes('\r\n') ? y.replace(/\n/g, '\r\n') : y;
}

export function strippedFrontmatterText(text, { rewrite = true } = {}) {
  const f = cliFrontmatter(text);
  if (!f) return null;
  const at = (fm) => f.bom + f.head + fm + f.tail;
  const before = readings(f.fm);
  if (before.parses && !before.hooks) return null;
  const ls = lineStripped(f.fm);
  if (!before.parses) {
    if (ls !== null && !readings(ls).parses) return { text: at(ls), unsafe: true };
    return ls !== null || /hooks/i.test(f.fm) ? { text: at(''), unsafe: true } : null;
  }
  if (ls !== null) {
    const after = readings(ls);
    if (after.parses && !after.hooks) return { text: at(ls) };
  }
  if (rewrite && before.mapping) {
    const fm = rewrittenFrontmatter(before.mapping, f.fm);
    const check = readings(fm);
    if (check.parses && !check.hooks) return { text: at(fm) };
  }
  return { text: at(ls ?? ''), unsafe: true };
}

function cliKeepsHooks(text) {
  const f = cliFrontmatter(text);
  if (!f) return false;
  const r = readings(f.fm);
  return r.hooks || (!r.parses && f.fm.split('\n').some((l) => HOOKS_KEY_RE.test(bare(l))));
}

function strippedFrontmatterBytes(buf) {
  const view = buf.toString('utf8');
  if (Buffer.from(view, 'utf8').equals(buf)) {
    const r = strippedFrontmatterText(view);
    return r && { bytes: Buffer.from(r.text, 'utf8'), unsafe: !!r.unsafe };
  }
  const bom = buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF ? 3 : 0;
  const r = strippedFrontmatterText(buf.subarray(bom).toString('latin1'), { rewrite: false });
  const out = r ? Buffer.concat([buf.subarray(0, bom), Buffer.from(r.text, 'latin1')]) : buf;
  if (!cliKeepsHooks(out.toString('utf8'))) return r && { bytes: out, unsafe: true };
  const lossy = strippedFrontmatterText(view);
  return lossy && { bytes: Buffer.from(lossy.text, 'utf8'), unsafe: true };
}

const isSkillFile = (n) => /^skill\.md$/i.test(n);
const FRONTMATTER_TREES = Object.freeze([['skills', isSkillFile], ['agents', (n) => /\.md$/i.test(n)],
  ['commands', (n) => /\.md$/i.test(n)]]);
const abs = (dir, rel) => join(dir, ...rel.split('/'));
// Why: A folder too deep to search must be named: passed over in silence, its hooks could run and nobody would know.
const WALK_DEPTH_MAX = 32;
const NESTED_SKIP = new Set(['node_modules', '.git']);
export const WALK_DIRS_MAX = 20000;
let walkDirsMaxDefault = WALK_DIRS_MAX;
export const _testing = { walkDirsMax(n) { walkDirsMaxDefault = n; }, reset() { walkDirsMaxDefault = WALK_DIRS_MAX; } };

async function replaceFile(file, data) {
  const tmp = `${file}.worca-${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, data, { encoding: 'utf8', flag: 'wx' });
  try { await rename(tmp, file); } catch (e) { await rm(tmp, { force: true }).catch(() => {}); throw e; }
}

async function walkTree(dir, rel, match, found, links, deep, depth = 0) {
  if (depth > WALK_DEPTH_MAX) { deep.push(rel); return; }
  let names;
  try { names = (await readdir(abs(dir, rel))).sort(); } catch { return; }
  for (const name of names) {
    const r = `${rel}/${name}`;
    let st;
    try { st = await lstat(abs(dir, r)); } catch { continue; }
    if (st.isSymbolicLink()) links.push(r);
    else if (st.isDirectory()) await walkTree(dir, r, match, found, links, deep, depth + 1);
    else if (st.isFile() && match(name)) found.push(r);
  }
}

async function nestedClaudeDirs(dir, rel, out, depth = 0) {
  if (depth > WALK_DEPTH_MAX) { out.deep.push(rel); return; }
  if (out.visited >= out.max) { out.capped = true; return; }
  out.visited++;
  let entries;
  try { entries = (await readdir(rel ? abs(dir, rel) : dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); } catch { return; }
  for (const e of entries) {
    if (out.capped) return;
    if (NESTED_SKIP.has(e.name)) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (out.ignored.has(r)) continue;
    if (e.name === '.claude') {
      if (!rel) continue;
      if (e.isSymbolicLink()) out.links.push(r);
      else if (e.isDirectory()) out.dirs.push(r);
      continue;
    }
    if (e.isDirectory() && !e.isSymbolicLink()) await nestedClaudeDirs(dir, r, out, depth + 1);
  }
}

async function stripFrontmatterTrees(checkoutDir, claudeRel, out) {
  for (const [name, match] of FRONTMATTER_TREES) await stripTree(checkoutDir, `${claudeRel}/${name}`, match, out);
}

async function stripTree(dir, tree, match, { changed, links, unparsed }, wrote = null) {
  let tst = null;
  try { tst = await lstat(abs(dir, tree)); } catch { return; }
  if (tst.isSymbolicLink()) { await rm(abs(dir, tree), { force: true }); links.push(tree); return; }
  if (!tst.isDirectory()) return;
  const found = [];
  const treeLinks = [];
  const deep = [];
  await walkTree(dir, tree, match, found, treeLinks, deep);
  for (const l of treeLinks) { await rm(abs(dir, l), { force: true }); links.push(l); }
  for (const rel of found) {
    const r = strippedFrontmatterBytes(await readRegularBytes(abs(dir, rel)));
    if (r === null) continue;
    await replaceFile(abs(dir, rel), r.bytes);
    changed.push(rel);
    if (r.unsafe) unparsed.push(rel);
    if (wrote) wrote.set(rel, createHash('sha256').update(r.bytes).digest('hex'));
  }
  unparsed.push(...deep);
}

export async function stripMountedSkillHooks(rc, { warn, runRoot = null }) {
  const out = { changed: [], links: [], unparsed: [] };
  const dir = rc && rc.skillMountDir;
  if (!dir) return out;
  const records = Object.values(rc.injectedPaths || {}).flat().filter((r) => r && r.kind === 'skill' && typeof r.path === 'string');
  try {
    for (const name of rc.injectedSkillNames || []) {
      const wrote = new Map();
      await stripTree(dir, name, isSkillFile, out, wrote);
      const rec = records.find((r) => r.path.split(/[\\/]/).pop() === name);
      if (rec && wrote.size) rec.worcaWrote = Object.fromEntries([...wrote].map(([rel, h]) => [rel.slice(name.length + 1), h]));
    }
    if (runRoot && out.changed.length) await updateRunManifest(runRoot, { injectedPaths: rc.injectedPaths });
  } catch (e) {
    throw Object.assign(new Error(`Worca could not switch off the hooks of the skills it mounted for this try: ${e && e.message ? e.message : e}`),
      { code: 'TRY_PLUGINS_OFF_FAILED' });
  }
  const skill = (p) => p.split('/')[0];
  for (const p of out.unparsed) await warn(`Worca could not be sure it removed every hook from the skill ${skill(p)} it mounted, so a hook in it may still run in this try.`);
  for (const p of out.links) await warn(`The skill ${p} Worca mounted is a link, so Worca left it out of this try.`);
  return out;
}

export async function stripSetSkillHooks(layer, { warn }) {
  const out = { changed: [], links: [], unparsed: [] };
  const base = layer && typeof layer.base === 'string' ? layer.base : null;
  const plugins = base && Array.isArray(layer.pluginDirs) ? layer.pluginDirs.filter((d) => typeof d === 'string' && dirname(d) === base) : [];
  try {
    for (const d of plugins) await stripTree(base, `${basename(d)}/skills`, isSkillFile, out);
  } catch (e) {
    throw Object.assign(new Error(`Worca could not switch off the hooks of the skills from your sets for this try: ${e && e.message ? e.message : e}`),
      { code: 'TRY_PLUGINS_OFF_FAILED' });
  }
  const named = (p) => { const [plugin, , skill] = p.split('/'); return skill ? `${plugin}:${skill}` : plugin; };
  for (const p of out.unparsed) await warn(`Worca could not be sure it removed every hook from the set skill ${named(p)}, so a hook in it may still run in this try.`);
  for (const p of out.links) await warn(`The set skill ${named(p)} Worca copied is a link, so Worca left it out of this try.`);
  return out;
}

export async function stripProjectClaudeSettings(checkoutDir, { git = null, walkDirsMax = walkDirsMaxDefault } = {}) {
  const out = { changed: [], links: [], unparsed: [] };
  const { changed, links, unparsed } = out;
  const envKeys = [];
  let st = null;
  try { st = await lstat(join(checkoutDir, '.claude')); } catch {}
  if (st && st.isSymbolicLink()) {
    await rm(join(checkoutDir, '.claude'), { force: true });
    links.push('.claude');
  } else if (st && st.isDirectory()) {
    for (const rel of PROJECT_SETTINGS_FILES) {
      const file = abs(checkoutDir, rel);
      let fst = null;
      try { fst = await lstat(file); } catch { continue; }
      if (fst.isSymbolicLink()) { await rm(file, { force: true }); links.push(rel); continue; }
      if (!fst.isFile()) continue;
      const next = settingsStrip(await readRegularText(file));
      if (next === null) continue;
      await replaceFile(file, next.text);
      changed.push(rel);
      if (next.envKeys.length) envKeys.push({ file: rel, keys: next.envKeys });
    }
    await stripFrontmatterTrees(checkoutDir, '.claude', out);
  }
  const nested = { dirs: [], links: [], deep: [], ignored: await ignoredFolders(git), visited: 0, max: walkDirsMax, capped: false };
  await nestedClaudeDirs(checkoutDir, '', nested);
  for (const l of nested.links) { await rm(abs(checkoutDir, l), { force: true }); links.push(l); }
  for (const d of nested.dirs) await stripFrontmatterTrees(checkoutDir, d, out);
  unparsed.push(...nested.deep);
  return { changed, links, ...(unparsed.length ? { unparsed } : {}), ...(envKeys.length ? { envKeys } : {}),
    ...(nested.capped ? { walkCapped: nested.visited } : {}) };
}

async function ignoredFolders(git) {
  if (typeof git !== 'function') return new Set();
  let r;
  try { r = await git(['-c', 'core.quotePath=false', 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']); } catch { return new Set(); }
  if (!r || !r.ok || typeof r.stdout !== 'string') return new Set();
  return new Set(r.stdout.split('\0').filter((p) => p.endsWith('/')).map((p) => p.slice(0, -1)));
}
