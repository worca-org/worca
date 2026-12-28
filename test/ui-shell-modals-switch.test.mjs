import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { createModals } from '../ui/public/shell/modals.mjs';

const page = usePage({ beforeEach, afterEach });
const $ = (sel) => page.$(sel);

const CONFIRM = `<div id="confirm-modal" class="viewer-modal hidden"><div class="card"><h2 id="confirm-title"></h2><p id="confirm-message"></p>
  <div id="confirm-fields"></div><label id="confirm-check-wrap" class="hidden"><input type="checkbox" id="confirm-check"><span id="confirm-check-label"></span></label>
  <button id="confirm-cancel"></button><button id="confirm-ok"></button></div></div>`;

function rig() {
  page.body(CONFIRM);
  const host = { confirmModal: $('#confirm-modal'), confirmTitle: $('#confirm-title'), confirmMessage: $('#confirm-message'), confirmFields: $('#confirm-fields'),
    confirmCheckboxWrap: $('#confirm-check-wrap'), confirmCheckbox: $('#confirm-check'), confirmCheckboxLabel: $('#confirm-check-label'), confirmCancel: $('#confirm-cancel'), confirmOk: $('#confirm-ok') };
  return { modals: createModals({ host }), host };
}
const fields = [{ id: 'name', label: 'Name', value: 'x' }, { id: 'on', label: 'Turn it on', switch: true, hint: 'Help words' }];

test('a switch field renders the library switch with its hint and answers yes or an empty string', async () => {
  const { modals, host } = rig();
  const first = modals.promptModal({ title: 'T', fields });
  assert.ok($('.switch-row .switch'), 'the .switch component');
  assert.equal($('.switch-label').textContent, 'Turn it on');
  assert.equal($('#confirm-fields small.hint').textContent, 'Help words');
  assert.equal($('#confirm-f-on').checked, false);
  page.click(host.confirmOk);
  assert.deepEqual(await first, { name: 'x', on: '' });
  const second = modals.promptModal({ title: 'T', fields });
  $('#confirm-f-on').checked = true;
  page.click(host.confirmOk);
  assert.deepEqual(await second, { name: 'x', on: 'yes' });
});

test('a switch field can start on', async () => {
  const { modals, host } = rig();
  const ask = modals.promptModal({ title: 'T', fields: [{ id: 'on', label: 'L', switch: true, checked: true }] });
  assert.equal($('#confirm-f-on').checked, true);
  page.click(host.confirmOk);
  assert.deepEqual(await ask, { on: 'yes' });
});
