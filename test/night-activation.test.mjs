import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nightState } from '../src/core/night/activation.mjs';
import { NIGHT_DEFAULTS } from '../src/core/night/config.mjs';

const at = (iso) => Date.parse(iso);

const W = { ...NIGHT_DEFAULTS, window: '22:00-07:00', timeZone: 'UTC', graceMinutes: 30 };
const DAY = at('2026-09-28T15:00:00Z'); const NIGHT = at('2026-09-28T23:00:00Z');
const st = (o) => nightState({ config: W, toggle: 'auto', optIn: false, override: 'auto', ...o });

test('precedence: run Never > run Answer now > Paused > I\'m away now', () => {
  assert.equal(st({ now: NIGHT, override: 'off', toggle: 'on', optIn: true }).eligible, false);
  assert.equal(st({ now: DAY, override: 'on', toggle: 'off' }).active, true);
  assert.equal(st({ now: NIGHT, toggle: 'off', optIn: true, config: { ...W, enabled: true } }).active, false);
  assert.equal(st({ now: NIGHT, toggle: 'off', optIn: true }).graceOn, false, 'paused: marked runs wait too');
});

