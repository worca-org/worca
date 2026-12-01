// test/verify-log-tab-cdp.test.mjs — Shaper slice 5 (E1-E5): the light and dark proof of the Log tab is the `log`
// surface of tools/verify-run-status-rows-cdp.mjs, which needs Chrome, so it is not part of `npm test`. This needle test
// pins what the surface proves, so a change that drops a world, a shot or a check fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = () => readFileSync(new URL('../tools/verify-run-status-rows-cdp.mjs', import.meta.url), 'utf8');
/** The surface's own section, up to the next surface or the tool's ending, so a pin cannot pass on another's code. */
function section() {
  const s = src();
  const guard = "process.env.SURFACE === 'log'";
  const from = s.indexOf(guard);
  assert.ok(from >= 0, 'a section guarded by SURFACE=log');
  const ends = [s.indexOf("process.env.SURFACE === '", from + guard.length), s.indexOf('rows-measure.json', from)].filter((i) => i >= 0);
  return s.slice(from, ends.length ? Math.min(...ends) : undefined);
}

test('slice 5: it adds the log surface (SURFACE=log) and the WORLDS filter skips the row worlds for it', () => {
  const worlds = src().split('\n').find((l) => l.startsWith('const WORLDS =')) || '';
  assert.ok(worlds.includes("SURFACE !== 'log'"), 'WORLDS skips SURFACE=log');
  assert.ok(section().length > 0);
});

test('slice 5: it seeds the record with enough events for the cap and shoots light and dark at 1280px and 360px', () => {
  const s = section();
  assert.match(s, /seedDecisions\(/, 'the Decisions record, which the Log must not repeat');
  assert.match(s, /log-\$\{[\w.]+\}-(?:1280|\$\{[\w.]+\})\.png/, 'log-{theme}-{width}.png');
  assert.match(s, /THEMES/, 'both themes');
  assert.match(s, /\bWIDE\b|\b1280\b/);
  assert.match(s, /\b360\b|SIDE_NARROW|ORDER_NARROW|DECISIONS_NARROW|LOG_NARROW/);
});

test('slice 5: it checks the lead, the 20 rows, the "Show all" press, the shut and opened fold and no sideways scroll', () => {
  const s = section();
  assert.match(s, /What happened while this feature was built|LOG_LEAD/, 'the lead text');
  assert.match(s, /\b20\b|LOG_CAP/, 'the cap');
  assert.match(s, /Show all/);
  assert.match(s, /shape-log-all/);
  assert.match(s, /\.click\(\)/, 'the press');
  assert.match(s, /Run logs/);
  assert.match(s, /plan-check-line/);
  assert.match(s, /aria-expanded/);
  assert.match(s, /'false'/, 'the fold shut');
  assert.match(s, /'true'/, 'and opened');
  assert.match(s, /scrollWidth/, 'no sideways scroll');
});

test('slice 5: it reads the tab in plain wording, with no requirement id on screen', () => {
  const s = section();
  assert.match(s, /\/api\/answerer|lead: 'product'/);
  assert.match(s, /lead: 'product'|'product'/, 'a plain-wording lead');
  assert.match(s, /R-\[a-z\]\+-\\d\+/, 'no requirement id on screen');
});

test('slice 5: the shots are compared with the README\'s stills, read from STILLS_DIR', () => {
  const s = src();
  assert.match(s, /STILLS_DIR/);
  for (const still of ['wave6-log-tab-plain', 'D-E-log-quiet-plain-420-light', 'E-log-folds-open']) assert.ok(section().includes(still), still);
});

// ── Slice 17 (R-arch-4, D7, R-qa-11): a feature saved before the rename shows the old skip line in the new words ───────
const OLD_SKIP = 'Prototype skipped · no screen requirements';
const NEW_SKIP = 'Prototype skipped · no criteria with a screen';

test('slice 17: it seeds one recorded prototype event with the old skip line, newer than the 24 base merges', () => {
  const s = section();
  assert.ok(s.includes(OLD_SKIP), 'the old stored sentence');
  assert.match(s, /source: 'prototype'/, 'a recorded prototype event');
  assert.match(s, /kind: 'event'[^\n]*source: 'prototype'|source: 'prototype'[^\n]*kind: 'event'/, 'an event, not a decision');
});

test('slice 17: it checks the new words on the Log tab and on the feature page\'s step log', () => {
  const s = section();
  assert.ok(s.includes(NEW_SKIP), 'the sentence in the criteria words');
  assert.match(s, /\.shape-feature-logtab/, 'the Log tab');
  assert.match(s, /\.gpage-steplog/, 'the feature page\'s step log, read by its own selector');
});

test('slice 17: it reads the saved skip row back byte-equal after the page drew it', () => {
  const s = section();
  assert.match(s, /SELECT text FROM pipeline_events/, 'the saved row is read back');
  assert.match(s, /read[s]? back byte-equal|byte-equal/, 'and compared byte for byte');
});
