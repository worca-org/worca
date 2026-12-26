import { cpSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execSync, spawnSync } from 'node:child_process';
import { tmpDir } from './tmp.mjs';

export function gitDir(tag = 'graph') {
  const dir = tmpDir(`worca-cc-${tag}-`);
  execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: dir });
  return dir;
}

const _templates = new Map();
process.on('exit', () => {
  for (const d of _templates.values()) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch {}
  }
});

// Why: Git's background maintenance removes files while a template is copied: the copy then fails.
function withoutAutoMaintenance(build) {
  const keys = ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const n = Number.parseInt(process.env.GIT_CONFIG_COUNT || '0', 10) || 0;
  process.env[`GIT_CONFIG_KEY_${n}`] = 'maintenance.auto';
  process.env[`GIT_CONFIG_VALUE_${n}`] = 'false';
  process.env.GIT_CONFIG_COUNT = String(n + 1);
  try { return build(); } finally {
    delete process.env[`GIT_CONFIG_KEY_${n}`]; delete process.env[`GIT_CONFIG_VALUE_${n}`];
    for (const k of keys) if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k];
  }
}

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} (${cwd}): ${r.stderr}`);
  return r.stdout.trim();
}

function copyOf(src, { tag, prefix = `worca-cc-${tag}-`, into = null }) {
  const dir = into ? (mkdirSync(into, { recursive: true }), into) : tmpDir(prefix);
  cpSync(src, dir, { recursive: true, verbatimSymlinks: true });
  return dir;
}

export function templateRepo(tag = 'repo', { commit = true, branch = null, user = false, files = null, prefix, into } = {}) {
  const key = `repo:${JSON.stringify({ commit, branch, user, files })}`;
  if (!_templates.has(key)) {
    const t = tmpDir('worca-cc-tpl-');
    withoutAutoMaintenance(() => buildRepo(t, { commit, branch, user, files }));
    _templates.set(key, t);
  }
  return copyOf(_templates.get(key), { tag, prefix, into });
}

function buildRepo(t, { commit, branch, user, files }) {
  git(t, branch ? ['init', '-q', '-b', branch] : ['init', '-q']);
  if (user) { git(t, ['config', 'user.email', 't@t']); git(t, ['config', 'user.name', 't']); }
  for (const [rel, text] of Object.entries(files || {})) {
    const abs = join(t, ...rel.split('/'));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
  if (commit) {
    if (files) git(t, ['add', '-A']);
    git(t, ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false',
      'commit', '-q', '--no-verify', ...(files ? [] : ['--allow-empty']), '-m', 'init']);
  }
}

function spellingPairs(src, dir) {
  const pairs = new Map();
  for (const [s, d] of [[src, dir], [realpathSync(src), realpathSync(dir)]]) {
    pairs.set(s, d);
    pairs.set(s.replaceAll('\\', '/'), d.replaceAll('\\', '/'));
  }
  return [...pairs].sort((x, y) => y[0].length - x[0].length);
}

const META = new Set(['config', '.git', 'gitdir', 'alternates', 'FETCH_HEAD']);
function metaFiles(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) metaFiles(p, out);
    else if (e.isFile() && META.has(e.name)) out.push(p);
  }
  return out;
}

export function templateWorld(key, build, tag = 'world') {
  if (typeof key !== 'string' || !key) throw new TypeError('templateWorld(key, build): key must be a non-empty string');
  const k = `world:${key}`;
  if (!_templates.has(k)) {
    const t = tmpDir('worca-cc-tplw-');
    const built = withoutAutoMaintenance(() => build(t));
    if (built && typeof built.then === 'function') throw new TypeError('templateWorld: build must be synchronous (an async build caches a half-built template)');
    _templates.set(k, t);
  }
  const src = _templates.get(k);
  const dir = copyOf(src, { tag });
  const pairs = spellingPairs(src, dir);
  for (const file of metaFiles(dir)) {
    const before = readFileSync(file, 'utf8');
    let text = before;
    for (const [s, d] of pairs) text = text.split(s).join(d);
    if (text !== before) writeFileSync(file, text);
    for (const [s] of pairs) {
      if (!text.includes(s)) continue;
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      throw new Error(`templateWorld: ${file} still names the template (${s})`);
    }
  }
  return dir;
}

export function editInTheIndexSecond(dir, file, text) {
  const at = Math.floor(Date.now() / 1000) - 3600;
  const git = (...args) => { const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); };
  git('config', 'core.trustctime', 'false');
  git('config', 'core.checkStat', 'minimal');
  utimesSync(join(dir, file), at, at);
  git('update-index', '--refresh');
  utimesSync(join(dir, '.git', 'index'), at, at);
  writeFileSync(join(dir, file), text);
  utimesSync(join(dir, file), at, at);
}
