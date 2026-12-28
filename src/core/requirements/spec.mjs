export class RequirementsError extends Error {
  constructor(code, message, data) {
    super(message); this.name = 'RequirementsError'; this.code = code;
    if (data !== undefined) this.data = data;
  }
}

export const SCOPE_TYPES = Object.freeze(['project', 'workspace']);
export const STATUSES = Object.freeze(['looking', 'thinking', 'your_turn', 'done', 'archived']);
export const LIST_SECTIONS = Object.freeze(['actors', 'flow', 'edgeCases', 'rules', 'outOfScope', 'openQuestions']);
export const SECTIONS = Object.freeze(['goal', ...LIST_SECTIONS]);
export const TURN_KINDS = Object.freeze(['orientation', 'round', 'answers', 'edit', 'assumption', 'finish', 'error', 'followup', 'start',
  'file',
  'export',
  'import',
  'model']);
export const ASSUMPTION_STATUSES = Object.freeze(['open', 'confirmed', 'rejected']);
export const LIMITS = Object.freeze({ title: 200, description: 20000, item: 10000, items: 30, context: 10000 });
export const MAX_ROUNDS = 6;
export const MAX_QUESTIONS = 3;

export function emptySpec() {
  return { goal: { text: '', measure: '' }, actors: [], flow: [], edgeCases: [], rules: [], outOfScope: [],
    criteria: [], assumptions: [], openQuestions: [], edited: {} };
}

export const featureId = (seq) => `FEAT-${seq}`;

export function parseFeatureSeq(v) {
  const m = /^(?:FEAT-)?([1-9]\d{0,9})$/.exec(String(v ?? ''));
  return m ? Number(m[1]) : null;
}

export function clip(v, max = LIMITS.item) {
  if (typeof v === 'number' && Number.isFinite(v)) v = String(v);
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

export function clipItem(v) {
  const s = clip(v, Infinity);
  if (s.length <= LIMITS.item) return s;
  const head = s.slice(0, LIMITS.item - 1);
  const space = head.search(/\s\S*$/);
  return `${(space > LIMITS.item / 2 ? head.slice(0, space) : head).trimEnd()}…`;
}

export function tooLongItem(texts) {
  return texts.find((t) => typeof t === 'string' && t.trim().length > LIMITS.item) ?? null;
}
export const ITEM_TOO_LONG = `text must be at most ${LIMITS.item} characters`;

export function normalizeSection(section, value) {
  if (section === 'goal') {
    if (typeof value === 'string') return { text: clipItem(value), measure: '' };
    return { text: clipItem(value && value.text), measure: clipItem(value && value.measure) };
  }
  if (!LIST_SECTIONS.includes(section)) throw new RequirementsError('BAD_REQUEST', `unknown section "${String(section).slice(0, 40)}"`);
  const raw = typeof value === 'string' ? value.split(/\r?\n/) : (Array.isArray(value) ? value : []);
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const s = clipItem(item);
    if (!s || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
    if (out.length >= LIMITS.items) break;
  }
  return out;
}

export function nextIdNumber(counter, items, prefix) {
  let max = Number.isFinite(counter) ? counter : 0;
  for (const it of items || []) {
    const id = typeof it === 'string' ? it : it && it.id;
    if (typeof id !== 'string' || !id.startsWith(prefix)) continue;
    const rest = id.slice(prefix.length);
    if (/^\d+$/.test(rest)) max = Math.max(max, Number(rest));
  }
  return max + 1;
}
