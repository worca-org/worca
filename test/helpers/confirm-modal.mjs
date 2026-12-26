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

export async function cancelDialog(window) {
  const doc = window.document;
  await tick();
  doc.getElementById('confirm-cancel').click();
  await tick();
}

export function dialogChoices(window) {
  return [...window.document.querySelectorAll('#confirm-fields .confirm-choices input[type="radio"]')].map((i) => ({
    value: i.value, checked: i.checked, disabled: i.disabled, title: i.closest('label').querySelector('b').textContent,
  }));
}

export async function confirmChoice(window, value, values = {}) {
  await tick();
  const input = window.document.querySelector(`#confirm-fields .confirm-choices input[type="radio"][value="${value}"]`);
  assert.ok(input, `the dialog has no choice "${value}"`);
  input.checked = true;
  return confirmDialog(window, values);
}

export function dialogText(window) {
  const doc = window.document;
  return {
    title: doc.getElementById('confirm-title').textContent,
    message: doc.getElementById('confirm-message').textContent,
    confirmLabel: doc.getElementById('confirm-ok').textContent,
  };
}
