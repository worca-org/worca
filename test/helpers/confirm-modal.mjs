import assert from 'node:assert/strict';
import { sleep } from './wait.mjs';

const tick = () => sleep(10);

export async function confirmDialog(window, values = {}) {
  const doc = window.document;
  await tick();
  const modal = doc.getElementById('confirm-modal');
  assert.ok(modal, 'no #confirm-modal in the page');
  assert.equal(modal.classList.contains('hidden'), false, 'the confirm modal did not open');
  for (const [id, value] of Object.entries(values)) {
    const input = doc.getElementById(`confirm-f-${id}`);
    assert.ok(input, `the dialog has no field "${id}"`);
    input.value = value;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  }
  const ok = doc.getElementById('confirm-ok');
  assert.equal(ok.disabled, false, 'OK is still disabled — a required field is empty');
  const message = doc.getElementById('confirm-message').textContent;
  ok.click();
  await tick();
  return message;
}
