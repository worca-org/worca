
export function pressEscape(win, target = win.document) {
  target.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}
export const discardPrompt = (doc) => doc.querySelector('dialog.discard-modal[open]');
export function discardChanges(doc) { discardPrompt(doc).querySelector('.discard-go').click(); }
