import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initVerdict } from '../src/core/model-guard.mjs';

const premium = (id) => /^claude-fable-/.test(id);
const routed = (id) => id === 'gw-routed';
const CASES = [
  ['the engine names no model', { requested: 'claude-opus-5-5' }, true],
  ['a premium model nobody chose', { init: 'claude-fable-5-2', source: null }, false],
  ['the same, confirmed by a person', { init: 'claude-fable-5-2', source: null, confirmed: ['claude-fable-5-2'] }, true],
  ['another premium model was confirmed', { init: 'claude-fable-5-1', source: null, confirmed: ['claude-fable-5-2'] }, false],
  ['a person lets Claude Code decide', { init: 'claude-fable-5-2', source: 'cli-decides' }, true],
  ['another model than asked for', { init: 'claude-sonnet-5-5', requested: 'claude-opus-5-5', source: 'project' }, false],
  ['the asked model with a date', { init: 'claude-opus-5-5-20261001', requested: 'claude-opus-5-5', source: 'project' }, true],
  ['the asked model without its long window mark', { init: 'claude-opus-4-8', requested: 'claude-opus-4-8[1m]', source: 'project' }, true],
  ['an alias was asked for', { init: 'claude-fable-5-2', requested: 'opus', source: 'project' }, true],
  ['a routed model was asked for', { init: 'claude-sonnet-5-5', requested: 'gw-routed', source: 'project' }, true],
  ['a premium model Worca picked by itself', { init: 'claude-fable-5-2', requested: 'claude-fable-5-2', source: 'auto' }, false],
  ['a premium model from the project', { init: 'claude-fable-5-2', requested: 'claude-fable-5-2', source: 'project' }, true],
  ['a premium model with no known source', { init: 'claude-fable-5-2', requested: 'claude-fable-5-2' }, false],
  ['the id sent for a plugin model', { init: 'claude-opus-5-5', requested: 'plugin-opus', wire: 'claude-opus-5-5', source: 'project' }, true],
  ['another id than the one sent', { init: 'claude-sonnet-5-5', requested: 'plugin-opus', wire: 'claude-opus-5-5', source: 'project' }, false],
  ['another id and none was sent', { init: 'claude-opus-5-5', requested: 'plugin-opus', source: 'project' }, false],
  ['the plugin id itself', { init: 'plugin-opus', requested: 'plugin-opus', wire: 'claude-opus-5-5', source: 'project' }, true],
  ['a premium id behind a plugin model nobody chose', { init: 'claude-fable-5-2', requested: 'plugin-x', wire: 'claude-fable-5-2', source: 'auto' }, false],
];

test('a step pauses when the engine started a model nobody asked for or a premium model nobody chose', () => {
  const got = CASES.map(([name, given]) => { const { ok, pause, model } = initVerdict({ step: 'Plan', premium, routed, ...given }); return { name, ok, pause, model }; });
  assert.deepEqual(got, CASES.map(([name, { init }, starts]) => (starts ? { name, ok: true, pause: undefined, model: undefined } : { name, ok: undefined, pause: true, model: init })));
});
