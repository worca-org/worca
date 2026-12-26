import { readdirSync, statSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { join, resolve, dirname, basename, isAbsolute, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { parse as parseYaml, parseDocument, visit, isAlias, isScalar, Scalar } from 'yaml';
import { FRONTMATTER_RE } from '../frontmatter.mjs';
import { realOrNullSync } from '../fs-scope.mjs';
import { hasTokenShape } from '../mcp-secrets.mjs';
import { SKILL_NAME_RE, SKILL_NAME_MAX, RESERVED_SKILL_NAMES } from './ids.mjs';
import { SKILL_HOOKS_TEXT } from './texts.mjs';

export const SKILL_LIMITS = { files: 300, fileBytes: 1048576, totalBytes: 8388608 };
export const SKILL_LINKS_AND_FOLDERS_MAX = 1000;

export function skillNameProblem(name) {
  if (typeof name !== 'string') return `name must be text, not ${name === null ? 'null' : Array.isArray(name) ? 'a list' : typeof name}`;
  if (name.length > SKILL_NAME_MAX || !SKILL_NAME_RE.test(name)) {
    return `name "${clip(name)}": use lowercase letters, digits and single hyphens (at most ${SKILL_NAME_MAX} characters)`;
  }
  return RESERVED_SKILL_NAMES.includes(name) ? `name "${name}" is reserved` : null;
}
export function isValidSkillFolderName(name) { return skillNameProblem(name) === null; }

const FENCED_SHELL_RE = /```![\s\S]*?```/g;
const INLINE_SHELL_RE = /(?<=^|\s)!`[^`]+`/gm;
const PLUGIN_ROOT_RE = /\$\{CLAUDE_PLUGIN_(?:ROOT|DATA)\}/;
const EXPANSION_RE = /\$\{([^}\s]{0,64})/g;
const KNOWN_SUBSTITUTIONS = new Set(['CLAUDE_SKILL_DIR', 'CLAUDE_SESSION_ID', 'CLAUDE_PLUGIN_ROOT', 'CLAUDE_PLUGIN_DATA']);

const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const unquote = (v) => (v.length >= 2 && /^(["']).*\1$/s.test(v) ? v.slice(1, -1) : v);
const clip = (s) => (s.length > 120 ? `${s.slice(0, 119)}…` : s);

function fmField(yaml, key) {
  const lines = yaml.split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith(key) && /^[ \t]*:/.test(l.slice(key.length)));
  if (at < 0) return null;
  const head = lines[at].slice(lines[at].indexOf(':') + 1).trim();
  const body = [];
  for (const l of lines.slice(at + 1)) {
    if (l.trim() && !/^[ \t]/.test(l)) break;
    body.push(l.trim());
  }
  while (body.length && !body[body.length - 1]) body.pop();
  if (/^[>|][+-]?$/.test(head)) return head[0] === '|' ? body.join('\n') : body.filter(Boolean).join(' ');
  const items = body.filter(Boolean);
  if (!head && items.length && items.every((l) => l.startsWith('- '))) return items.map((l) => unquote(l.slice(2).trim())).join(', ');
  return unquote([head, ...items].filter(Boolean).join(' '));
}

// Why: Read other than Claude Code reads it, a hooks or shell key could run with no consent badge.
const CLI_FRONTMATTER_RE = /^---\s*\n([\s\S]*?)---\s*\n?/;
const FRONTMATTER_PARSE_MAX = 16384;
const YAML_OPTIONS = { logLevel: 'error', merge: false, uniqueKeys: false, resolveKnownTags: false };
const MERGE_DEPTH_MAX = 64;
const CLI_NAME_MAX = 256;
const CLI_KEYS = new Set(['name', 'hooks', 'shell']);

function bunObject(doc) {
  const done = new Map();
  const read = (map, depth) => {
    if (done.has(map)) return done.get(map);
    if (depth > MERGE_DEPTH_MAX) throw new Error('merge chain too deep');
    const own = Object.create(null);
    const sources = [];
    for (const [k, v] of map) {
      if (k === '<<') { sources.push(...(Array.isArray(v) ? v : [v]).filter((s) => s instanceof Map)); continue; }
      const key = String(k);
      if (Object.hasOwn(own, key) && CLI_KEYS.has(key)) throw new Error(`two keys read as ${key}`);
      own[key] = v;
    }
    for (const s of sources) {
      const merged = read(s, depth + 1);
      for (const key of Object.keys(merged)) if (!Object.hasOwn(own, key)) own[key] = merged[key];
    }
    done.set(map, own);
    return own;
  };
  return read(doc, 0);
}

function bunRead(src) {
  const doc = parseDocument(src.replace(/\r(?!\n)/g, '\n'), YAML_OPTIONS);
  let broken = doc.errors.length > 0;
  const anchored = new Map();
  const target = new Map();
  visit(doc, (_, node) => {
    if (isAlias(node)) target.set(node, anchored.get(node.source));
    else if (node?.anchor) anchored.set(node.anchor, node);
  });
  visit(doc, {
    Map(_, map) {
      let merges = 0;
      for (const { key } of map.items) {
        const k = isAlias(key) ? target.get(key) : key;
        if (isScalar(k) && k.value === '<<' && ++merges > 1) throw new Error('two merge keys in one map');
      }
    },
    Scalar(_, s) {
      if (s.type === 'QUOTE_DOUBLE' && typeof s.value === 'string' && !s.value.isWellFormed()) broken = true;
    },
    Alias(_, a) {
      if (target.get(a)) return undefined;
      broken = true;
      return new Scalar(null);
    },
  });
  let js;
  try { js = doc.toJS({ mapAsMap: true }); } catch { return { obj: null, broken: true }; }
  return { obj: js instanceof Map ? bunObject(js) : {}, broken };
}
const CLI_RETRY_SYNTAX_RE = /[{}[\]*&#!|>%@`]|: /;
const CLI_RETRY_LINE_RE = /^([a-zA-Z_-]+):\s+(\S.*)$/;
function cliRetryText(y) {
  return y.split('\n').map((line) => {
    const m = CLI_RETRY_LINE_RE.exec(line);
    if (!m) return line;
    const [, key, value] = m;
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) return line;
    if (value.startsWith('[') && value.endsWith(']')) {
      // Why: This parse throws on a value like [a] [b]: uncaught, a skill Claude Code can read is refused.
      try { if (Array.isArray(parseYaml(value, YAML_OPTIONS))) return line; } catch {}
    }
    return CLI_RETRY_SYNTAX_RE.test(value) ? `${key}: "${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"` : line;
  }).join('\n').replace(/^\t+/gm, (tabs) => '  '.repeat(tabs.length));
}

