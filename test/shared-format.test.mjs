// The words for a cost, a duration, an age, a date and a file size, once for the app, the chat and the CLI. The tables
// name each caller whose edges differ (what it shows for nothing, how it rounds), so a change to a shared rule shows here
// which surface it moves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { fmtUsd, fmtUsd4, fmtDuration, relTime, clockTime, dueTime, stamp, sizeLabel } from '../src/shared/format.mjs';
import * as decor from '../ui/public/graph/run-decor.mjs';
import { fmtUsd as meterUsd } from '../ui/public/ask-meter.mjs';
import { fmtUsd as chatUsd } from '../src/core/chat/renderers.mjs';
import { DEFAULT_FMT } from '../ui/public/stats-view.mjs';
import { TM_FMT } from '../ui/public/team-metrics-view.mjs';
import { costSentence, priceWords } from '../ui/public/requirements-model.mjs';
import { budgetRefusalDetail } from '../src/cli/shared.mjs';
import { createRequirementsView, sizeText } from '../ui/public/requirements-view.mjs';
import { sizeLabel as coreSizeLabel } from '../src/core/requirements/attachments.mjs';
import { fmtAgentCost, fmtElapsed } from '../ui/public/design/stage-model.mjs';
import { relTime as pluginsAge } from '../ui/public/plugins-view.mjs';
import { fmtStarted } from '../ui/public/ask-panel.mjs';
import { ago as branchAge } from '../ui/public/branch-sync.mjs';
import { relTime as policyAge } from '../ui/public/team-policy-view.mjs';
import { relTime as activityAge } from '../ui/public/activity-model.mjs';
import { formatWhen } from '../ui/public/memory-view.mjs';
import { runRowLabel } from '../ui/public/artifact-picker.mjs';

const table = (fn, rows) => { for (const [input, want] of rows) assert.equal(fn(input), want, `${String(input)}`); };

// ---- money ----

test('a cost: grouped dollars, real spend under a cent never reads as free, nothing for no number', () => {
  table(fmtUsd, [[null, '$0.00'], [undefined, ''], [NaN, ''], ['x', ''], [-1, '$-1.00'], [0, '$0.00'], [0.004, '<$0.01'],
    [0.01, '$0.01'], [12345.6, '$12,345.60'], ['3.5', '$3.50']]);
  assert.equal(fmtUsd(undefined, { empty: '$0.00' }), '$0.00');
  assert.equal(fmtUsd(NaN, { empty: null }), null);
});

test('a half cent rounds the way its caller always did', () => {
  table(fmtUsd, [[1.005, '$1.01'], [2.675, '$2.68']]);
  table((n) => fmtUsd(n, { round: 'fixed' }), [[1.005, '$1.00'], [2.675, '$2.67'], [12345.6, '$12,345.60'], [0.004, '<$0.01']]);
});

test('the exact cost behind a rounded one has four decimals', () => {
  table(fmtUsd4, [[null, '$0.0000'], [undefined, ''], [NaN, ''], [0.00123, '$0.0012'], [12345.6, '$12,345.6000']]);
});

test('money per caller: null, undefined, NaN, -1, 0, 0.004, 12345.6, 1.005, 2.675', () => {
  const inputs = [null, undefined, NaN, -1, 0, 0.004, 12345.6, 1.005, 2.675];
  const of = (fn) => inputs.map(fn);
  assert.deepEqual(of(decor.fmtUsd), ['$0.00', '$0.00', '$0.00', '$-1.00', '$0.00', '<$0.01', '$12,345.60', '$1.00', '$2.67']);
  assert.deepEqual(of(meterUsd), [null, null, null, '$-1.00', '$0.00', '<$0.01', '$12,345.60', '$1.00', '$2.67']);
  assert.deepEqual(of(chatUsd), [null, null, null, '$-1.00', '$0.00', '<$0.01', '$12,345.60', '$1.00', '$2.67']);
  assert.deepEqual(of(DEFAULT_FMT.usd), ['$0.00', '$0.00', '$0.00', '$-1.00', '$0.00', '<$0.01', '$12,345.60', '$1.01', '$2.68']);
  assert.deepEqual(of(TM_FMT.usd), ['$0.00', '$0.00', '$0.00', '$-1.00', '$0.00', '<$0.01', '$12,345.60', '$1.01', '$2.68']);
  assert.deepEqual([0, 0.004, 12345.6, 1.005].map((usd) => priceWords({ usd })), ['$0.00', '<$0.01', '$12,345.60', '$1.00']);
});

