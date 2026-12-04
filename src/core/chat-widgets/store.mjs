// src/core/chat-widgets/store.mjs — the chat's widget column, `ask_threads.widgets` (plan 01 C5, README S4).
//
// One JSON document per chat: { v: 1, rev, widgets, folded, hidden: [{ id, title, was }], holds }. NULL (or a value
// that does not read as a document) is the empty document. This module holds the only SQL on the column: one read,
// one write, and the instr() test of `columnHoldsCard`. The column is never mapped in rowToThread (it would ride every
// row of the Chats list) and no write goes through updateThread: a widget change never bumps the chat's Last activity.
//
// Every write is read, change, write inside one tx(), and writes only when the document (without `rev`) changed;
// `rev` is then the stored `rev` + 1. A missing thread throws ChatWidgetsError NO_THREAD.
import { getDb, prepare, tx } from '../db.mjs';
import { tierOfFor } from './server-facts.mjs';

export class ChatWidgetsError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'ChatWidgetsError';
    this.code = code;
  }
}

export const EMPTY_WIDGET_DOC = Object.freeze({
  v: 1, rev: 0,
  widgets: Object.freeze([]), folded: Object.freeze([]), hidden: Object.freeze([]), holds: Object.freeze({}),
});

const HOLD_STATES = new Set(['waiting', 'starting', 'scheduled']);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const json = (v) => JSON.stringify(v);
const emptyDoc = () => ({ v: 1, rev: 0, widgets: [], folded: [], hidden: [], holds: {} });
const holdKey = (widgetId, buttonId) => `${widgetId}/${buttonId}`;
const widgetIdOfKey = (key) => key.slice(0, key.indexOf('/'));
const buttonsOf = (w) => (Array.isArray(w && w.buttons) ? w.buttons : []);

/** A stored value → a document; anything that does not read as one is the empty document. */
function toDoc(text) {
  if (typeof text !== 'string' || !text) return emptyDoc();
  let d;
  try { d = JSON.parse(text); } catch { return emptyDoc(); }
  if (!isObj(d) || d.v !== 1) return emptyDoc();
  const holds = {};
  if (isObj(d.holds)) {
    for (const [k, h] of Object.entries(d.holds)) {
      if (k.includes('/') && isObj(h) && typeof h.card === 'string' && HOLD_STATES.has(h.state)) holds[k] = { card: h.card, state: h.state };
    }
  }
  return {
    v: 1,
    rev: Number.isInteger(d.rev) && d.rev >= 0 ? d.rev : 0,
    widgets: Array.isArray(d.widgets) ? d.widgets.filter((w) => isObj(w) && typeof w.id === 'string') : [],
    folded: Array.isArray(d.folded) ? d.folded.filter((id) => typeof id === 'string') : [],
    hidden: Array.isArray(d.hidden)
      ? d.hidden.filter((h) => isObj(h) && typeof h.id === 'string')
        .map((h) => ({ id: h.id, title: typeof h.title === 'string' ? h.title : '', was: isObj(h.was) ? h.was : null }))
      : [],
    holds,
  };
}

/** The one read. `undefined` when the thread has no row. */
function readColumn(threadId) {
  getDb();
  const row = prepare('SELECT widgets FROM ask_threads WHERE id = ?').get(threadId);
  return row ? row.widgets : undefined;
}

const withoutRev = (doc) => json({ ...doc, rev: 0 });

/**
 * Read, change, write in one tx. `change(doc)` gets a copy of the stored document and returns
 * `{ doc: next, ...extra }` (next without a new rev), or `{ result }` to answer without a write.
 */
function update(threadId, change) {
  return tx(() => {
    const text = readColumn(threadId);
    if (text === undefined) throw new ChatWidgetsError('NO_THREAD', `no thread ${threadId}`);
    const stored = toDoc(text);
    const out = change(structuredClone(stored), stored);
    if ('result' in out) return out.result;
    const { doc: next, answer } = out;
    if (withoutRev(next) === withoutRev(stored)) return answer(false, stored);
    const doc = { v: 1, rev: stored.rev + 1, widgets: next.widgets, folded: next.folded, hidden: next.hidden, holds: next.holds };
    prepare('UPDATE ask_threads SET widgets = ? WHERE id = ?').run(json(doc), threadId);
    return answer(true, doc);
  });
}

/** Groups 1 (a button), 2 (`tierOf(w) === 2`), 3 (the rest), stable in the given order (W38). */
function ordered(widgets, tierOf) {
  const group = (w) => (buttonsOf(w).length ? 1 : tierOf(w) === 2 ? 2 : 3);
  return widgets.map((w, i) => ({ w, i, g: group(w) })).sort((a, b) => a.g - b.g || a.i - b.i).map((x) => x.w);
}
const tierFn = (tierOf, doc) => (typeof tierOf === 'function' ? tierOf : tierOfFor(doc));

