import { MEMORY_MAX_CHARS } from '../../../src/shared/memory-list.mjs';
import { makeButton } from '../button.mjs';
import { hx, setHidden, setText } from '../dom.mjs';
import { announce, withButton } from '../feedback.mjs';
import { icon } from '../icons.mjs';

const COUNT_FROM_CHARS = 131;
const REMOVED_SHOWN_MS = 30 * 86_400_000;
const PLACEHOLDER = 'One line, for example: Use pnpm, never npm.';
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const DAY_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
export function dateOf(value) {
  const [, year, month, day] = DAY_ONLY.exec(value) ?? [];
  return year ? new Date(Number(year), month - 1, Number(day)) : new Date(value);
}

export function shortDay(value, now = new Date()) {
  const date = dateOf(value);
  if (Number.isNaN(date.getTime())) return '';
  const day = `${date.getDate()} ${MONTHS[date.getMonth()].slice(0, 3)}`;
  return date.getFullYear() === now.getFullYear() ? day : `${day} ${date.getFullYear()}`;
}

const joined = (...parts) => parts.filter(Boolean).join(', ');
const sourceOf = ({ from, at }) => joined(from === 'hindsight' ? 'Hindsight' : 'You', shortDay(at));
export const countOf = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

const LEFT_OUT = [
  ['past', ({ max }) => `the list holds ${max}.`],
  ['long', () => `longer than ${MEMORY_MAX_CHARS} characters.`],
  ['secret', () => 'a key or password.'],
];
function leftOutSentence(why, n, reason) {
  const start = `${countOf(n, 'line')} ${n === 1 ? 'is' : 'are'} not loaded:`;
  if (why === 'past') return `${start} ${reason}`;
  if (why === 'long') return `${start} ${n === 1 ? 'it is' : 'they are'} ${reason}`;
  return `${start} ${n === 1 ? 'it looks' : 'they look'} like ${reason}`;
}
function notLoaded(list) {
  const sentences = LEFT_OUT.map(([why, reason]) => [why, list.left.filter((line) => line.why === why).length, reason(list)])
    .filter(([, n]) => n).map(([why, n, reason]) => leftOutSentence(why, n, reason));
  return list.damaged ? [`The memory file ${list.damaged} cannot be read. Repair or delete it.`, ...sentences] : sentences;
}

const isFixed = ({ was }) => !!was && was.by !== 'you';
const tagOf = (line) => (isFixed(line) ? 'Fixed' : line.from === 'hindsight' ? 'Hindsight' : null);
const stillShown = ({ by, at }) => by !== 'you' && Date.now() - Date.parse(at) < REMOVED_SHOWN_MS;

function growWithText(field) {
  if (globalThis.CSS?.supports?.('field-sizing', 'content')) return;
  field.style.height = 'auto';
  if (field.scrollHeight) field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
}

function arrange(host, wanted) {
  const keep = new Set(wanted);
  for (const node of [...host.children]) if (!keep.has(node)) node.remove();
  const focused = host.ownerDocument.activeElement;
  const pivot = Math.max(0, wanted.findIndex((node) => node.contains(focused)));
  let next = wanted[pivot]?.parentNode === host ? wanted[pivot] : null;
  if (wanted.length && !next) next = host.insertBefore(wanted[pivot], null);
  for (const node of wanted.slice(0, pivot).reverse()) {
    if (node.nextSibling !== next || node.parentNode !== host) host.insertBefore(node, next);
    next = node;
  }
  let last = wanted[pivot];
  for (const node of wanted.slice(pivot + 1)) {
    if (last.nextSibling !== node) host.insertBefore(node, last.nextSibling);
    last = node;
  }
}

let lists = 0;