test('a limit reads as the amount beside it does', () => {
  assert.match(budgetRefusalDetail({ windowSpendUsd: 2150.4, totalLimitUsd: 2000, windowEndMs: 0, msUntilReset: 0, resetPeriod: 'weekly' }),
    /^\$2,150\.40 of \$2,000\.00 spent this week; /);
  assert.equal(costSentence({ billedUsd: 1234.5, estimatedUsd: 0, unknownSteps: 0, totalUsd: 1234.5, anyEstimated: false, limitUsd: 2000, resetPeriod: 'monthly' }),
    '$1,234.50 billed. The Requirements budget counts $1,234.50 of $2,000.00 this month.');
});

test('a design agent: the final cost names a sub-cent spend, the live estimate still reads as a lower bound', () => {
  const text = (a) => fmtAgentCost({ costKnown: true, ...a }).text;
  assert.equal(text({ costUsd: 0.004 }), '<$0.01');
  assert.equal(text({ costUsd: 1234.5 }), '$1,234.50');
  assert.equal(text({ estimatedUsd: 0.004 }), '≥$0.00');
  assert.equal(text({ estimatedUsd: 0.02 }), '≥$0.02');
});

test('the Requirements page: spend and its limit are grouped alike; a range with an end under a cent stays a range or one figure', async (t) => {
  const { window } = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost:4317/#requirements' });
  const before = {};
  for (const k of ['document', 'location', 'Event', 'HTMLElement', 'window', 'File']) {
    before[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true, writable: true });
  }
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    for (const [k, d] of Object.entries(before)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
    window.close();
  });
  const interview = { model: 'claude-opus-5-5', label: 'Opus 5.5', effort: 'medium', source: 'default' };
  const { document } = window;
  const open = async (page, routes) => {
    globalThis.fetch = async (url) => {
      const body = { '/api/projects': { projects: [{ key: 'shop-1', name: 'shop' }] }, '/api/workspaces': { workspaces: [] }, ...routes }[url];
      return { ok: !!body, status: body ? 200 : 404, json: async () => body ?? { error: 'not found' }, text: async () => '' };
    };
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    const view = createRequirementsView({ host, subEl: document.createElement('div'), msgEl: document.createElement('p'), deps: { route: () => {} } });
    await view.show(page);
    return host;
  };
  const list = (over) => ({ features: [], lookCostUsd: null, spend: { windowUsd: 0, totalLimitUsd: null }, interview, briefs: [], ...over });

  const spend = (await open('', { '/api/requirements': list({ spend: { windowUsd: 1234.5, totalLimitUsd: 2000, resetPeriod: 'weekly' } }) })).querySelector('.req-spend');
  assert.equal(spend.textContent, 'Spent on requirements this week: $1,234.50 of your $2,000.00 limit.');

  const readCost = async (text, binary) => {
    const host = await open('new', { '/api/requirements': list({ readEstimates: { text, image: null, binary } }) });
    const ev = new window.Event('drop', { bubbles: true, cancelable: true });
    ev.dataTransfer = { types: ['Files'], files: [new window.File(['a'], 'a.md'), new window.File(['%PDF-1.7'], 'b.pdf', { type: 'application/pdf' })] };
    host.querySelector('.req-new-files .req-drop').dispatchEvent(ev);
    return /about (\S+) a file/.exec(host.querySelector('.req-new-cost').textContent)[1];
  };
  assert.equal(await readCost(0.05, 0.12), '$0.05–0.12');
  assert.equal(await readCost(0.004, 0.05), '<$0.01–0.05');
  assert.equal(await readCost(0.002, 0.004), '<$0.01');
  assert.equal(await readCost(0, 0.004), '<$0.01');
  assert.equal(await readCost(0.004, 0.004), '<$0.01');

  const feature = { seq: 7, id: 'FEAT-7', scopeType: 'project', scopeKey: 'shop-1', title: 'Cancel order', status: 'your_turn', rounds: 1, costUsd: 0.31,
    busy: false, orientation: null, spec: { goal: { text: 'Cancel', measure: '' }, actors: [], flow: [], edgeCases: [], rules: [], outOfScope: [], criteria: [],
      assumptions: [], openQuestions: [], edited: {} }, pending: null, lastError: null, state: 'your_turn',
    readiness: { ok: false, passed: 0, total: 6, checks: [], overridable: false }, starts: [], unaskedRejections: [], changedSinceStart: [], attachments: [],
    briefDocuments: [], unaskedFiles: [], interview, resetPeriod: 'monthly', helper: { answering: false, messages: 0 } };
  const messageCost = async (low, high) => {
    const host = await open('feature/7', { '/api/requirements/7': { feature, turns: [] }, '/api/requirements/7/helper': { messages: [], answering: false, estimate: { low, high } } });
    host.querySelector('[data-ui="helper-toggle"]').click();
    for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0));
    return /about (\S+) a message/.exec(host.querySelector('.req-help-costline').textContent)[1];
  };
  assert.equal(await messageCost(0.02, 0.04), '$0.02–0.04');
  assert.equal(await messageCost(0.031, 0.034), '$0.03');
  assert.equal(await messageCost(0.004, 0.02), '<$0.01–0.02');
  assert.equal(await messageCost(0.001, 0.004), '<$0.01');
});

