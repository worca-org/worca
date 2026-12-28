import { test } from 'node:test';
import assert from 'node:assert/strict';
import { limitResetAt } from '../src/core/recoverable-error.mjs';
import { limitResumeDecision } from '../src/core/limit-resume.mjs';

const NOW = Date.parse('2026-10-11T11:00:00Z');
const TZ = 'Europe/Sofia';
const at = (msg, now = NOW, tz = TZ) => limitResetAt(msg, { now, tz });
const iso = (s) => Date.parse(s);

test('clock times: today when still ahead, tomorrow when past', () => {
  assert.equal(at("You've hit your session limit · resets 6pm"), iso('2026-10-11T15:00Z'));
  assert.equal(at("You've hit your session limit · resets 6:30pm (Europe/Sofia)"), iso('2026-10-11T15:30Z'));
  assert.equal(at("You've hit your session limit · resets 11am"), iso('2026-10-12T08:00Z'));
  assert.equal(at("You've hit your session limit · resets 6pm (America/New_York)"), iso('2026-10-11T22:00Z'));
  assert.equal(at('quota resets at 02:00'), iso('2026-10-11T23:00Z'));
});


test('when a paused run may go on by itself after a usage limit', () => {
  const HOUR = 3_600_000;
  const MARGIN = 5 * 60_000;
  const resetIn = (ms) => new Date(NOW + ms).toISOString();
  const pause = (over) => ({ pauseReason: 'usage_limit', limitResetAt: resetIn(2 * HOUR), ...over });
  for (const [state, enabled, rp, at] of [
    ['the setting is off', false, pause(), null],
    ['no pause', true, null, null],
    ['a cost limit', true, pause({ pauseReason: 'cost_total' }), null],
    ['a model that waits for a yes', true, pause({ pauseReason: 'model_confirm' }), null],
    ['no reset time', true, pause({ limitResetAt: undefined }), null],
    ['an unreadable reset time', true, pause({ limitResetAt: 'soon' }), null],
    ['a third automatic resume behind it', true, pause({ autoLimitResumes: 3 }), null],
    ['two automatic resumes behind it', true, pause({ autoLimitResumes: 2 }), NOW + 2 * HOUR + MARGIN],
    ['a reset ahead', true, pause(), NOW + 2 * HOUR + MARGIN],
    ['a reset one minute ago', true, pause({ limitResetAt: resetIn(-60_000) }), NOW - 60_000 + MARGIN],
    ['a reset long past', true, pause({ limitResetAt: resetIn(-9 * HOUR) }), NOW],
  ]) {
    const d = limitResumeDecision({ enabled, rp, now: NOW });
    assert.deepEqual([!!d.schedule, d.at ?? null], [at !== null, at], state);
  }
});
