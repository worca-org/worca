const WORDS = Object.freeze({ missing: 'Not installed', cli: "Can't run", signin: 'Not signed in' });

export function notReadyWord(row, { locked = false } = {}) {
  if (locked || (row && row.broker)) return 'Locked';
  return row && typeof row.cause === 'string' && Object.hasOwn(WORDS, row.cause) ? WORDS[row.cause] : 'Not ready';
}