// ---- times of day ----

test('a time of day is told on the reader\'s own clock: 24 hours or 12 by the language', () => {
  const t = Date.parse('2026-10-16T18:05:00Z');
  const said = (locale, at = t) => clockTime(at, { locale, timeZone: 'UTC' }).replace(/\s/g, ' ');
  assert.deepEqual([said('en-GB'), said('de'), said('en-US'), said('en-US', Date.parse('2026-10-16T00:05:00Z'))], ['18:05', '18:05', '06:05 PM', '12:05 AM']);
  assert.equal(clockTime(t), new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), 'with nothing given: this computer\'s language and zone');
  assert.deepEqual([clockTime(new Date(t)), clockTime(new Date(t).toISOString())], [clockTime(t), clockTime(t)], 'ms, a Date and an ISO string alike');
  assert.deepEqual([null, undefined, '', 'soon', NaN].map((v) => clockTime(v)), ['', '', '', '', '']);
});

test('a time of day on another day leads with its weekday, further off with its date, in the reader\'s zone and in English', () => {
  const now = Date.parse('2026-10-16T10:00:00Z');   // a Friday
  const said = (iso, o) => clockTime(iso, { now, locale: 'en-GB', timeZone: 'UTC', ...o });
  assert.equal(said('2026-10-16T23:59:00Z'), '23:59');
  assert.equal(said('2026-10-17T00:00:00Z'), 'Sat 00:00');
  assert.equal(said('2026-10-15T23:00:00Z'), 'Thu 23:00', 'a time that is over too');
  assert.deepEqual(['2026-10-22T23:59:00Z', '2026-10-10T00:00:00Z'].map((iso) => said(iso)), ['Thu 23:59', 'Sat 00:00'], 'six days off, either way');
  assert.deepEqual(['2026-10-23T00:00:00Z', '2026-10-09T23:59:00Z'].map((iso) => said(iso)), ['Oct 23 00:00', 'Oct 9 23:59'], 'a bare weekday would read as a nearer day');
  assert.deepEqual(['2027-01-02T03:00:00Z', '2025-12-03T14:05:00Z'].map((iso) => said(iso)), ['Jan 2, 2027 03:00', 'Dec 3, 2025 14:05'], 'another year is named');
  assert.equal(said('2026-10-22T16:00:00Z', { timeZone: 'Asia/Tokyo' }), 'Oct 23 01:00', 'the date is the zone\'s own');
  assert.equal(said('2026-10-16T23:59:00Z', { timeZone: 'Asia/Tokyo' }), 'Sat 08:59', 'the day is the zone\'s own');
  assert.equal(said('2026-10-17T03:00:00Z', { locale: 'de' }), 'Sat 03:00', 'the page is English around it');
  const tomorrow = new Date(2026, 9, 17, 3, 0);
  assert.equal(clockTime(tomorrow, { now: new Date(2026, 9, 16, 23, 0).getTime() }),
    `Sat ${clockTime(tomorrow)}`, 'in this computer\'s zone');
});

test('a reset or a deadline: its day leads while it is to come, and once it is over the time stands alone', () => {
  const now = new Date(2026, 9, 16, 23, 0).getTime();   // a Friday
  const at = (day, h) => new Date(2026, 9, day, h, 0);
  assert.equal(dueTime(at(17, 3), now), `Sat ${clockTime(at(17, 3))}`);
  assert.equal(dueTime(at(16, 23.5), now), clockTime(at(16, 23.5)));
  assert.equal(dueTime(at(25, 3), now), `Oct 25 ${clockTime(at(25, 3))}`);
  assert.deepEqual([at(16, 1), at(15, 3), at(2, 3)].map((t) => dueTime(t, now)), [at(16, 1), at(15, 3), at(2, 3)].map((t) => clockTime(t)));
  assert.deepEqual([null, 'soon'].map((t) => dueTime(t, now)), ['', '']);
  const tomorrow = Date.now() + 86_400_000;
  assert.equal(dueTime(new Date(tomorrow).toISOString()), clockTime(tomorrow, { now: Date.now() }), 'from now on when not told the time');
});

test('a time of day follows the computer to another time zone', (t) => {
  const was = process.env.TZ;
  t.after(() => { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; });
  const at = Date.parse('2026-07-01T12:00:00Z');
  const said = ['UTC', 'Asia/Tokyo', 'America/New_York'].map((zone) => { process.env.TZ = zone; return clockTime(at, { locale: 'en-GB' }); });
  assert.deepEqual(said, ['12:00', '21:00', '08:00']);
});

// ---- durations ----

