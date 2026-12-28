import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpDir } from './tmp.mjs';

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
function repositoryOf(dir) {
  for (let at = resolve(dir); ; at = dirname(at)) {
    const found = sharedGitDir(at);
    assert.ok(found || dirname(at) !== at, `${dir} is in no git repository`);
    if (found) return found;
  }
}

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
      const repos = new Map();
      const repoAt = (top) => { if (!repos.has(top)) repos.set(top, sharedGitDir(top)); return repos.get(top); };
      return events.filter((e) => e.event === 'def_repo' && repoAt(e.worktree) === repo).map((e) => args.get(e.sid));
    },
  };
}
