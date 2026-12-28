import { findingText } from '../../../src/shared/cli-finding.mjs';

const WORDS = Object.freeze({ missing: 'Not found', cli: "Can't run", signin: 'Not signed in' });

export function notReadyWord(row, { locked = false } = {}) {
  if (locked || (row && row.broker)) return 'Locked';
  if (row && row.finding) return findingText(row.finding).word;
  return row && typeof row.cause === 'string' && Object.hasOwn(WORDS, row.cause) ? WORDS[row.cause] : 'Not ready';
}