/** @returns {object} the chat's document (a copy); the empty document for NULL, an unreadable value or no thread */
export function readWidgetDoc(threadId) {
  return toDoc(readColumn(threadId));
}

/**
 * Store the chat's whole list (checked, id-only entries already resolved).
 * @returns {{ changed: boolean, doc: object, hidden: string[] }}  `hidden`: ids sent and left out because the person hid them
 */
export function writeWidgetList(threadId, widgets, { show = [], tierOf = null } = {}) {
  const list = Array.isArray(widgets) ? widgets : [];
  const showSet = new Set(Array.isArray(show) ? show : []);
  let leftOut = [];
  return update(threadId, (doc, stored) => {
    leftOut = [];
    let hidden = doc.hidden;
    const kept = [];
    // The title match is for a NEW widget only (W41): an id the column already holds, shown or hidden, is matched by id.
    const storedIds = new Set([...stored.widgets.map((w) => w.id), ...stored.hidden.map((h) => h.id)]);
    for (const w of list) {
      const matches = (h) => h.id === w.id || (!storedIds.has(w.id) && h.title === w.title);
      if (hidden.some(matches)) {
        if (showSet.has(w.id)) { hidden = hidden.filter((h) => !matches(h)); kept.push(w); }
        else leftOut.push(w.id);
      } else kept.push(w);
    }
    // The buttons as stored, shown or kept for Undo: a hold stays only while its button's proposal is unchanged.
    const storedButton = new Map();
    for (const w of [...stored.widgets, ...stored.hidden.map((h) => h.was).filter(Boolean)]) {
      for (const b of buttonsOf(w)) storedButton.set(holdKey(w.id, b.id), json(b.propose));
    }
    const keptById = new Map(kept.map((w) => [w.id, w]));
    const hiddenIds = new Set(hidden.map((h) => h.id));
    const holds = {};
    for (const [key, h] of Object.entries(doc.holds)) {
      const wid = widgetIdOfKey(key);
      const w = keptById.get(wid);
      if (w) {
        const b = buttonsOf(w).find((x) => holdKey(wid, x.id) === key);
        if (b && storedButton.get(key) === json(b.propose)) holds[key] = h;
      } else if (hiddenIds.has(wid)) holds[key] = h;   // hidden: Undo may bring it back
    }
    const folded = doc.folded.filter((id) => keptById.has(id) || hiddenIds.has(id));
    const storedById = new Map(stored.widgets.map((w) => [w.id, json(w)]));
    const sameSet = kept.length === stored.widgets.length && kept.every((w) => storedById.get(w.id) === json(w));
    const changed = !sameSet || json(hidden) !== json(stored.hidden) || json(holds) !== json(stored.holds)
      || json(folded) !== json(stored.folded);
    if (!changed) return { result: { changed: false, doc: stored, hidden: leftOut } };
    // Undo ends with the chat's next accepted change (S4): a hidden widget's holds go with its `was`.
    const nextHidden = hidden.map((h) => ({ id: h.id, title: h.title, was: null }));
    const nextHolds = Object.fromEntries(Object.entries(holds).filter(([key]) => keptById.has(widgetIdOfKey(key))));
    const next = { v: 1, rev: stored.rev, widgets: kept, folded, hidden: nextHidden, holds: nextHolds };
    next.widgets = ordered(kept, tierFn(tierOf, next));
    return { doc: next, answer: (didChange, d) => ({ changed: didChange, doc: d, hidden: leftOut }) };
  });
}

/** Fold or open a shown widget. No new order. @returns {{ changed: boolean, doc: object }} */
export function setWidgetFolded(threadId, id, folded) {
  return update(threadId, (doc) => {
    if (doc.widgets.some((w) => w.id === id)) {
      const has = doc.folded.includes(id);
      if (folded && !has) doc.folded = [...doc.folded, id];
      if (!folded && has) doc.folded = doc.folded.filter((x) => x !== id);
    }
    return { doc, answer: (changed, d) => ({ changed, doc: d }) };
  });
}

/**
 * Hide a shown widget (kept for Undo, its fold and holds stay) or bring a hidden one back.
 * @returns {{ changed: boolean, doc: object } | { error: 'gone' }}
 */
