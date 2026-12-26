import { createHash } from 'node:crypto';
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
  groupFold: Object.freeze({}), writers: Object.freeze({}), eventProposals: Object.freeze([]),
});

export const GROUP_KEY_RE = /^(?:card:card_[0-9a-f]{8}|run:[0-9a-f]{8}|seq:seq_[0-9a-f]{12}(?::[1-9][0-9]{0,2})?)$/;
export const GROUP_FOLD_MAX = 50;
export const EVENT_PROPOSALS_MAX = 200;

const HOLD_STATES = new Set(['waiting', 'starting', 'scheduled']);
const FOLD_VALUES = new Set(['open', 'folded']);
const WRITER_VALUES = new Set(['person', 'event']);
const WIDGET_ID = /^[a-z][a-z0-9-]{0,31}$/;
const PROPOSAL_HASH = /^[0-9a-f]{24}$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const json = (v) => JSON.stringify(v);
const emptyDoc = () => ({ v: 1, rev: 0, widgets: [], folded: [], hidden: [], holds: {}, groupFold: {}, writers: {}, eventProposals: [] });
const holdKey = (widgetId, buttonId) => `${widgetId}/${buttonId}`;
const widgetIdOfKey = (key) => key.slice(0, key.indexOf('/'));
const buttonsOf = (w) => (Array.isArray(w && w.buttons) ? w.buttons : []);

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (isObj(v)) {
    const out = {};
    for (const k of Object.keys(v).sort()) {
      const c = canonical(v[k]);
      if (c !== null && c !== undefined && c !== '') out[k] = c;
    }
    return out;
  }
  return typeof v === 'string' ? v.trim() : v;
}
export const proposalHash = (propose) => createHash('sha256').update(json(canonical(propose ?? null))).digest('hex').slice(0, 24);
function boundedProposals(fromEvent, shown) {
  const live = new Set(shown.flatMap((w) => buttonsOf(w).map((b) => proposalHash(b.propose))).filter((h) => fromEvent.has(h)));
  return [...[...fromEvent].filter((h) => !live.has(h)), ...live].slice(-EVENT_PROPOSALS_MAX);
}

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
  const groupFold = {};
  if (isObj(d.groupFold)) {
    for (const [k, v] of Object.entries(d.groupFold)) if (GROUP_KEY_RE.test(k) && FOLD_VALUES.has(v)) groupFold[k] = v;
  }
  const writers = {};
  if (isObj(d.writers)) {
    for (const [k, v] of Object.entries(d.writers)) if (WIDGET_ID.test(k) && WRITER_VALUES.has(v)) writers[k] = v;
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
    groupFold,
    writers,
    eventProposals: Array.isArray(d.eventProposals) ? d.eventProposals.filter((h) => typeof h === 'string' && PROPOSAL_HASH.test(h)) : [],
  };
}

function readColumn(threadId) {
  getDb();
  const row = prepare('SELECT widgets FROM ask_threads WHERE id = ?').get(threadId);
  return row ? row.widgets : undefined;
}

const withoutRev = (doc) => json({ ...doc, rev: 0 });

function update(threadId, change) {
  return tx(() => {
    const text = readColumn(threadId);
    if (text === undefined) throw new ChatWidgetsError('NO_THREAD', `no thread ${threadId}`);
    const stored = toDoc(text);
    const out = change(structuredClone(stored), stored);
    if ('result' in out) return out.result;
    const { doc: next, answer } = out;
    if (withoutRev(next) === withoutRev(stored)) return answer(false, stored);
    const doc = { v: 1, rev: stored.rev + 1, widgets: next.widgets, folded: next.folded, hidden: next.hidden, holds: next.holds,
      groupFold: next.groupFold, writers: next.writers, eventProposals: next.eventProposals };
    prepare('UPDATE ask_threads SET widgets = ? WHERE id = ?').run(json(doc), threadId);
    return answer(true, doc);
  });
}

function ordered(widgets, tierOf) {
  const group = (w) => (buttonsOf(w).length ? 1 : tierOf(w) === 2 ? 2 : 3);
  return widgets.map((w, i) => ({ w, i, g: group(w) })).sort((a, b) => a.g - b.g || a.i - b.i).map((x) => x.w);
}
const tierFn = (tierOf, doc) => (typeof tierOf === 'function' ? tierOf : tierOfFor(doc));

export function readWidgetDoc(threadId) {
  return toDoc(readColumn(threadId));
}

