// test/helpers/no-descriptors.mjs — a spawn while the machine is out of file handles (EMFILE), as Node answers it:
// a child with no pid and no stdin, stdout or stderr at all, whose 'error' comes on the next tick. Node 26
// sends 'close' after it too; this child does not, so a caller that waits for 'close' shows here.
import cp, { ChildProcess } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

export function childWithoutStreams() {
  const child = new ChildProcess();
  process.nextTick(() => child.emit('error', Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE', syscall: 'spawn' })));
  return child;
}

/** Runs `fn` while every spawn that `when(file, args)` picks answers like that. */
export async function withNoDescriptors(fn, when = () => true) {
  const real = cp.spawn;
  let hits = 0;
  cp.spawn = (file, args, ...rest) => {
    if (!when(file, args)) return real(file, args, ...rest);
    hits += 1;
    return childWithoutStreams();
  };
  syncBuiltinESMExports();
  try { return { result: await fn(), hits }; } finally { cp.spawn = real; syncBuiltinESMExports(); }
}
