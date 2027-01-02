const cleanups = new Set();

function runCleanups() {
  for (const cleanup of cleanups) { try { cleanup(); } catch {} }
}

export function onExit(cleanup) {
  if (cleanups.size === 0) process.on('exit', runCleanups);
  cleanups.add(cleanup);
  return () => {
    if (cleanups.delete(cleanup) && cleanups.size === 0) process.off('exit', runCleanups);
  };
}