function cliFrontmatter(text) {
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const m = t.indexOf('---', 3) < 0 ? null : CLI_FRONTMATTER_RE.exec(t);
  if (!m) return { main: {}, other: null };
  if (m[1].length > FRONTMATTER_PARSE_MAX) return null;
  try {
    const first = bunRead(m[1]);
    const retried = cliRetryText(m[1]);
    const retry = retried === m[1] ? first : bunRead(retried);
    const [main, other] = first.broken ? [retry, first] : [first, retry];
    if (main.broken || main.obj === null || (first.broken && first.obj === null)) return null;
    return { main: main.obj, other: other === main ? null : other.obj };
  } catch {
    return null;
  }
}

export function skillMdFields(text) { return frontmatterOf(text)?.fields ?? null; }

const cliName = (o) => (o?.name == null || String(o.name).length > CLI_NAME_MAX ? null : String(o.name));

const retryQuoted = (y, name) => CLI_RETRY_SYNTAX_RE.test(name)
  && y.split('\n').some((line) => { const m = CLI_RETRY_LINE_RE.exec(line); return m !== null && m[1] === 'name' && m[2] === name; });

function frontmatterOf(text) {
  const m = typeof text === 'string' ? FRONTMATTER_RE.exec(text) : null;
  if (!m) return null;
  const y = m[1];
  const cli = cliFrontmatter(text);
  const alt = cli?.other ? cliName(cli.other) : null;
  const unknown = cli === null || (alt !== null && alt !== cliName(cli.main) && !retryQuoted(y, alt));
  const declares = (key) => unknown || Object.hasOwn(cli.main, key) || (cli.other !== null && Object.hasOwn(cli.other, key))
    || fmField(y, key) !== null;
  return { unknown, fields: {
    name: unknown ? fmField(y, 'name') : cliName(cli.main),
    description: fmField(y, 'description') ?? '',
    whenToUse: fmField(y, 'when_to_use') || null,
    allowedTools: fmField(y, 'allowed-tools'),
    hooks: declares('hooks'),
    shell: declares('shell'),
    disableModelInvocation: /^true$/i.test(fmField(y, 'disable-model-invocation') ?? ''),
  } };
}