export function writeWidgetList(threadId, widgets, { show = [], whole = [], keep = [], origin = 'event', tierOf = null } = {}) {
  const given = Array.isArray(widgets) ? widgets : [];
  const showSet = new Set(Array.isArray(show) ? show : []);
  const wholeSet = new Set(Array.isArray(whole) ? whole : []);
  const keepSet = new Set(Array.isArray(keep) ? keep : []);
  const writer = origin === 'person' ? 'person' : 'event';
  const sentByEvent = writer === 'event'
    ? given.filter((w) => wholeSet.has(w.id)).flatMap((w) => buttonsOf(w).map((b) => proposalHash(b.propose)))
    : [];
  let leftOut = [];
  return update(threadId, (doc, stored) => {
    leftOut = [];
    const list = given.flatMap((w) => {
      if (!w || !keepSet.has(w.id)) return [w];
      const shownNow = doc.widgets.find((x) => x.id === w.id);
      if (shownNow) return [shownNow];
      const hiddenNow = doc.hidden.find((h) => h.id === w.id);
      if (hiddenNow) return [hiddenNow.was || { id: hiddenNow.id, title: hiddenNow.title, rows: [], buttons: [] }];
      return [];
    });
    let hidden = doc.hidden;
    const kept = [];
    const reshownFromEvent = new Set();
    const storedIds = new Set([...stored.widgets.map((w) => w.id), ...stored.hidden.map((h) => h.id)]);
    for (const w of list) {
      const matches = (h) => h.id === w.id || (!storedIds.has(w.id) && h.title === w.title);
      if (hidden.some(matches)) {
        if (showSet.has(w.id)) {
          // Why: No entry means an event wrote it: read as the person's, one press would start its run.
          if (hidden.some((h) => matches(h) && stored.writers[h.id] !== 'person')) reshownFromEvent.add(w.id);
          hidden = hidden.filter((h) => !matches(h));
          kept.push(w);
        } else leftOut.push(w.id);
      } else kept.push(w);
    }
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
      } else if (hiddenIds.has(wid)) holds[key] = h;
    }
    const folded = doc.folded.filter((id) => keptById.has(id) || hiddenIds.has(id));
    const storedById = new Map(stored.widgets.map((w) => [w.id, json(w)]));
    const sameSet = kept.length === stored.widgets.length && kept.every((w) => storedById.get(w.id) === json(w));
    const changed = !sameSet || json(hidden) !== json(stored.hidden) || json(holds) !== json(stored.holds)
      || json(folded) !== json(stored.folded);
    if (!changed) {
      const fresh = sentByEvent.filter((h) => !stored.eventProposals.includes(h));
      if (!fresh.length) return { result: { changed: false, doc: stored, hidden: leftOut } };
      const eventProposals = boundedProposals(new Set([...stored.eventProposals, ...fresh]), stored.widgets);
      return { doc: { ...stored, eventProposals }, answer: (_changed, d) => ({ changed: false, doc: d, hidden: leftOut }) };
    }
    const nextHidden = hidden.map((h) => ({ id: h.id, title: h.title, was: null }));
    const nextHolds = Object.fromEntries(Object.entries(holds).filter(([key]) => keptById.has(widgetIdOfKey(key))));
    const fromEvent = new Set(stored.eventProposals);
    const noEntry = (id) => !Object.hasOwn(stored.writers, id);
    for (const w of stored.widgets) if (noEntry(w.id)) for (const b of buttonsOf(w)) fromEvent.add(proposalHash(b.propose));
    for (const h of stored.hidden) if (h.was && noEntry(h.id)) for (const b of buttonsOf(h.was)) fromEvent.add(proposalHash(b.propose));
    const writers = {};
    for (const [id, w] of Object.entries(doc.writers)) if (keptById.has(id) || hiddenIds.has(id)) writers[id] = w;
    for (const w of kept) {
      if (!wholeSet.has(w.id)) continue;
      const carried = buttonsOf(w).some((b) => fromEvent.has(proposalHash(b.propose)));
      writers[w.id] = writer === 'person' && !carried && !reshownFromEvent.has(w.id) ? 'person' : 'event';
    }
    for (const h of sentByEvent) fromEvent.add(h);
    const eventProposals = boundedProposals(fromEvent, kept);
    const next = { v: 1, rev: stored.rev, widgets: kept, folded, hidden: nextHidden, holds: nextHolds, groupFold: doc.groupFold,
      writers, eventProposals };
    next.widgets = ordered(kept, tierFn(tierOf, next));
    return { doc: next, answer: (didChange, d) => ({ changed: didChange, doc: d, hidden: leftOut }) };
  });
}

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

export function setGroupFolded(threadId, key, folded) {
  return update(threadId, (doc) => {
    const value = folded ? 'folded' : 'open';
    if (typeof key === 'string' && GROUP_KEY_RE.test(key) && doc.groupFold[key] !== value) {
      const rest = Object.entries(doc.groupFold).filter(([k]) => k !== key);
      doc.groupFold = Object.fromEntries([...rest, [key, value]].slice(-GROUP_FOLD_MAX));
    }
    return { doc, answer: (changed, d) => ({ changed, doc: d }) };
  });
}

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

export function holdButton(threadId, widgetId, buttonId, cardId, state = 'waiting', { proposal = null } = {}) {
  return update(threadId, (doc) => {
    const w = doc.widgets.find((x) => x.id === widgetId);
    const b = w ? buttonsOf(w).find((x) => x.id === buttonId) : null;
    if (!b || (proposal && proposalHash(b.propose) !== proposal)) return { result: null };
    doc.holds[holdKey(widgetId, buttonId)] = { card: cardId, state: HOLD_STATES.has(state) ? state : 'waiting' };
    return { doc, answer: (_changed, d) => d };
  });
}

const holdOfCard = (doc, cardId) => Object.keys(doc.holds).find((k) => doc.holds[k].card === cardId);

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

function withButtonSwapped(w, bid, bind) {
  const button = w ? buttonsOf(w).find((b) => b.id === bid) : null;
  if (!button) return null;
  return { ...w, rows: [...(Array.isArray(w.rows) ? w.rows : []), { bind, label: button.label }], buttons: buttonsOf(w).filter((b) => b.id !== bid) };
}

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

export function widgetHeaderFacts(threadId) {
  const doc = readWidgetDoc(threadId);
  if (!doc.widgets.length && !doc.hidden.length) return null;
  return { shown: doc.widgets.map((w) => ({ id: w.id, title: w.title })), hidden: doc.hidden.map((h) => h.id) };
}

export function columnHoldsCard(threadId, cardId) {
  if (typeof cardId !== 'string' || !cardId) return false;
  getDb();
  const row = prepare('SELECT instr(widgets, ?) AS at FROM ask_threads WHERE id = ?').get(`"card":${json(cardId)}`, threadId);
  return !!(row && row.at > 0);
}
