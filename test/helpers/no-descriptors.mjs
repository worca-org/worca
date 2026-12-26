import cp, { ChildProcess } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const reachesNoProcess = () => false;

export function childWithoutStreams() {
  const child = new ChildProcess();
  child.kill = reachesNoProcess;
  process.nextTick(() => child.emit('error', Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE', syscall: 'spawn' })));
  return child;
}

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