export function readSkillMd(absDir) {
  try {
    const file = join(absDir, 'SKILL.md');
    const st = lstatSync(file);
    // Why: Reading a SKILL.md that is a FIFO or a link to /dev/zero would block the server.
    if (!st.isFile() || st.size > SKILL_LIMITS.fileBytes) return null;
    return skillMdFields(readFileSync(file, 'utf8'));
  } catch { return null; }
}

export function skillHash(files) {
  const h = createHash('sha256');
  for (const f of [...files].sort(byPath)) h.update(`${f.path}\0${f.mode & 0o111 ? 1 : 0}\0${f.sha256}\n`);
  return h.digest('hex');
}

function escapes(root, linkPath) {
  let target;
  try { target = readlinkSync(linkPath); } catch { return true; }
  const abs = isAbsolute(target) ? resolve(target) : resolve(dirname(linkPath), target);
  return abs !== root && !abs.startsWith(root + sep);
}

function walk(root) {
  const records = [];
  const problems = [];
  const findings = [];
  let total = 0;
  let others = 0;
  let stop = false;
  const unreadable = (rel, e) => problems.push(`${rel}: cannot be read (${e?.code ?? 'error'})`);
  const add = (abs, rel, st) => {
    const rec = { path: rel, bytes: st.size, mode: st.mode & 0o111, sha256: '', text: null };
    records.push(rec);
    total += st.size;
    if (records.length > SKILL_LIMITS.files) { problems.push(`more than ${SKILL_LIMITS.files} files`); stop = true; return; }
    if (st.size > SKILL_LIMITS.fileBytes) { problems.push(`${rel}: larger than 1 MB`); return; }
    if (total > SKILL_LIMITS.totalBytes) return;
    let buf;
    try { buf = readFileSync(abs); } catch (e) { unreadable(rel, e); return; }
    rec.sha256 = sha256(buf);
    if (!buf.subarray(0, 8000).includes(0)) rec.text = buf.toString('utf8');
  };
  const visit = (dir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch (e) {
      unreadable(dir === root ? 'the skill folder' : `${dir.slice(root.length + 1).split(sep).join('/')}/`, e);
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (stop) return;
      if (e.name === '.git') continue;
      if ((e.isSymbolicLink() || e.isDirectory()) && ++others > SKILL_LINKS_AND_FOLDERS_MAX) {
        problems.push(`more than ${SKILL_LINKS_AND_FOLDERS_MAX} links and folders`);
        stop = true;
        return;
      }
      const abs = join(dir, e.name);
      const rel = abs.slice(root.length + 1).split(sep).join('/');
      if (e.isSymbolicLink()) {
        const flag = (text) => { problems.push(`${rel}: ${text}`); findings.push({ path: rel, kind: 'symlink', text }); };
        const real = realOrNullSync(abs);
        if (real === null) { flag(escapes(root, abs) ? 'symlink pointing outside the skill folder' : 'broken symlink'); continue; }
        if (real !== root && !real.startsWith(root + sep)) { flag('symlink pointing outside the skill folder'); continue; }
        let st;
        try { st = statSync(real); } catch (err) { unreadable(rel, err); continue; }
        if (!st.isFile()) { flag(st.isDirectory() ? 'symlink to a folder' : 'symlink to something that is not a file'); continue; }
        findings.push({ path: rel, kind: 'symlink', text: 'symlink inside the skill folder (imported as a copy)' });
        add(real, rel, st);
      } else if (e.isDirectory()) {
        if (e.name === '.claude-plugin') {
          const text = 'a skill cannot ship a .claude-plugin folder';
          problems.push(`${rel}/: ${text}`);
          findings.push({ path: `${rel}/`, kind: 'plugin-manifest', text });
          continue;
        }
        visit(abs);
      } else if (e.isFile()) {
        let st;
        try { st = statSync(abs); } catch (err) { unreadable(rel, err); continue; }
        add(abs, rel, st);
      }
    }
  };
  visit(root);
  if (total > SKILL_LIMITS.totalBytes) problems.push('larger than 8 MB in total');
  records.sort(byPath);
  return { records, problems, findings, total };
}

function shellBlocksOf(text) {
  const fenced = text.match(FENCED_SHELL_RE) || [];
  const inline = text.replace(FENCED_SHELL_RE, '').match(INLINE_SHELL_RE) || [];
  return [
    ...fenced.map((b) => clip(b.slice(4, -3).trim().split('\n')[0].trim())),
    ...inline.map((b) => clip(b.slice(2, -1).trim())),
  ];
}

