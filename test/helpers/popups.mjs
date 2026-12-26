import { guardModal } from '../../ui/public/modal-guard.mjs';

export function backdropClick(win, modal) {
  modal.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  modal.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
}
export function dragOut(win, from, modal) {
  from.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  modal.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
}
export function pressEscape(win, target = win.document) {
  target.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}
export const discardPrompt = (doc) => doc.querySelector('dialog.discard-modal[open]');
export function keepEditing(doc) { discardPrompt(doc).querySelector('.discard-keep').click(); }
export function discardChanges(doc) { discardPrompt(doc).querySelector('.discard-go').click(); }
export function openTypedForm(doc) {
  const modal = doc.createElement('div');
  modal.className = 'viewer-modal';
  modal.innerHTML = '<div class="card"><input type="text"></div>';
  doc.body.append(modal);
  guardModal(modal).opened();
  const field = modal.querySelector('input');
  field.value = 'typed by hand';
  field.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }));
  return { modal, field, close: () => modal.remove() };
}
