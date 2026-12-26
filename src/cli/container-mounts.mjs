import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, parse, posix, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

import { maskPlan, secretPathsFor, isSecretPath, isSecretPathList, HISTORY_ADDED_ARGS, HISTORY_REMEDY } from '../core/secret-paths.mjs';
import { pathInside } from '../core/fs-scope.mjs';
import { resolveSetting } from '../core/settings-cascade.mjs';
import { guardedGitEnv } from '../core/git-guard.mjs';
import { gitState } from '../core/git-available.mjs';
import { plural } from '../shared/text.mjs';

const execFileP = promisify(execFile);

export const MOUNT_FILE = 'project-mount.yml';
export const EMPTY_FILE = 'mask-empty';
export const MAX_MASKS = 500;
const WORCA_DIR = '.worca-cc/';
const INSTALLED = /(^|\/)(site-packages|dist-packages|vendor|\.pixi)\//;
const notTheProjects = (rel) => rel.startsWith(WORCA_DIR) || INSTALLED.test(rel);

const real = (p) => { try { return realpathSync.native(p); } catch { return null; } };
const within = (parent, child) => pathInside(parent, child, { fold: process.platform === 'win32' });

export function resolveProjectDir(input, { home = homedir(), worcaHomeDir = null } = {}) {
  if (typeof input !== 'string' || !input.trim()) return { error: '--project needs a folder: --project <dir>' };
  const dir = real(resolve(input.trim()));
  if (!dir) return { error: `--project: ${input.trim()} does not exist` };
  if (!lstatSync(dir).isDirectory()) return { error: `--project: ${dir} is not a folder` };
  const myHome = real(home) || resolve(home);
  if (dir === parse(dir).root || within(dir, myHome)) return { error: `--project: ${dir} is too wide to mount; name one project folder` };
  const wh = worcaHomeDir ? (real(worcaHomeDir) || resolve(worcaHomeDir)) : null;
  if (wh && within(dir, wh)) return { error: `--project: ${dir} holds the Worca home ${wh}; name one project folder` };
  return { dir };
}

export function maskSettingsFor(projectDir) {
  const value = (id) => { try { return resolveSetting(id, { projectDir }).value; } catch { return undefined; } };
  const unmask = value('secretPathsUnmask');
  return { patterns: secretPathsFor({ secretPaths: value('secretPaths') }), unmask: isSecretPathList(unmask) ? unmask.map((p) => p.trim()) : [] };
}