export function setWidgetHidden(threadId, id, hidden, { tierOf = null } = {}) {
  return update(threadId, (doc) => {
    if (hidden) {
      const w = doc.widgets.find((x) => x.id === id);
      if (w) {
        doc.widgets = doc.widgets.filter((x) => x.id !== id);
        doc.hidden = [...doc.hidden, { id, title: w.title, was: w }];
        doc.widgets = ordered(doc.widgets, tierFn(tierOf, doc));
      }
    } else {
      const h = doc.hidden.find((x) => x.id === id);
      if (h && !h.was) return { result: { error: 'gone' } };
      if (h) {
        doc.hidden = doc.hidden.filter((x) => x.id !== id);
        doc.widgets = ordered([...doc.widgets, h.was], tierFn(tierOf, doc));
      }
    }
    return { doc, answer: (changed, d) => ({ changed, doc: d }) };
  });
}

/** Hold a shown widget's button for a card. @returns {object|null} the document, or null for no such button */
export function holdButton(threadId, widgetId, buttonId, cardId) {
  return update(threadId, (doc) => {
    const w = doc.widgets.find((x) => x.id === widgetId);
    if (!w || !buttonsOf(w).some((b) => b.id === buttonId)) return { result: null };
    doc.holds[holdKey(widgetId, buttonId)] = { card: cardId, state: 'waiting' };
    return { doc, answer: (_changed, d) => d };
  });
}

const holdOfCard = (doc, cardId) => Object.keys(doc.holds).find((k) => doc.holds[k].card === cardId);

/** The hold of a card: `state` null releases it, else sets it. @returns {{ changed: boolean, doc: object }} */
export function setHoldState(threadId, cardId, state) {
  return update(threadId, (doc) => {
    const key = holdOfCard(doc, cardId);
    if (key) {
      if (state == null) delete doc.holds[key];
      else doc.holds[key] = { card: cardId, state };
    }
    return { doc, answer: (changed, d) => ({ changed, doc: d }) };
  });
}

/** Widget `w` with its button `bid` turned into the row `{ bind, label }`, or null when it has no such button. */
function withButtonSwapped(w, bid, bind) {
  const button = w ? buttonsOf(w).find((b) => b.id === bid) : null;
  if (!button) return null;
  return { ...w, rows: [...(Array.isArray(w.rows) ? w.rows : []), { bind, label: button.label }], buttons: buttonsOf(w).filter((b) => b.id !== bid) };
}

/**
 * The card's hold ends; when its widget still has the button, the button becomes the row
 * `{ bind, label: <the button's label> }` after the widget's last row (a 13th row is allowed, W35): ordered again when
 * shown, and inside the copy kept for Undo when hidden (M12: else Undo brings back a ready button for a card that started,
 * and a press posts a second card and a second run).
 * @param {{ run: string } | { group: string }} bind
 * @returns {{ changed: boolean, doc: object }}
 */
export function swapButton(threadId, cardId, bind, { tierOf = null } = {}) {
  return update(threadId, (doc) => {
    const key = holdOfCard(doc, cardId);
    if (key) {
      delete doc.holds[key];
      const wid = widgetIdOfKey(key);
      const bid = key.slice(wid.length + 1);
      const i = doc.widgets.findIndex((w) => w.id === wid);
      const shown = i >= 0 ? withButtonSwapped(doc.widgets[i], bid, bind) : null;
      if (shown) {
        doc.widgets[i] = shown;
        doc.widgets = ordered(doc.widgets, tierFn(tierOf, doc));
      } else if (i < 0) {
        const j = doc.hidden.findIndex((h) => h.id === wid && h.was);
        const kept = j >= 0 ? withButtonSwapped(doc.hidden[j].was, bid, bind) : null;
        if (kept) doc.hidden = doc.hidden.map((h, n) => (n === j ? { ...h, was: kept } : h));
      }
    }
    return { doc, answer: (changed, d) => ({ changed, doc: d }) };
  });
}

/** For the turn's context line (W14). @returns {{ shown: Array<{id,title}>, hidden: string[] } | null} */
export function widgetHeaderFacts(threadId) {
  const doc = readWidgetDoc(threadId);
  if (!doc.widgets.length && !doc.hidden.length) return null;
  return { shown: doc.widgets.map((w) => ({ id: w.id, title: w.title })), hidden: doc.hidden.map((h) => h.id) };
}

/** Whether the column holds a hold of this card: an SQL instr() test, no JSON parse. */
export function columnHoldsCard(threadId, cardId) {
  if (typeof cardId !== 'string' || !cardId) return false;
  getDb();
  const row = prepare('SELECT instr(widgets, ?) AS at FROM ask_threads WHERE id = ?').get(`"card":${json(cardId)}`, threadId);
  return !!(row && row.at > 0);
}
