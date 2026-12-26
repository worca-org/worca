import { createRequire, syncBuiltinESMExports } from 'node:module';

const cp = createRequire(import.meta.url)('node:child_process');

export async function gitCalls(fn, { before = () => {} } = {}) {
  const calls = [];
  const names = ['execFileSync', 'spawnSync', 'execFile', 'spawn'];
  const orig = Object.fromEntries(names.map((n) => [n, cp[n]]));
  for (const n of names) {
    cp[n] = function (cmd, args, ...rest) {
      if (cmd === 'git') { calls.push(`${n.endsWith('Sync') ? 'sync' : 'async'} ${(args || []).join(' ')}`); before(args || [], rest[0]); }
      return orig[n].call(this, cmd, args, ...rest);
    };
  }
  syncBuiltinESMExports();
  try { await fn(); } finally { Object.assign(cp, orig); syncBuiltinESMExports(); }
  return calls;
}