test('a duration: seconds, then minutes and seconds, then hours and minutes', () => {
  table(fmtDuration, [[null, '0s'], [undefined, ''], [NaN, ''], [-1, ''], [0, '0s'], [499, '0s'], [500, '1s'], [59_499, '59s'],
    [59_500, '1m 0s'], [130_000, '2m 10s'], [3_599_600, '1h 0m'], [3_660_000, '1h 1m']]);
});

test('duration per caller: the run cards read 0s for nothing, the design round counts whole seconds only', () => {
  table(decor.fmtDur, [[null, '0s'], [undefined, '0s'], [NaN, '0s'], [-5, '0s'], [1_600, '2s'], [130_000, '2m 10s']]);
  table(fmtElapsed, [[null, '0s'], [undefined, '0s'], [NaN, '0s'], [-5, '0s'], [1_600, '1s'], [59_900, '59s'], [3_720_000, '1h 2m']]);
  table(DEFAULT_FMT.duration, [[null, '0s'], [undefined, '0s'], [1_600, '1s'], [130_000, '2m 10s']]);
});

// ---- ages ----

const NOW = Date.parse('2026-06-15T12:00:00.000Z');
const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(NOW - ms).toISOString();
const AGES = [50 * SEC, 90 * SEC, 59 * MIN + 40 * SEC, 23 * HOUR, 47 * HOUR, 31 * DAY, -5 * MIN];
const NONE = [undefined, '', 'not a date'];

test('age per caller at 50 s, 90 s, 59 min 40 s, 23 h, 47 h, 31 d and in the future', () => {
  const of = (fn) => AGES.map((ms) => fn(iso(ms), NOW));
  const short = ['1m ago', '2m ago', '1h ago', '23h ago', '2d ago', '2026-05-15', 'just now'];
  assert.deepEqual(of(pluginsAge), short);
  assert.deepEqual(of(fmtStarted), short);
  assert.deepEqual(of(branchAge), ['just now', '2 min ago', '60 min ago', '23 h ago', '2 d ago', '31 d ago', 'just now']);
  assert.deepEqual(of(policyAge), ['just now', '1 min ago', '59 min ago', '23 h ago', '47 h ago', 'May 15', 'just now']);
  assert.deepEqual(of((t, now) => relTime(t, { now, style: 'min', empty: null })),
    ['1 min ago', '2 min ago', '1 h ago', '23 h ago', '47 h ago', '31 d ago', 'just now']);
  assert.deepEqual(AGES.map((ms) => activityAge(NOW - ms, NOW)), ['now', '1m', '59m', '23h', 'yesterday', '31d', 'now']);
});

test('the shortest age still reads "just now" up to 45 seconds', () => {
  assert.equal(relTime(iso(44 * SEC), { now: NOW }), 'just now');
  assert.equal(relTime(iso(45 * SEC), { now: NOW }), '1m ago');
});

test('a branch rounds each unit from the seconds, not from the unit before it', () => {
  assert.equal(branchAge(iso(89 * MIN + 40 * SEC), NOW), '1 h ago');
  assert.equal(relTime(iso(89 * MIN + 40 * SEC), { now: NOW, style: 'min' }), '2 h ago');
});

test('what each caller shows for a missing or unreadable date', () => {
  const of = (fn) => NONE.map((t) => fn(t, NOW));
  assert.deepEqual(of(pluginsAge), ['unknown', 'unknown', 'not a date']);
  assert.deepEqual(of(fmtStarted), [null, null, null]);
  assert.deepEqual(of(branchAge), ['never', 'never', 'never']);
  assert.deepEqual(of(policyAge), [null, null, null]);
  assert.deepEqual([NaN, undefined, null].map((ms) => activityAge(ms, NOW)), ['', '', '']);
});

test('a date as the pages print it: local time to the minute, nothing for no date', () => {
  const at = new Date(2026, 0, 5, 7, 8).toISOString();
  for (const fn of [stamp, formatWhen]) table(fn, [[at, '2026-01-05 07:08'], [undefined, ''], [null, ''], ['', ''], ['not a date', '']]);
  assert.equal(runRowLabel({ id: 'r1', title: 'Fix it', startedAt: at }), 'Fix it · r1 · 2026-01-05 07:08');
  assert.equal(runRowLabel({ id: 'r1' }), 'r1 · r1');
});

// ---- sizes ----

test('a file size: bytes, whole KB, one decimal from a MB; the same words on the page and in the prompt', () => {
  for (const fn of [sizeLabel, sizeText, coreSizeLabel]) {
    table(fn, [[undefined, '0 B'], [NaN, '0 B'], [640, '640 B'], [1023, '1023 B'], [1024, '1 KB'], [9_300, '9 KB'], [2_200_000, '2.1 MB']]);
  }
});
