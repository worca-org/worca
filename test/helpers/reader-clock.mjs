// test/helpers/reader-clock.mjs — times of day as a page writes them for its reader. This computer's language decides: 19:03,
// 07:03 PM or 07:03 p.m., so a test never spells one out.
import { clockTime } from '../../src/shared/format.mjs';
import { stopAfter } from '../../src/shared/text.mjs';

/** The sentence `lead` ends with the time `t` (epoch ms or an ISO string). */
export const endsAt = (lead, t) => { const time = clockTime(t); return `${lead} ${time}${stopAfter(time)}`; };

// Why: The minute may turn between the write and this check: one time alone would fail by chance.
export const endsNow = (lead) => [0, 60_000].map((ago) => endsAt(lead, Date.now() - ago));

/** For the rest of test `t` every time of day reads as `words`, for a language whose times look otherwise. */
export const readerWrites = (t, words) => { t.mock.getter(Intl.DateTimeFormat.prototype, 'format', () => () => words); };
