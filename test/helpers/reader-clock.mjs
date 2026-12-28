import { clockTime } from '../../src/shared/format.mjs';
import { stopAfter } from '../../src/shared/text.mjs';

export const endsAt = (lead, t) => { const time = clockTime(t); return `${lead} ${time}${stopAfter(time)}`; };

// Why: The minute may turn between the write and this check: one time alone would fail by chance.
export const endsNow = (lead) => [0, 60_000].map((ago) => endsAt(lead, Date.now() - ago));

export const readerWrites = (t, words) => { t.mock.getter(Intl.DateTimeFormat.prototype, 'format', () => () => words); };
