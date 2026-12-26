import { layoutDialog } from '../dialog-layout.mjs';
import { guardModal } from '../modal-guard.mjs';
import { button, h as el } from '../dom.mjs';

let seq = 0;

export function openEngineGateDialog({ doc, label, overridable, reasons = [], notes = [], onAllow, onClaude, onCancel }) {
  const make = (tag, cls, text) => el(doc, tag, cls, text);
  const lines = (list) => (Array.isArray(list) ? list.filter((t) => typeof t === 'string' && t) : []);
  const name = String(label);

  const card = make('div', 'card dz-gate-card');
  const h = make('h2', null, overridable ? `Build on ${name}?` : `${name} cannot build designs`);
  h.id = `dz-gate-title-${++seq}`;
  card.append(h);
  for (const text of [...lines(reasons), ...lines(notes)]) card.append(make('p', 'confirm-message', text));
  const actions = make('div', 'confirm-actions');
  card.append(actions);
  layoutDialog(card, { head: [h], foot: [actions] });
  const modal = make('div', 'viewer-modal confirm-modal dz-gate-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', h.id);
  modal.append(card);

  const opener = doc.activeElement;
  let open = true;
  let guard = null;
  function close() {
    if (!open) return;
    open = false;
    guard.release();
    modal.remove();
    if (opener && opener !== doc.body && opener.isConnected) opener.focus?.();
  }
  const choose = (handler) => () => {
    if (!open) return;
    close();
    if (typeof handler === 'function') handler();
  };
  const cancel = button(doc, 'Cancel', { cls: 'btn', onClick: choose(onCancel) });
  actions.append(cancel);
  if (typeof onClaude === 'function') actions.append(button(doc, 'Use Claude', { cls: overridable ? 'btn' : 'btn btn-primary',
    onClick: choose(onClaude) }));
  if (overridable) actions.append(button(doc, 'Allow unguarded', { variant: 'primary', onClick: choose(onAllow) }));

  guard = guardModal(modal, { kind: 'decision', close: choose(onCancel) });
  doc.body.append(modal);
  guard.opened();
  cancel.focus();
  return { close };
}
