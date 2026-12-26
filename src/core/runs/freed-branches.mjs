import { basename, dirname, join } from 'node:path';
import { getDb } from '../db.mjs';
import { worcaHome } from '../home.mjs';
import { asGitWrites, pathInside, realOnDisk } from '../fs-scope.mjs';
import { branchWorktreeRoot } from '../terminal/paths.mjs';
import { readStoreMeta, writeStoreMeta } from './run-rows.mjs';
import { branchRecordsOf } from './run-state.mjs';

const FOLD = process.platform === 'win32';
const canon = (p) => asGitWrites(realOnDisk(p));
const metaKey = (commonDir, name) => `freed-branch:${FOLD ? commonDir.toLowerCase() : commonDir}:${name}`;

export function isHandedOver(dir) {
  try {
    const terminals = canon(branchWorktreeRoot(worcaHome()));
    if ([dir, canon(dir)].some((d) => pathInside(terminals, d, { strict: true, fold: FOLD }))) return true;
    const up = dirname(dir);
    // Why: The home may have been another one, or `runs` a link: a miss here lets Archive delete a person's branch.
    const runs = dirname(dirname(up));
    const inRunRoot = basename(up) === 'repos' && (basename(runs) === 'runs' || canon(runs) === canon(join(worcaHome(), 'runs')));
    const row = getDb().prepare('SELECT target, project_key, branch, workspace_meta FROM pipelines WHERE id = ?')
      .get(basename(inRunRoot ? dirname(up) : dir));
    if (!row) return inRunRoot;
    return branchRecordsOf(row).some(([, br]) => isPersons(br) && basename(br.worktreeDir) === basename(dir));
  } catch { return true; }
}

export const isPersons = (br) => !!br?.worktreeDir && !!(br.commitFailed || (br.checkout && !br.checkout.external));

// Why: Let this throw: without the note, Archive could delete a branch that holds a person's commits.
export const noteFreedBranch = (commonDir, name, dir) => writeStoreMeta(metaKey(commonDir, name), 'freed-branch', { dir });

export const freedBranchDir = (commonDir, name) => readStoreMeta(metaKey(commonDir, name))?.dir ?? null;
