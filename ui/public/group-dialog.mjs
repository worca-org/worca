// ui/public/group-dialog.mjs — the group dialog shared by the Runs list and the Chats column (Add to group, issue #948
// slice 3): New group (Select › Group N, or Add to group… › New group) and Rename group (a chat group row's ⋯). The
// shared dialog anatomy (dialog-layout.mjs), built the way keys-sheet.mjs builds its sheet. While smartRunNaming is on,
// the name field takes Smart run naming's states (smart-naming.mjs createSuggestedName: shimmer, Suggested chip, Suggest
// again ⌥R, Clear); off, a plain field. ⌘↵ saves, Esc closes (a typed name asks first) and hands the focus back.
// `adapter` is the list's routes:
// { suggest(signal), create({ name, nameSource }), rename?(id, { name, nameSource }) }, each answering parsed JSON,
// { error } on a refusal or { aborted: true }. Its classes and ids keep the .chat-group-* names it had in the Chats column.
import { failedTitle } from './action-errors.mjs';
import { layoutDialog } from './dialog-layout.mjs';
import { createSuggestedName } from './smart-naming.mjs';
import { keyHint, isMac } from './list-keys.mjs';
import { button, h } from './dom.mjs';
import { openModal } from './modal-guard.mjs';

export const GROUP_NAME_MAX = 120;   // the stores' group name limit (CHAT_GROUP_NAME_MAX, run-groups.mjs)

export function openGroupDialog({ doc, mode = 'create', group = null, count = 0, noun = 'chat', suggestOn = false, adapter, icon,
  opener = null, fallback = null, onDone = () => {} }) {
  const win = doc.defaultView;
  const mac = isMac(win);
  const el = (tag, cls, text) => h(doc, tag, cls, text);
  const rename = mode === 'rename';

  const modal = el('div', 'viewer-modal chat-group-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'chat-group-title');
  const card = el('div', 'card chat-group-dlg');
  const title = el('h2', 'chat-group-title', rename ? 'Rename group' : 'New group');
  title.id = 'chat-group-title';
  const sub = rename ? null : el('p', 'chat-group-sub', `${count} ${noun}${count === 1 ? '' : 's'}`);
  const label = el('label', 'chat-group-label', 'Name');
  label.htmlFor = 'chat-group-name';
  const chipSlot = el('span', 'sn-chip-slot');
  label.append(chipSlot);
  const adorn = el('div', 'sn-adorn');
  const input = el('input', 'input');
  input.id = 'chat-group-name';
  input.maxLength = GROUP_NAME_MAX;
  input.autocomplete = 'off';
  input.placeholder = 'Group name';
  adorn.append(input);
  let retry = null, clear = null;
  if (suggestOn) {
    const acts = el('span', 'sn-actions');
    retry = button(doc, null, { cls: 'sn-btn' });
    retry.setAttribute('aria-label', 'Suggest again');
    retry.title = `Suggest again (${keyHint(['alt', 'R'], mac)})`;
    clear = button(doc, null, { cls: 'sn-btn' });
    clear.setAttribute('aria-label', 'Clear suggestion');
    clear.title = 'Clear suggestion';
    acts.append(retry, clear);
    adorn.append(acts);
  }
  const hint = el('p', 'hint chat-group-hint');
  hint.setAttribute('aria-live', 'polite');   // "Suggesting a name…" and the Suggested hint are read out
  const err = el('p', 'chat-group-err');
  err.setAttribute('role', 'alert');
  err.hidden = true;
  const actions = el('div', 'chat-group-foot');
  const cancel = button(doc, 'Cancel', { variant: 'quiet' });
  const ok = button(doc, rename ? 'Rename' : 'Create group', { variant: 'primary' });
  ok.title = keyHint(['mod', 'Enter'], mac);
  actions.append(cancel, ok);
  card.append(...[title, sub, label, adorn, hint, err, actions].filter(Boolean));
  layoutDialog(card, { head: [title], foot: [err, actions] });
  modal.append(card);

  const field = suggestOn ? createSuggestedName({ doc, input, chipSlot, hint, retry, clear, icon,
    suggest: (signal) => adapter.suggest(signal) }) : null;
  if (rename) { input.value = group.name; field?.keep(); }
  else if (field && count > 0) void field.run();

  let busy = false;
  async function save() {
    if (busy) return;
    const name = input.value.replace(/\s+/g, ' ').trim();
    if (!name) { err.textContent = 'Name the group.'; err.hidden = false; input.focus(); return; }
    // An untouched suggestion saves as suggested; a Rename that kept the name keeps its source.
    const nameSource = field && field.state() === 'suggested' ? 'suggested'
      : rename && name === group.name ? (group.nameSource || 'user') : 'user';
    busy = true;
    ok.disabled = true;
    const r = rename ? await adapter.rename(group.id, { name, nameSource }) : await adapter.create({ name, nameSource });
    busy = false;
    if (!modal.isConnected) return;
    if (!r || r.error || !r.group) {
      ok.disabled = false;
      err.textContent = `${failedTitle(r?.status, 'Could not save the group.', 'The group may not have been saved.')}${r && r.error ? ` ${r.error}` : ''}`;
      err.hidden = false;
      input.focus();
      return;
    }
    done();
    onDone(r.group, r);
  }
  // Only a typed name is a change: a suggested one, or the empty field a new suggestion waits in, is nobody's typing.
  const { guard, done: leave } = openModal(doc, { kind: 'form', modal, card, close: done, opener, fallback, first: input,
    busy: () => busy, isDirty: () => guard.changed() && (!field || field.state() === 'edited') });
  function done() {
    win.removeEventListener('keydown', onKey, true);
    field?.dispose();
    leave();
  }
  function onKey(e) {
    if (!guard.isTop()) return;   // the "Discard changes?" question has the keys
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.isComposing) { e.preventDefault(); void save(); return; }
    if (field && e.altKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyR') { e.preventDefault(); void field.run(); }
  }
  win.addEventListener('keydown', onKey, true);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.isComposing) { e.preventDefault(); void save(); } });
  input.addEventListener('input', () => { err.hidden = true; });
  cancel.addEventListener('click', () => guard.cancel());
  ok.addEventListener('click', () => { void save(); });
  return { el: modal, close: done };
}
