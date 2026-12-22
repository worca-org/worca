// ui/public/feature-pull/modal.mjs — the document modal adapter the feature picker and the chat's two-choice dialogs
// open on where the page has no modal of its own (New Run, Chat). `createDocumentModal({ document })` returns
// `{ open(card, { trigger, first, canClose, onClose }), close(restore) }`: the card goes into a
// `.viewer-modal.req-dlg-wrap` wrapper on `document.body` under a 'form' guard, so a backdrop click never closes it
// (a refusal or a stray double-click keeps the overlay up), Escape closes it unless `canClose()` says a submit is out,
// Tab stays inside the card, and focus goes back to `trigger` on close. `onClose` fires exactly once, however it closes.

import { guardModal, focusables, trapTab } from '../modal-guard.mjs';

export function createDocumentModal({ document: doc = globalThis.document } = {}) {
  let current = null;   // { wrap, guard, trigger, onClose }

  function close(restore = true) {
    const cur = current;
    if (!cur) return;
    current = null;
    cur.guard.release();
    cur.wrap.remove();
    const { trigger } = cur;
    if (restore && trigger && trigger.isConnected && typeof trigger.focus === 'function') trigger.focus();
    if (typeof cur.onClose === 'function') cur.onClose();
  }

  function open(card, { trigger = null, first = null, canClose, onClose } = {}) {
    close(false);
    const wrap = doc.createElement('div');
    wrap.className = 'viewer-modal req-dlg-wrap';
    wrap.append(card);

    trapTab(wrap);

    const guard = guardModal(wrap, {
      kind: 'form',
      close: () => close(true),
      busy: () => (typeof canClose === 'function' ? !canClose() : false),
      isDirty: () => false,   // Escape closes at once; the overlay owns its own unsaved-note handling
    });
    current = { wrap, guard, trigger, onClose };
    doc.body.append(wrap);
    guard.opened();
    const target = first && wrap.contains(first) ? first : focusables(wrap)[0];
    target?.focus?.();
  }

  return { open, close };
}