export function createMemoryList(doc, { where, title, emptyText, write, runHref, onAction }) {
  lists += 1;
  const prefix = `memory-${where}-${lists}`;
  const editors = [];
  const rows = new Map();
  const open = new Set();
  const notes = new Map();
  let list = null;
  let undo = null;

  const count = hx(doc, 'span', { class: 'memory-count' });
  const name = hx(doc, 'button', { class: 'row-btn memory-jump', type: 'button' }, title, ' ', count);
  const addButton = makeButton(doc, { label: 'Add', icon: 'plus', size: 'small', variant: 'primary', data: { act: 'add' }, onClick: () => openNew() });
  addButton.setAttribute('aria-label', `Add memory: ${title}`);
  addButton.lastChild.append(hx(doc, 'span', { class: 'memory-word', text: ' memory' }));
  const head = hx(doc, 'div', { class: 'memory-head' }, hx(doc, 'h2', { class: 'section-title' }, name), addButton);
  const status = hx(doc, 'div', { class: 'memory-status', role: 'status' });
  const body = hx(doc, 'ul', { class: 'memory-rows', 'aria-label': title });
  const emptyRow = hx(doc, 'li', { class: 'card memory-row memory-empty', text: emptyText });

  const iconButton = (name, label, act, describedBy, onClick) => {
    const button = makeButton(doc, { icon: name, ariaLabel: label, size: 'small', variant: 'quiet', data: { act }, onClick: () => onClick(button) });
    button.title = label;
    button.setAttribute('aria-describedby', describedBy);
    return button;
  };
  const textButton = (label, act, describedBy, onClick) => {
    const button = makeButton(doc, { label, size: 'small', data: { act }, onClick: () => onClick(button) });
    if (describedBy) button.setAttribute('aria-describedby', describedBy);
    return button;
  };
  const noteLine = (text) => text && hx(doc, 'p', { class: 'hint err memory-note', role: 'status', text });

  async function change(method, path, sent) {
    const answer = await write(method, path, sent);
    list = answer.data.list ?? list;
    return answer;
  }

  const lineOf = (id) => list?.lines.find((line) => line.id === id) ?? null;
  const editorOf = (id) => editors.find((editor) => editor.id === id) ?? null;
  const newEditor = () => editors.find(({ isNew }) => isNew) ?? null;

  const buttonIn = (id, act) => [...(rows.get(id)?.el.querySelectorAll('[data-act]') ?? [])].find((node) => node.dataset.act === act);
  const lostFocus = () => !doc.activeElement || doc.activeElement === doc.body;
  function focusOn(id, ...acts) {
    const wanted = acts.map((act) => buttonIn(id, act)).find(Boolean) ?? addButton;
    (wanted.disabled ? name : wanted).focus();
  }

  function detailsOfFix(line, moreId) {
    const { text, why, by, at } = line.was;
    return hx(doc, 'div', { class: 'memory-more', id: moreId },
      hx(doc, 'div', {}, hx(doc, 's', { text }), hx(doc, 'p', { class: 'hint', text: why }), hx(doc, 'p', { class: 'hint', text: joined(`Fixed by ${by}`, shortDay(at)) })),
      textButton('Change back', 'back', `${prefix}-${line.id}`, (button) => goBack(line, button)));
  }
  function detailsOfRemoval(line, moreId) {
    return hx(doc, 'div', { class: 'memory-more', id: moreId },
      hx(doc, 'div', {}, hx(doc, 'p', { class: 'hint', text: line.why }), hx(doc, 'p', { class: 'hint', text: joined(`Removed by ${line.by}`, shortDay(line.at)) })),
      textButton('Bring back', 'back', `${prefix}-${line.id}`, (button) => goBack(line, button)));
  }
  function detailsOfProof(line, moreId) {
    const runs = line.proof.map(({ runId, title: runTitle, finding }) => {
      const href = runTitle && runHref(runId);
      return hx(doc, 'li', {},
        hx(doc, 'div', {}, hx(doc, 'p', { class: 'memory-run', text: runTitle || runId }), finding && hx(doc, 'p', { class: 'hint', text: finding })),
        href && makeButton(doc, { label: 'Open run', ariaLabel: `Open run: ${runTitle}`, size: 'small', href }));
    });
    return hx(doc, 'div', { class: 'memory-more memory-proof', id: moreId },
      hx(doc, 'p', { class: 'hint', text: joined(`Seen in ${countOf(line.proof.length, 'run')}`, `added ${shortDay(line.at)}`) }),
      runs.length > 0 && hx(doc, 'ul', { class: 'memory-runs' }, runs));
  }

  function tagButton(id, label, moreId) {
    const button = makeButton(doc, { label, size: 'small', hook: 'memory-tag', data: { act: 'more' }, onClick: () => toggle(id) });
    button.append(icon(doc, 'chevron-down', 12));
    button.setAttribute('aria-expanded', String(open.has(id)));
    if (open.has(id)) button.setAttribute('aria-controls', moreId);
    button.setAttribute('aria-describedby', `${prefix}-${id}`);
    return button;
  }

  function partsOfLine(line) {
    const { id } = line;
    const [textId, moreId, tag] = [`${prefix}-${id}`, `${prefix}-${id}-more`, tagOf(line)];
    const details = tag && open.has(id) && (tag === 'Fixed' ? detailsOfFix : detailsOfProof)(line, moreId);
    return [
      hx(doc, 'p', { class: 'memory-text', id: textId, text: line.text }),
      tag && tagButton(id, tag, moreId),
      iconButton('pencil', 'Change this line', 'edit', textId, () => openEditor(line)),
      iconButton('trash', 'Forget this line', 'forget', textId, (button) => forget(line, button)),
      details, noteLine(notes.get(id)),
    ];
  }
  function partsOfRemoved(line) {
    const { id } = line;
    const [textId, moreId] = [`${prefix}-${id}`, `${prefix}-${id}-more`];
    return [
      hx(doc, 'p', { class: 'memory-text', id: textId }, hx(doc, 's', { text: line.text })),
      tagButton(id, 'Removed', moreId),
      open.has(id) && detailsOfRemoval(line, moreId), noteLine(notes.get(id)),
    ];
  }

  function rowFor(line, { isRemoved = false } = {}) {
    const { id } = line;
    if (!rows.has(id)) rows.set(id, { el: hx(doc, 'li', { class: 'card memory-row', 'data-line': id }), shown: '' });
    const row = rows.get(id);
    const shown = JSON.stringify([isRemoved, line, open.has(id), notes.get(id) ?? '']);
    if (row.shown !== shown) {
      row.el.replaceChildren(...(isRemoved ? partsOfRemoved : partsOfLine)(line).filter(Boolean));
      row.shown = shown;
    }
    return row.el;
  }

  function undoRow() {
    if (!undo.el) {
      const undoButton = textButton('Undo', 'undo', null, (button) => takeBack(button));
      undo.note = hx(doc, 'p', { class: 'hint err memory-note', role: 'status', hidden: true });
      undo.el = hx(doc, 'li', { class: 'card memory-row memory-forgotten' }, hx(doc, 'p', { class: 'memory-text', text: `Forgotten: ${undo.text}` }), undoButton, undo.note);
    }
    return undo.el;
  }

  function placeAmong(keys, items, { before, index }, el) {
    const next = keys.indexOf(before);
    const at = next >= 0 ? next : Math.min(index, keys.length);
    keys.splice(at, 0, null);
    items.splice(at, 0, el);
  }
  const placeOf = (id) => {
    const index = list.lines.findIndex((line) => line.id === id);
    return { index: Math.max(0, index), before: list.lines[index + 1]?.id ?? null };
  };

  function wantedRows() {
    const standing = new Set(list.lines.map(({ id }) => id));
    if (undo && standing.has(undo.id)) undo = null;
    const keys = [];
    const items = [];
    for (const line of list.lines) {
      const editor = editorOf(line.id);
      if (editor) editor.place = placeOf(line.id);
      if (!editor || editor.isBeside) { keys.push(line.id); items.push(rowFor(line)); }
      if (editor) { keys.push(editor.isBeside ? null : line.id); items.push(editor.el); }
    }
    for (const editor of editors) if (!editor.isNew && !standing.has(editor.id)) placeAmong(keys, items, editor.place, editor.el);
    if (undo) placeAmong(keys, items, undo.place, undoRow());
    const added = newEditor();
    if (added) items.unshift(added.el);
    if (!items.length && !list.damaged) items.push(emptyRow);
    return [...items, ...list.removed.filter(stillShown).map((line) => rowFor(line, { isRemoved: true }))];
  }

  function paintStatus() {
    const sentences = notLoaded(list);
    const shown = [...status.children].map(({ textContent }) => textContent);
    if (sentences.join('\n') !== shown.join('\n')) status.replaceChildren(...sentences.map((text) => hx(doc, 'p', { class: 'hint warn', text })));
  }

  function paint(next = list) {
    if (!next) return;
    list = next;
    const focused = doc.activeElement;
    const held = head.contains(focused) || body.contains(focused) ? { id: focused.closest('[data-line]')?.dataset.line, act: focused.dataset.act } : null;
    const isFull = list.lines.length >= list.max;
    setText(count, list.damaged && !list.lines.length ? '' : `${list.lines.length} of ${list.max}${isFull ? ', full' : ''}`);
    addButton.disabled = isFull;
    paintStatus();
    arrange(body, wantedRows());
    const known = new Set([...list.lines, ...list.removed].map(({ id }) => id));
    for (const [id, { el }] of rows) if (el.parentNode !== body) rows.delete(id);
    for (const id of [...open, ...notes.keys()]) if (!known.has(id)) { open.delete(id); notes.delete(id); }
    if (held && (lostFocus() || doc.activeElement.disabled)) focusOn(held.id, held.act, 'edit', 'more');
  }

  function paintHint({ field, hint, note, source, save }) {
    const { length } = field.value;
    hint.classList.toggle('err', !!note);
    setText(hint, note || (length >= COUNT_FROM_CHARS ? `${MEMORY_MAX_CHARS - length} left` : source));
    if (save.dataset.fbState !== 'busy') save.disabled = !field.value.trim();
  }

  function makeEditor({ id = null, rev = null, base = '', source = '', isNew = !id, isBeside = false, place = { index: 0, before: null }, text = base, note = '' }) {
    const editor = { id, rev, base, source, isNew, isBeside, place, note };
    const hintId = `${prefix}-hint-${id ?? 'new'}`;
    editor.field = hx(doc, 'textarea', { class: 'textarea textarea-line', rows: 1, maxlength: MEMORY_MAX_CHARS, placeholder: PLACEHOLDER,
      'aria-label': id ? 'Change this line' : 'New memory', 'aria-describedby': hintId });
    editor.field.value = text;
    editor.hint = hx(doc, 'p', { class: 'hint memory-hint', id: hintId, role: 'status' });
    editor.save = makeButton(doc, { label: 'Save', shape: 'pill', variant: 'primary', tone: 'accent', data: { act: 'save' }, onClick: () => { void saveEditor(editor); } });
    const cancel = makeButton(doc, { label: 'Cancel', shape: 'pill', data: { act: 'cancel' }, onClick: () => cancelEditor(editor) });
    editor.el = hx(doc, 'li', { class: 'card memory-row memory-edit' }, editor.field, editor.save, cancel, editor.hint);
    editor.field.addEventListener('input', () => { editor.note = ''; growWithText(editor.field); paintHint(editor); keepInSight(editor); });
    editor.el.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); cancelEditor(editor); }
      if (e.key === 'Enter' && e.target === editor.field) { e.preventDefault(); void saveEditor(editor); }
    });
    editors.push(editor);
    paintHint(editor);
    return editor;
  }

  const keepInSight = ({ el }) => el.scrollIntoView?.({ block: 'nearest' });
  function focusEditor(editor) {
    const { field } = editor;
    growWithText(field);
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
    keepInSight(editor);
  }
  function openNew() {
    const editor = newEditor() ?? makeEditor({});
    paint();
    focusEditor(editor);
  }
  function openEditor(line) {
    notes.delete(line.id);
    const editor = editorOf(line.id) ?? makeEditor({ id: line.id, rev: line.rev, base: line.text, source: sourceOf(line) });
    paint();
    focusEditor(editor);
  }
  function close(editor) {
    editors.splice(editors.indexOf(editor), 1);
  }
  function cancelEditor(editor) {
    close(editor);
    paint();
    if (editor.isNew) focusOn(null); else focusOn(editor.id, 'edit');
  }

  function keepRefused(editor, { status: code, data, say }) {
    editor.note = say;
    const line = lineOf(editor.id);
    if (code === 409 && data.code === 'stale' && line) Object.assign(editor, { rev: line.rev, isBeside: true });
    if (code === 409 && data.code === 'gone') Object.assign(editor, { id: null, rev: null });
  }
  function keepTyping(editor, line) {
    Object.assign(editor, { id: line.id, rev: line.rev, base: line.text, source: sourceOf(line), isNew: false, isBeside: false, note: '' });
  }

  async function saveEditor(editor) {
    const text = editor.field.value;
    if (!text.trim() || editor.save.dataset.fbState === 'busy') return;
    await withButton(editor.save, async () => {
      const { id, rev } = editor;
      const answer = await change(id ? 'PATCH' : 'POST', id ? `/${id}` : '', id ? { text, rev } : { text });
      if (!editors.includes(editor)) { paint(); return { ok: false }; }
      if (!answer.ok) {
        keepRefused(editor, answer);
        paint();
        paintHint(editor);
        keepInSight(editor);
        return { ok: false };
      }
      const { line } = answer.data;
      const hadFocus = lostFocus() || editor.el.contains(doc.activeElement);
      const isDone = editor.field.value === text || !line;
      if (isDone) close(editor); else keepTyping(editor, line);
      onAction();
      paint();
      paintHint(editor);
      if (isDone && hadFocus) { if (id) focusOn(id, 'edit'); else focusOn(addButton.disabled ? line?.id : null, 'edit'); }
      if (isDone) announce('Saved', doc);
      return { ok: true };
    }, { idleDisabled: () => !editor.field.value.trim() });
  }

  async function press(id, act, button, send, onDone) {
    const hadFocus = doc.activeElement === button;
    notes.delete(id);
    await withButton(button, async () => {
      const answer = await send();
      if (answer.ok) { onAction(); onDone(answer.data); return { ok: true }; }
      if (rows.has(id)) notes.set(id, answer.say);
      paint();
      if (!rows.has(id)) announce(answer.say, doc);
      if (hadFocus && lostFocus()) focusOn(id, act, 'more');
      return { ok: false };
    }, { busy: act === 'forget' ? '' : 'Changing…', done: '' });
  }

  function forget(line, button) {
    const place = placeOf(line.id);
    return press(line.id, 'forget', button, () => change('DELETE', `/${line.id}`, { rev: line.rev }), ({ undo: [step] }) => {
      undo = step ? { id: line.id, rev: step.rev, text: line.text, place } : null;
      paint();
      undo?.el.querySelector('button').focus();
      announce(`Forgotten: ${line.text}`, doc);
    });
  }
  function goBack(line, button) {
    return press(line.id, 'back', button, () => change('POST', `/${line.id}/back`, { rev: line.rev }), () => {
      open.delete(line.id);
      paint();
      focusOn(line.id, 'edit');
      announce('Changed back', doc);
    });
  }
  function takeBack(button) {
    const asked = undo;
    return withButton(button, async () => {
      const answer = await change('POST', `/${asked.id}/back`, { rev: asked.rev });
      if (undo !== asked) { paint(); return { ok: false }; }
      if (!answer.ok) {
        setText(asked.note, answer.say);
        setHidden(asked.note, false);
        return { ok: false };
      }
      undo = null;
      paint();
      focusOn(asked.id, 'edit');
      announce('Changed back', doc);
      return { ok: true };
    }, { busy: 'Changing…' });
  }
  function toggle(id) {
    if (!open.delete(id)) open.add(id);
    paint();
  }

  const isTyped = ({ field, base }) => field.value !== base;
  return {
    head, status, body, jump: name, paint,
    dropUndo() { if (undo) { undo = null; paint(); } },
    isTyped: () => editors.some(isTyped),
    drafts: () => editors.filter(isTyped).map(({ id, rev, base, source, isNew, isBeside, place, note, field }) => ({ id, rev, base, source, isNew, isBeside, place, note, text: field.value })),
    restore(drafts) {
      const restored = drafts.map(makeEditor);
      paint();
      for (const { field } of restored) growWithText(field);
    },
    discard() { editors.length = 0; paint(); },
  };
}
