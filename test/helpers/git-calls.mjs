// test/helpers/git-calls.mjs — every git process the code under test starts, for a test on how much it asks of git, or
// one that must act right before a certain call.
import { createRequire, syncBuiltinESMExports } from 'node:module';

const cp = createRequire(import.meta.url)('node:child_process');

/** The git calls, sync or async, while `fn` runs: `sync rev-parse HEAD`, `async worktree list`. `before(args)` runs right
 *  before each one starts. node:child_process is patched in place, so two kinds are not seen: git that another process
 *  starts, and a call through a function a module made of the real one when it was loaded (`promisify(execFile)`). */
export async function gitCalls(fn, { before = () => {} } = {}) {
  const calls = [];
  const names = ['execFileSync', 'spawnSync', 'execFile', 'spawn'];
  const orig = Object.fromEntries(names.map((n) => [n, cp[n]]));
  for (const n of names) {
    cp[n] = function (cmd, args, ...rest) {
      if (cmd === 'git') { calls.push(`${n.endsWith('Sync') ? 'sync' : 'async'} ${(args || []).join(' ')}`); before(args || []); }
      return orig[n].call(this, cmd, args, ...rest);
    };
  }
  syncBuiltinESMExports();
  try { await fn(); } finally { Object.assign(cp, orig); syncBuiltinESMExports(); }
  return calls;
}