const FINDINGS_PER_KIND = 50;
function capFindings(findings) {
  const count = Object.create(null);
  const more = Object.create(null);
  const out = [];
  for (const f of findings) {
    const n = (count[f.kind] = (count[f.kind] ?? 0) + 1);
    if (n <= FINDINGS_PER_KIND) out.push(f);
    else if (n === FINDINGS_PER_KIND + 1) out.push((more[f.kind] = { path: f.path, kind: f.kind, text: '' }));
  }
  for (const kind of Object.keys(more)) more[kind].text = `… and ${count[kind] - FINDINGS_PER_KIND} more`;
  return out;
}

function inspect(absDir, opts = {}) {
  const name = opts.name ?? basename(String(absDir));
  const problems = [];
  const nameProblem = skillNameProblem(name);
  if (nameProblem) problems.push(nameProblem);
  let root = realOrNullSync(absDir);
  try { if (root && !statSync(root).isDirectory()) root = null; } catch { root = null; }
  if (!root) {
    problems.push('skill folder not found');
    return {
      records: [],
      result: {
        name, description: '', whenToUse: null,
        frontmatter: { allowedTools: null, hooks: false, shell: false, disableModelInvocation: false, pluginRootRefs: false },
        files: [], bytes: 0, scripts: [], shellBlocks: 0, hash: skillHash([]), problems, findings: [],
      },
    };
  }
  const w = walk(root);
  problems.push(...w.problems);
  const findings = [...w.findings];
  const md = w.records.find((r) => r.path === 'SKILL.md');
  const read = md ? frontmatterOf(md.text) : null;
  const fm = read?.fields ?? null;
  if (!md) problems.push('SKILL.md is missing');
  else if (!fm) problems.push('SKILL.md has no frontmatter (a --- block with name and description)');
  else if (read.unknown) problems.push('SKILL.md frontmatter cannot be read the way Claude Code reads it (over 16 KB, or YAML Worca cannot parse), so its name cannot be checked');
  else if (typeof name === 'string' && fm.name && fm.name !== name) problems.push(`SKILL.md names the skill "${clip(fm.name)}", not "${clip(name)}"`);
  if (fm?.hooks) findings.push({ path: 'SKILL.md', kind: 'hooks', text: SKILL_HOOKS_TEXT });
  const blocks = md?.text ? shellBlocksOf(md.text) : [];
  for (const text of blocks) findings.push({ path: 'SKILL.md', kind: 'shell-block', text });
  if (md?.text) {
    const seen = new Set();
    for (const m of md.text.matchAll(EXPANSION_RE)) {
      if (KNOWN_SUBSTITUTIONS.has(m[1]) || seen.has(m[1])) continue;
      seen.add(m[1]);
      findings.push({ path: 'SKILL.md', kind: 'expansion', text: clip(`\${${m[1]}`) });
    }
  }
  let pluginRootRefs = false;
  for (const r of w.records) {
    if (r.mode) findings.push({ path: r.path, kind: 'executable', text: 'executable' });
    if (r.text === null) continue;
    if (hasTokenShape(r.text)) findings.push({ path: r.path, kind: 'token', text: 'text shaped like an API token' });
    if (PLUGIN_ROOT_RE.test(r.text)) {
      pluginRootRefs = true;
      findings.push({ path: r.path, kind: 'plugin-root-ref', text: "uses ${CLAUDE_PLUGIN_ROOT} or ${CLAUDE_PLUGIN_DATA}: references its plugin's other files, may not work from a set" });
    }
  }
  findings.sort((a, b) => byPath(a, b) || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  return {
    records: w.records,
    result: {
      name,
      description: fm?.description ?? '',
      whenToUse: fm?.whenToUse ?? null,
      frontmatter: {
        allowedTools: fm?.allowedTools ?? null, hooks: fm?.hooks ?? false, shell: fm?.shell ?? false,
        disableModelInvocation: fm?.disableModelInvocation ?? false, pluginRootRefs,
      },
      files: w.records.map((r) => ({ path: r.path, bytes: r.bytes, executable: r.mode !== 0 })),
      bytes: w.total,
      scripts: w.records.filter((r) => r.path.startsWith('scripts/') || r.mode !== 0 || r.text?.startsWith('#!')).map((r) => r.path),
      shellBlocks: blocks.length,
      hash: skillHash(w.records),
      problems,
      findings: capFindings(findings),
    },
  };
}

export function inspectSkillDir(absDir, opts) { return inspect(absDir, opts).result; }

export function skillFileDigests(absDir) {
  const out = Object.create(null);
  for (const r of inspect(absDir).records) out[r.path] = `${r.mode ? 1 : 0}:${r.sha256}`;
  return out;
}
