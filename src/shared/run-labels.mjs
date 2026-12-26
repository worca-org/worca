export const MAX_LABELS = 50;
export const MAX_LABEL_LEN = 32;
export const LABEL_HUES = Object.freeze(['blue', 'violet', 'teal', 'pink', 'indigo', 'lime', 'cocoa', 'slate']);
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const squash = (s) => String(s).normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

export function normaliseLabel(raw) {
  if (typeof raw !== 'string') return { error: 'a label must be a string' };
  const label = squash(raw);
  if (!label) return { error: 'a label needs a word' };
  if (CONTROL_RE.test(label)) return { error: 'a label cannot hold control characters' };
  if (label.length > MAX_LABEL_LEN) return { error: `"${label.slice(0, 12)}…": a label is at most ${MAX_LABEL_LEN} characters` };
  return { label };
}

export function normaliseLabels(list) {
  if (list == null) return { labels: [], errors: [] };
  if (!Array.isArray(list)) return { labels: [], errors: ['labels must be a list of strings'] };
  const seen = new Set();
  const errors = [];
  for (const raw of list) {
    const r = normaliseLabel(raw);
    if (r.error) errors.push(r.error);
    else seen.add(r.label);
  }
  if (seen.size > MAX_LABELS) errors.push(`at most ${MAX_LABELS} labels per run`);
  return { labels: [...seen], errors };
}

export function labelHue(word) {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(squash(word ?? ''))) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return LABEL_HUES[h % LABEL_HUES.length];
}

export function labelStates(sets) {
  const n = sets.length;
  const counts = new Map();
  for (const s of sets) for (const l of new Set(s)) counts.set(l, (counts.get(l) || 0) + 1);
  return new Map([...counts].map(([l, c]) => [l, n > 0 && c === n ? 'all' : 'some']));
}

export function pickerRows({ query = '', used = [], states = new Map(), allowCreate = true } = {}) {
  const q = squash(query);
  const byLabel = new Map(used.map((u) => [u.label, u.count]));
  for (const l of states.keys()) if (!byLabel.has(l)) byLabel.set(l, 0);
  const rank = { all: 0, some: 1 };
  const rows = [...byLabel]
    .filter(([l]) => !q || l.includes(q))
    .map(([label, count]) => ({ label, count, state: states.get(label) || 'none' }))
    .sort((a, b) => (rank[a.state] ?? 2) - (rank[b.state] ?? 2)
      || (q ? Number(!a.label.startsWith(q)) - Number(!b.label.startsWith(q)) : 0)
      || b.count - a.count || (a.label < b.label ? -1 : 1));
  const valid = q && !normaliseLabel(q).error;
  return { rows, create: allowCreate && valid && !byLabel.has(q) ? q : null };
}

export const matchesLabels = (labels, chosen) => !chosen.length || (labels || []).some((l) => chosen.includes(l));

export function applyLabelChange(labels, { add = [], remove = [] } = {}) {
  const gone = new Set(remove);
  const out = (labels || []).filter((l) => !gone.has(l));
  for (const l of add) if (!out.includes(l) && !gone.has(l)) out.push(l);
  return out;
}

export const splitShown = (labels, max = 2) => ({ shown: (labels || []).slice(0, max), more: Math.max(0, (labels || []).length - max) });
