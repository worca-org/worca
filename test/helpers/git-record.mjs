// test/helpers/git-record.mjs — which git commands this test file ran in a repository, itself or through a program it
// started. For a check that the tests leave the repository they run in alone: its worktrees and branches are shared with
// every other session on the computer, so a list of them taken before and after also shows what those did meanwhile.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpDir } from './tmp.mjs';

/** The git folder that all checkouts of a repository share, asked from the top folder of one or from inside that git
 *  folder. Null when `top` is neither, or is gone. */
function sharedGitDir(top) {
  if (!existsSync(top)) return null;
  const at = realpathSync.native(top);
  if (basename(at) === '.git') return at;
  const git = join(at, '.git');
  if (!existsSync(git)) return null;
  if (statSync(git).isDirectory()) return realpathSync.native(git);
  const own = resolve(at, readFileSync(git, 'utf8').replace('gitdir:', '').trim());
  const shared = join(own, 'commondir');
  return realpathSync.native(existsSync(shared) ? resolve(own, readFileSync(shared, 'utf8').trim()) : own);
}
/** The same from any folder of a checkout. */
function repositoryOf(dir) {
  for (let at = resolve(dir); ; at = dirname(at)) {
    const found = sharedGitDir(at);
    assert.ok(found || dirname(at) !== at, `${dir} is in no git repository`);
    if (found) return found;
  }
}

/** From now on git writes down what it does (its own trace, asked for in the environment that every child takes over).
 *  `ranIn(dir)`: the arguments of each command that worked on the repository `dir` is in, from whichever of its checkouts,
 *  one string per command. */
// Why: Other sessions change this repository too: a before/after list of its worktrees would flake.
export function recordGit() {
  const file = join(tmpDir('worca-git-record-'), 'events.jsonl');
  process.env.GIT_TRACE2_EVENT = file;
  return {
    ranIn(dir) {
      const repo = repositoryOf(dir);
      const events = existsSync(file) ? readFileSync(file, 'utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : [];
      const args = new Map(events.filter((e) => e.event === 'start').map((e) => [e.sid, e.argv.slice(1).join(' ')]));
      assert.ok(args.size, 'git wrote nothing down, so this record proves nothing');
      const repos = new Map(); // a folder git worked on -> its repository
      const repoAt = (top) => { if (!repos.has(top)) repos.set(top, sharedGitDir(top)); return repos.get(top); };
      return events.filter((e) => e.event === 'def_repo' && repoAt(e.worktree) === repo).map((e) => args.get(e.sid));
    },
  };
}
