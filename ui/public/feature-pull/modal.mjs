import { guardModal, focusables, trapTab } from '../modal-guard.mjs';

export function createDocumentModal({ document: doc = globalThis.document } = {}) {
  let current = null;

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
      isDirty: () => false,
    });
    current = { wrap, guard, trigger, onClose };
    doc.body.append(wrap);
    guard.opened();
    const target = first && wrap.contains(first) ? first : focusables(wrap)[0];
    target?.focus?.();
  }

  return { open, close };
}
