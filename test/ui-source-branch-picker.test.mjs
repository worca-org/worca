// test/ui-source-branch-picker.test.mjs — ui/public/source-branch-picker.mjs: the Fixed branch select of the project
// Settings row (local + "Remote only" groups from GET /api/branches?fresh=1) and remoteOnlyNames, moved here from app.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountFixedBranchPicker, remoteOnlyNames } from '../ui/public/source-branch-picker.mjs';

const tick = () => new Promise((r) => setTimeout(r, 0));
const mount = async (answer, own = null, { show = true } = {}) => {
  const { window } = new JSDOM('<!doctype html><div id="line"></div>');
  const urls = [];
  const line = window.document.getElementById('line');
  const picker = mountFixedBranchPicker(line, { projectDir: '/repos/proj', own, fetchFn: async (u) => { urls.push(u); return answer; } });
  if (show) picker.setVisible(true);
  await tick(); await tick();
  return { line, picker, urls };
};
const ok = (body) => ({ ok: true, json: async () => body });
const DATA = { branches: ['main', 'dev'], current: 'main', remote: { name: 'origin', branches: ['main', 'release/x'] } };

test('remoteOnlyNames: remote branches with no local twin', () => {
  assert.deepEqual(remoteOnlyNames(DATA), ['release/x']);
  assert.deepEqual(remoteOnlyNames({ branches: ['a'] }), []);
  assert.deepEqual(remoteOnlyNames(null), []);
});

test('asks for the branch list only when first shown, and only once', async () => {
  const { line, picker, urls } = await mount(ok(DATA), 'dev', { show: false });
  assert.deepEqual(urls, [], 'a project on another mode never asks');
  assert.equal(line.querySelector('.select-wrap').hidden, true);
  picker.setVisible(true); picker.setVisible(false); picker.setVisible(true);
  await tick(); await tick();
  assert.equal(urls.length, 1);
  assert.equal(picker.read(), 'dev');
});

test('an answer for a select that left the page is dropped; names the setting cannot store are not offered', async () => {
  const gone = await mount(ok(DATA), null, { show: false });
  gone.picker.setVisible(true); gone.line.replaceChildren();
  await tick(); await tick();
  assert.equal(gone.picker.select.options[0].textContent, 'Loading branches…');
  const odd = await mount(ok({ branches: ['main', 'wip@home'], remote: { name: 'origin', branches: ['é'] } }));
  assert.deepEqual([...odd.picker.select.querySelectorAll('optgroup option')].map((o) => o.value), ['main']);
});

test('fills local and Remote only groups from the fresh branch list; hidden until shown; picking marks it dirty', async () => {
  const { line, picker, urls } = await mount(ok(DATA), 'dev');
  assert.deepEqual(urls, ['/api/branches?projectDir=%2Frepos%2Fproj&fresh=1']);
  const groups = [...line.querySelectorAll('optgroup')].map((g) => [g.label, [...g.querySelectorAll('option')].map((o) => o.textContent)]);
  assert.deepEqual(groups, [['Branches', ['main', 'dev']], ['Remote only', ['release/x (on origin)']]]);
  assert.equal(line.querySelector('.select-wrap').hidden, false);
  assert.equal(picker.read(), 'dev');
  assert.equal(picker.dirty(), false);
  picker.select.value = 'release/x'; picker.select.dispatchEvent(new line.ownerDocument.defaultView.Event('change'));
  assert.deepEqual([picker.read(), picker.dirty()], ['release/x', true]);
});

test('a stored name that is not in the list shows "(not found)", selected', async () => {
  const { picker } = await mount(ok(DATA), 'gone/x');
  assert.equal(picker.read(), 'gone/x');
  assert.equal(picker.select.selectedOptions[0].textContent, 'gone/x (not found)');
});

test('a failed load shows the failed line in the only option, and keeps a stored name', async () => {
  const failed = await mount({ ok: false, json: async () => ({}) });
  assert.equal(failed.picker.select.options[0].textContent, 'Could not load the branches.');
  assert.equal(failed.picker.read(), null);
  const kept = await mount({ ok: false, json: async () => ({}) }, 'release/x');
  assert.equal(kept.picker.read(), 'release/x');
});
