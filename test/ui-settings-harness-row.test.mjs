// test/ui-settings-harness-row.test.mjs — Settings › General › Harness (the default harness and "Use only…"), and the
// design gate card's "Use Claude" while Claude is off. jsdom, no server.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { renderHarnessRow, harnessDefaultBody, harnessUseOnlyBody } from '../ui/public/engine-settings-view.mjs';
import { CARDS } from '../ui/public/settings-index.mjs';
import { ENGINE_NAMES, engineLabel } from '../src/shared/engine-switch.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';
import { buildDesignGateCard } from '../ui/public/design/gate-card.mjs';
import { setEngineLocks } from '../ui/public/engine-locks.mjs';

const trackDom = useDomRelease(afterEach);
const hostOf = () => trackDom(new JSDOM('<div id="h"></div>'));

test('harnessDefaultBody / harnessUseOnlyBody: one POST body each; "only" turns every other harness off', () => {
  assert.deepEqual(harnessDefaultBody('opencode'), { runEngine: 'opencode' });
  const only = harnessUseOnlyBody('opencode');
  assert.equal(only.runEngine, 'opencode');
  assert.deepEqual(only.enginesOff, ENGINE_NAMES.filter((e) => e !== 'opencode'));
  assert.ok(!only.enginesOff.includes('opencode'), 'the default is never in the off list');
});

test('renderHarnessRow: a default select over every harness, an off one marked and not pickable; the default is selected', () => {
  const dom = hostOf();
  const host = dom.window.document.getElementById('h');
  renderHarnessRow(host, { defaultEngine: 'codex', enginesOff: ['gemini'], onSave: () => {} });
  const select = host.querySelector('select.harness-default');
  assert.deepEqual([...select.options].map((o) => o.value), ENGINE_NAMES);
  assert.equal(select.value, 'codex');
  const gemini = select.querySelector('option[value="gemini"]');
  assert.equal(gemini.disabled, true);
  assert.match(gemini.textContent, /off/i);
  assert.equal(select.querySelector('option[value="claude"]').disabled, false);
});

const menuRows = (doc) => [...doc.querySelectorAll('.wfv-menu [role^="menuitem"]')].map((b) => ({
  label: b.querySelector('.wfv-menu-l').textContent, hint: b.querySelector('.wfv-menu-hint')?.textContent || '', disabled: b.disabled, el: b }));

test('renderHarnessRow: changing the default saves { runEngine }; "Use only…" lists the harnesses and a pick saves runEngine plus every other harness off, once', () => {
  const dom = hostOf();
  const doc = dom.window.document;
  const host = doc.getElementById('h');
  const saves = [];
  renderHarnessRow(host, { defaultEngine: 'claude', enginesOff: [], onSave: (body) => saves.push(body) });
  const select = host.querySelector('select.harness-default');
  select.value = 'opencode';
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.deepEqual(saves, [{ runEngine: 'opencode' }]);
  const btn = host.querySelector('button.harness-only');
  assert.deepEqual([btn.textContent, btn.getAttribute('aria-haspopup')], ['Use only…', 'menu']);
  btn.click();
  assert.deepEqual(menuRows(doc).map((r) => r.label), ENGINE_NAMES.map((e) => engineLabel(e)), 'one row per harness');
  menuRows(doc).find((r) => r.label === engineLabel('codex')).el.click();
  assert.equal(saves.length, 2, 'one POST for the pick');
  assert.deepEqual(saves[1], { runEngine: 'codex', enginesOff: ENGINE_NAMES.filter((e) => e !== 'codex') });
});

test('renderHarnessRow: "Use only…" offers an Off harness (it is turned on), greys one that is not ready or locked, and hands the pick to the host (M12)', () => {
  const dom = hostOf();
  const doc = dom.window.document;
  const host = doc.getElementById('h');
  const saves = []; const only = [];
  renderHarnessRow(host, { defaultEngine: 'claude', enginesOff: ['copilot'], notReady: { codex: 'Not installed' }, locked: { gemini: 'the broker is on' },
    onSave: (b) => saves.push(b), onUseOnly: (e) => only.push(e) });
  host.querySelector('button.harness-only').click();
  const row = (e) => menuRows(doc).find((r) => r.label === engineLabel(e));
  assert.deepEqual([row('copilot').disabled, row('copilot').hint], [false, 'Off · turns on']);
  assert.deepEqual([row('codex').disabled, row('codex').hint], [true, 'Not installed']);
  assert.deepEqual([row('gemini').disabled, row('gemini').hint], [true, 'Locked']);
  assert.deepEqual([row('claude').disabled, row('claude').hint], [false, '']);
  row('copilot').el.click();
  assert.deepEqual(only, ['copilot']);
  assert.deepEqual(saves, [], 'the host posts (its confirm and Undo); the row posts nothing');
});

test('renderHarnessRow: in "Use only…" the harness that already is the only one on is greyed', () => {
  const dom = hostOf();
  const doc = dom.window.document;
  const host = doc.getElementById('h');
  renderHarnessRow(host, { defaultEngine: 'opencode', enginesOff: ENGINE_NAMES.filter((e) => e !== 'opencode'), onSave: () => {} });
  host.querySelector('button.harness-only').click();
  const oc = menuRows(doc).find((r) => r.label === engineLabel('opencode'));
  assert.deepEqual([oc.disabled, oc.hint], [true, 'Already the only one on']);
});

test('Settings › General carries the Harness card at Simple, catalogued with its words', () => {
  const doc = new JSDOM(readIndexHtml()).window.document;
  const card = doc.getElementById('harness-settings-card');
  assert.ok(card, 'the card');
  assert.equal(card.closest('.settings-pane').dataset.tab, 'general');
  assert.equal(card.dataset.minLevel, 'simple');
  assert.equal(card.querySelector('h2').textContent.trim(), 'Harness');
  assert.ok(card.querySelector('#harness-root'));
  const entry = CARDS.find((c) => c.id === 'harness-settings-card');
  assert.equal(entry.tab, 'general');
  assert.equal(entry.min, 'simple');
  assert.ok(entry.alts.includes('engine') && entry.alts.includes('default harness'));
});

// ---- the design gate card -------------------------------------------------------------------------------------------
function gateRig({ claudeOff } = {}) {
  const dom = trackDom(new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' }));
  const doc = dom.window.document;
  const ctx = { doc, postCard: async () => ({}), ...(claudeOff === undefined ? {} : { claudeOff: () => claudeOff }) };
  const block = { id: 'card_00000001', state: 'gated', card: { type: 'design-gate', kind: 'pitch', engine: 'codex', label: 'OpenAI Codex', overridable: true, reasons: ['r'], notes: [] } };
  const built = buildDesignGateCard(block, ctx);
  doc.body.append(built.el);
  doc.querySelector('[data-ds-gate-review]').click();
  return [...doc.querySelectorAll('.dz-gate-modal button')].map((b) => b.textContent);
}

test('design gate card: "Use Claude" shows while Claude is on, and is hidden while Claude is off', () => {
  assert.ok(gateRig({ claudeOff: false }).includes('Use Claude'));
  const off = gateRig({ claudeOff: true });
  assert.ok(!off.includes('Use Claude'));
  assert.ok(off.includes('Allow unguarded'), 'the rest of the dialog is unchanged');
});

test('design gate card: with no claudeOff in the context and no lock on Claude, "Use Claude" shows', () => {
  setEngineLocks([]);
  assert.ok(gateRig().includes('Use Claude'));
});