async function trackedFiles(projectDir) {
  if (!(await gitState()).available) return { tracked: null, everAdded: [], why: 'git is not installed here' };
  let env;
  try { env = await guardedGitEnv(projectDir); } catch { return { tracked: null, everAdded: [], why: 'its git config was refused' }; }
  const git = (args) => execFileP('git', args, { cwd: projectDir, env, windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
  try { await git(['rev-parse', '--is-inside-work-tree']); } catch { return { tracked: new Set(), everAdded: [], why: null }; }
  const list = (stdout) => stdout.split('\0').map((f) => f.replace(/^\n+/, '')).filter(Boolean);
  let everAdded = [];
  try { everAdded = list((await git([...HISTORY_ADDED_ARGS, '--all'])).stdout); } catch {}
  try {
    const { stdout } = await git(['ls-files', '-z', '--recurse-submodules']);
    return { tracked: new Set(list(stdout)), everAdded, why: null };
  } catch { return { tracked: null, everAdded, why: 'git ls-files failed' }; }
}

export async function planProjectMasks(projectDir, { patterns, unmask = [] } = {}) {
  const [found, { tracked, everAdded, why }] = await Promise.all([maskPlan(projectDir, patterns), trackedFiles(projectDir)]);
  const masks = new Set();
  const committed = new Set();
  const skippedLinks = [];
  for (const rel of found) {
    if (notTheProjects(rel) || (unmask.length && isSecretPath(rel, unmask))) continue;
    let st;
    try { st = lstatSync(join(projectDir, rel)); } catch { continue; }
    let target = rel;
    if (st.isSymbolicLink()) {
      const to = real(join(projectDir, rel));
      let file = false;
      try { file = !!to && lstatSync(to).isFile(); } catch {}
      if (!file || !within(projectDir, to)) { skippedLinks.push(rel); continue; }
      target = relative(projectDir, to).split(sep).join('/');
      if (notTheProjects(target)) continue;
    } else if (!st.isFile()) continue;
    if (tracked?.has(target)) committed.add(target); else masks.add(target);
  }
  const history = [...new Set(everAdded.filter((f) => !tracked?.has(f) && !notTheProjects(f) && isSecretPath(f, patterns)
    && !(unmask.length && isSecretPath(f, unmask))))].sort();
  return { masks: [...masks].sort(), committed: [...committed].sort(), history, skippedLinks: skippedLinks.sort(), trackedUnknown: tracked ? null : why };
}

const swapCase = (s) => [...s].map((ch) => (ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase())).join('');

export function maskAliases(projectDir, masks) {
  const out = [];
  for (const rel of masks) {
    let st; try { st = statSync(join(projectDir, rel)); } catch { continue; }
    // Why: A case-sensitive Mac volume still opens a name in its other Unicode form, past the mask.
    for (const alias of new Set([swapCase(rel), rel.normalize('NFD'), rel.normalize('NFC')])) {
      if (alias === rel) continue;
      let as; try { as = lstatSync(join(projectDir, alias)); } catch { continue; }
      if (as.ino === st.ino && as.dev === st.dev) { out.push({ rel, alias }); break; }
    }
  }
  return out;
}

export function maskAliasRefusal(projectDir, aliased) {
  const shown = aliased.slice(0, 3).map((a) => `${a.alias} opens ${a.rel}`).join(', ');
  return `--project: ${projectDir} is on a filesystem that opens one file under other spellings (${shown}${aliased.length > 3 ? ', …' : ''}), `
    + 'and the box resolves a name on this machine, so its masks could be read past. Move the secret files out of the project, '
    + 'keep the project on a case-sensitive volume, or leave files that are not secret unmasked with the project\'s secretPathsUnmask setting';
}

const composeValue = (value) => JSON.stringify(value).replaceAll('$', () => '$$');

// Why: One shared compose project would let this project's agents read other projects' runs in its `worca-home` volume.
export function boxName(projectDir) {
  const slug = basename(projectDir).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '') || 'project';
  return `worca-${slug}-${createHash('sha1').update(projectDir).digest('hex').slice(0, 8)}`;
}

export function renderMaskOverlay({ projectDir, masks, emptyFile }) {
  const base = projectDir.split(sep).join('/');
  const lines = ['# Generated by `worca container up --project` (docs/docker.md, "Project-scoped box").',
    '# Rewritten on every up and removed by --no-project; do not edit.', 'services:', '  worca:',
    '    environment:', `      WORCA_PROJECTS_ROOT: ${composeValue(posix.dirname(base))}`];
  if (masks.length) {
    lines.push('    volumes:', ...masks.map((rel) => `      - ${composeValue({ type: 'bind', source: emptyFile, target: `${base}/${rel}`, read_only: true })}`));
  }
  return [...lines, ''].join('\n');
}

export function writeProjectMount(dir, { projectDir, masks }) {
  const empty = join(dir, EMPTY_FILE);
  rmSync(empty, { force: true });
  writeFileSync(empty, '', { mode: 0o444 });
  chmodSync(empty, 0o444);
  writeFileSync(join(dir, MOUNT_FILE), renderMaskOverlay({ projectDir, masks, emptyFile: empty }));
}

export function removeProjectMount(dir) {
  rmSync(join(dir, MOUNT_FILE), { force: true });
  rmSync(join(dir, EMPTY_FILE), { force: true });
}

const names = (list, max = 10) => (list.length > max ? `${list.slice(0, max).join(', ')} and ${list.length - max} more` : list.join(', '));
export function maskLines({ projectDir, masks, committed, history = [], skippedLinks, trackedUnknown }) {
  const lines = [{ level: 'info', text: `project  ${projectDir}   only this folder is mounted; ${plural(masks.length, 'secret file')} masked${masks.length ? `: ${names(masks)}` : ''}` }];
  if (trackedUnknown) lines.push({ level: 'warn', text: `container mount: ${trackedUnknown}, so committed files could not be told apart; every matching file is masked` });
  if (committed.length) {
    const one = committed.length === 1;
    lines.push({ level: 'warn', text: `container mount: ${committed.length} committed ${one ? 'file looks' : 'files look'} like ${one ? 'a secret' : 'secrets'} and ${one ? 'is' : 'are'} `
      + `readable in the box with the git history: ${names(committed)}. ${HISTORY_REMEDY}` });
  }
  if (history.length) {
    const one = history.length === 1;
    lines.push({ level: 'warn', text: `container mount: ${history.length} ${one ? 'file that looks like a secret was' : 'files that look like secrets were'} deleted `
      + `but ${one ? 'is' : 'are'} still in older commits, readable in the box through .git: ${names(history)}. ${HISTORY_REMEDY}` });
  }
  if (skippedLinks.length) {
    const one = skippedLinks.length === 1;
    lines.push({ level: 'warn', text: `container mount: ${skippedLinks.length} ${one ? 'link named like a secret leads' : 'links named like secrets lead'} `
      + `out of the project or nowhere, so ${one ? 'it is' : 'they are'} not masked: ${names(skippedLinks)}` });
  }
  lines.push({ level: 'info', text: 'container mount: masks are set at up; a secret file added, or saved by an editor, while the box runs shows until the next `worca container up`' });
  return lines;
}
