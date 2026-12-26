import { normalizeAttached } from '../requirements-attach/store.mjs';

export const DRAFTS_KEY = 'worca-cc.ask.drafts';
export const NEW_CHAT = 'new';
export const MAX_DRAFTS = 50;

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isRecord = (v) => isMap(v) && typeof v.text === 'string';

export function createComposerDrafts({ storage, key = DRAFTS_KEY, max = MAX_DRAFTS, now = Date.now }) {
  const memory = new Map();
  const unsaved = new Map();

  function readStored() {
    let raw;
    try { raw = storage.getItem(key); } catch { return null; }
    const out = new Map();
    try {
      const parsed = JSON.parse(raw);
      if (isMap(parsed)) for (const [k, v] of Object.entries(parsed)) if (isRecord(v)) out.set(k, v);
    } catch {}
    return out;
  }

  function withUnsaved(records) {
    for (const [k, rec] of unsaved) { if (rec) records.set(k, rec); else records.delete(k); }
    return records;
  }
  const records = () => withUnsaved(readStored() || new Map());

  function write(changes) {
    for (const [k, rec] of changes) unsaved.set(k, rec);
    const stored = readStored();
    // Why: Storage that cannot be read is not empty: a write now would wipe the drafts of every other chat.
    if (!stored) return;
    const next = withUnsaved(stored);
    const evicted = [...next]
      .filter(([k]) => !changes.has(k))
      .sort((a, b) => (a[1].at || 0) - (b[1].at || 0))
      .slice(0, Math.max(0, next.size - max))
      .map(([k]) => k);
    for (const k of evicted) next.delete(k);
    try {
      storage.setItem(key, JSON.stringify(Object.fromEntries(next)));
    } catch {
      return;
    }
    unsaved.clear();
    for (const k of evicted) memory.delete(k);
  }

  function get(chatKey) {
    const rec = chatKey ? records().get(chatKey) : null;
    const kept = chatKey ? memory.get(chatKey) : null;
    return {
      text: rec ? rec.text : '',
      features: normalizeAttached(rec?.features),
      files: kept ? [...kept.files] : [],
      quote: kept ? kept.quote : null,
    };
  }

  function dropMany(ids) {
    const gone = ids || [...new Set([...records().keys(), ...memory.keys()])].filter((k) => k !== NEW_CHAT);
    for (const k of gone) memory.delete(k);
    write(new Map(gone.map((k) => [k, null])));
  }
  const drop = (chatKey) => dropMany([chatKey]);

  function put(chatKey, { text, features, files, quote }) {
    const { items, scope } = normalizeAttached(features);
    if (!text.trim() && !items.length && !files.length && !quote) { drop(chatKey); return; }
    memory.set(chatKey, { files: [...files], quote });
    write(new Map([[chatKey, { text, ...(items.length ? { features: { items, scope } } : {}), at: now() }]]));
  }

  function move(fromKey, toKey) {
    const rec = records().get(fromKey);
    const kept = memory.get(fromKey);
    memory.delete(fromKey);
    if (kept) memory.set(toKey, kept); else memory.delete(toKey);
    write(new Map([[fromKey, null], [toKey, rec ? { ...rec, at: now() } : null]]));
  }

  return { get, put, move, drop, dropMany };
}
