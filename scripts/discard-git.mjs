import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { GIT_ENV_DROP, runGit } from '../src/core/git-run.mjs';
import { copyRegularFile } from '../src/core/regular-file.mjs';

const EXACT = ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.sparseCheckout=false'];
const PLAIN = ['--no-color', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all'];
const PATCH = ['--binary', '--full-index', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/'];
const NOT_WRITTEN_BY_THE_RUN = /^\.(claude|agents|cursor)\/|(^|\/)(node_modules|vendor|\.?venv)\//;
const parts = (out, by = '\0') => out.split(by).filter(Boolean);

// Why: runGit guards every call: nothing in the project's git config can start a program.
export function gitFor(project, scratch) {
  const own = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
  for (const k of GIT_ENV_DROP) delete own[k];
  if (project.workMode === 'folder') Object.assign(own, { GIT_DIR: join(scratch, 'git'), GIT_WORK_TREE: project.dir });
  const may = (args, env) => runGit(project.dir, ['-c', 'core.splitIndex=false', ...args], { fullEnv: { ...own, ...env }, timeout: 300_000 });
  const must = async (args, env) => {
    const r = await may(args, env);
    if (!r.ok) throw new Error(`git failed in ${project.dir}: ${r.stderr.trim() || `exit ${r.code}`}`);
    return r.stdout;
  };
  const add = async (paths, how, env) => {
    const list = join(scratch, 'paths');
    await writeFile(list, paths.join('\0'));
    if (paths.length) await must([...EXACT, '--literal-pathspecs', 'add', ...how, `--pathspec-from-file=${list}`, '--pathspec-file-nul'], env);
  };
  return { own, scratch, may, must, add, index: (name) => ({ GIT_INDEX_FILE: join(scratch, name) }) };
}

async function startsOf({ may, must }, project) {
  if (realpathSync.native((await must(['rev-parse', '--show-toplevel'])).trim()) !== project.dir) throw new Error(`${project.dir} is not the top folder of a git checkout`);
  const commit = async (ref) => (await may(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`])).stdout.trim();
  const reflog = parts((await may(['log', '-g', '--no-show-signature', '--format=%H %gs', 'HEAD', '--'])).stdout, '\n');
  const start = reflog.at(-1)?.split(' ')[0] || await commit('HEAD');
  const base = await commit(project.checkpointRef) || start;
  const merges = parts(await must(['rev-list', '--merges', '--parents', 'HEAD', '--not', base, start]), '\n');
  const forwards = reflog.filter((l) => /^\S+ (merge|pull)\b.*Fast-forward$/.test(l));
  return [...new Set([base, start, await commit('MERGE_HEAD'), ...merges.flatMap((l) => l.split(' ').slice(2)), ...forwards.map((l) => l.split(' ')[0])])].filter(Boolean);
}

async function originalTree({ own, must, index }, project) {
  await must(['init', '-q', '--bare'], { GIT_WORK_TREE: undefined });
  const env = { ...own, ...index('original'), GIT_WORK_TREE: project.original };
  const r = spawnSync('git', ['update-index', '--add', '--remove', '-z', '--stdin'], { cwd: project.original, env, input: project.oldFiles.join('\0'), encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git could not read ${project.original}: ${r.stderr || r.error?.message}`);
  return (await must(['write-tree'], index('original'))).trim();
}

export async function changesIn(project, git) {
  const { must, add } = git;
  const now = git.index('now');
  const starts = project.workMode === 'folder' ? [await originalTree(git, project)] : await startsOf(git, project);
  const runIndex = resolve(project.dir, (await must(['rev-parse', '--git-path', 'index'])).trim());
  await copyRegularFile(runIndex, now.GIT_INDEX_FILE, { keepTime: true }).catch(() => must(['read-tree', starts[0]], now));
  const untracked = parts(await must(['ls-files', '-o', '--exclude-standard', '-z'], now));
  await add(untracked.filter((p) => !p.endsWith('/') && !p.includes('\uFFFD')), ['-N'], now);

  const [base, ...others] = starts;
  const diff = (how, from) => must(['diff', ...how, ...PLAIN, '-z', '-M10%', '-C10%', '-l0', from, '--'], now);
  let files = [];
  const said = parts(await diff(['--name-status'], base));
  while (said.length) {
    const [kind, ...alike] = said.shift();
    const from = kind === 'R' || kind === 'C' ? said.shift() : null;
    files.push({ kind, from, path: said.shift(), moved: kind === 'R' && Number(alike.join('')) >= 50 });
  }
  for (const other of others) {
    const changed = new Set(parts(await diff(['--name-only', '--no-renames'], other)));
    files = files.filter((f) => changed.has(f.path));
  }
  const old = new Set(project.oldFiles);
  for (const from of starts) for (const path of parts(await must(['ls-tree', '-r', '-t', '--name-only', '-z', from]))) old.add(path);
  const grew = new Map();
  for (const [, plus, minus, path] of (await diff(['--numstat'], base)).matchAll(/(\d+)\t(\d+)\t(?:\0[^\0]+\0)?([^\0]+)\0/g)) grew.set(path, plus - minus);
  files = files.filter((f) => !NOT_WRITTEN_BY_THE_RUN.test(f.path));
  return { old, was: (path) => must(['cat-file', 'blob', `${base}:${path}`]),
    files: files.map((f) => ({ ...f, isNew: 'ACR'.includes(f.kind) && !f.moved && !old.has(f.path), grew: grew.get(f.path) ?? 0 })) };
}

export async function provenPatch({ must, add, index, scratch }, paths, patch) {
  await must(['read-tree', '--empty'], index('going'));
  const empty = (await must(['write-tree'], index('going'))).trim();
  await add(paths, ['-f'], index('going'));
  await must(['diff', '--cached', ...PLAIN, ...PATCH, `--output=${patch}`, empty, '--'], index('going'));
  // Why: In the project's own repository git finds a file missing from the patch by its id and calls the patch good.
  const proof = { ...index('proof'), GIT_DIR: join(scratch, 'proof.git'), GIT_WORK_TREE: undefined };
  await must(['init', '-q', '--bare', `--object-format=${(await must(['rev-parse', '--show-object-format'])).trim()}`], proof);
  await must(['apply', '--cached', '--whitespace=nowarn', patch], proof);
  if (await must(['write-tree'], proof) !== await must(['write-tree'], index('going'))) throw new Error('the copy would not bring the files back');
}
