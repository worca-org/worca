// src/core/runs/freed-branches.mjs — the branches that git let go of because a person's checkout was no longer where Worca
// had made it.
//
// While a worktree is registered, git deletes no branch it holds. Worca drops the registration of a checkout whose folder is
// gone, or the branch could not be used again. But a folder that is gone and one that a person moved look the same, and the
// branch may be all that still has the commits they made there. So each branch is noted before its registration goes, by
// repository: it can be the branch of another run than the one that was checked out. A note is never taken back.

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

/** Whether a person may have work of theirs in this folder of Worca's own: a run's checkout that they asked for, or that
 *  was kept because its commit failed; the checkout of a branch terminal. Not one that only the run's agents worked in.
 *  By the run's record, for an agent can make a folder beside the checkout. What cannot be known counts as a person's.
 *  `dir` as git gave it: in the spelling somebody typed, maybe. */
export function isHandedOver(dir) {
  try {
    const terminals = canon(branchWorktreeRoot(worcaHome()));
    if ([dir, canon(dir)].some((d) => pathInside(terminals, d, { strict: true, fold: FOLD }))) return true;
    const up = dirname(dir);
    // Why: The home may have been another one, or `runs` a link: a miss here lets Archive delete a person's branch.
    const runs = dirname(dirname(up));   // the home can have been another one then, and `runs` can be a link
    const inRunRoot = basename(up) === 'repos' && (basename(runs) === 'runs' || canon(runs) === canon(join(worcaHome(), 'runs')));
    const row = getDb().prepare('SELECT target, project_key, branch, workspace_meta FROM pipelines WHERE id = ?')
      .get(basename(inRunRoot ? dirname(up) : dir));
    if (!row) return inRunRoot;
    return branchRecordsOf(row).some(([, br]) => isPersons(br) && basename(br.worktreeDir) === basename(dir));
  } catch { return true; }
}

/** The same question of one branch record: whether its `worktreeDir` is one that a person may have work in. */
export const isPersons = (br) => !!br?.worktreeDir && !!(br.commitFailed || (br.checkout && !br.checkout.external));

// Why: Let this throw: without the note, Archive could delete a branch that holds a person's commits.
export const noteFreedBranch = (commonDir, name, dir) => writeStoreMeta(metaKey(commonDir, name), 'freed-branch', { dir });

/** The folder of the checkout that held the branch `name` last, noted when its registration went, or null. */
export const freedBranchDir = (commonDir, name) => readStoreMeta(metaKey(commonDir, name))?.dir ?? null;
