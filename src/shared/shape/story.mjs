// src/shared/shape/story.mjs — the story Refiner fills for a Shaper planning run (shaperSmallRuns): the record kept in
// pipelines.shape_stats.story, what one read becomes (storyFromRead), what a stored record may hold (normalizeStory),
// and which chat message is read (storySourceOf, the server twin of the card's sentShapeRole). Labels and authors come
// from fixed constants, never from a model reply. Pure and browser-safe.
import { GUIDE_CHECK_IDS, GUIDE_CHECK_LABELS, GUIDE_SIZES } from '../prompt-check/assessment.mjs';
import { cleanFill } from '../prompt-check/write-out.mjs';
import { INTENT_LEADS, splitShapeRole, stripIntentLead } from '../intent-leads.mjs';

/** Who wrote a part, or left it open: Refiner (a proposal, or none) or the person (a change or a removal). */
export const STORY_BY = Object.freeze({ refiner: 'refiner', person: 'person' });

const AUTHORS = new Set(Object.values(STORY_BY));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const registerOf = (r) => (r === 'plain' ? 'plain' : 'technical');

/** The message a Shaper card answers: the nearest earlier user row that is not a synthetic notice, before the row
 *  holding card `cardId`. `{ text, role }` with the intent lead and role line stripped; null when the card or the user
 *  row is missing or nothing is left after the lead. */
export function storySourceOf(messages, cardId) {
  const list = Array.isArray(messages) ? messages : [];
  const at = list.findIndex((r) => Array.isArray(r?.blocks) && r.blocks.some((b) => b && b.kind === 'card' && b.id === cardId));
  if (at < 0) return null;
  for (let i = at - 1; i >= 0; i -= 1) {
    const r = list[i];
    if (!r || r.role !== 'user') continue;
    if (Array.isArray(r.blocks) && r.blocks.some((b) => b && b.kind === 'notice' && b.synthetic)) continue;
    const raw = String(r.text ?? '');
    const text = stripIntentLead(raw);
    if (text.trim() === '') return null;
    const lead = `${INTENT_LEADS.shape}\n\n`;
    const role = raw.startsWith(lead) ? splitShapeRole(raw.slice(lead.length))?.role ?? null : null;
    return { text, role };
  }
  return null;
}

/** One read (`checks` in any order, `proposals` by id) → a revision 1 story, or null when no check is open. An open
 *  part with a proposal is a part by Refiner; one without is filed under `removed`, by Refiner. */
export function storyFromRead({ register, size, checks, proposals } = {}) {
  const reg = registerOf(register);
  const list = Array.isArray(checks) ? checks : [];
  const own = isObject(proposals) ? proposals : {};
  const open = GUIDE_CHECK_IDS.filter((id) => list.some((c) => c && c.id === id && c.covered === false));
  if (open.length === 0) return null;
  const parts = [];
  const removed = [];
  for (const id of open) {
    const text = Object.hasOwn(own, id) ? cleanFill(own[id]) : '';
    const label = GUIDE_CHECK_LABELS[reg][id];
    if (text) parts.push({ id, label, text, by: STORY_BY.refiner });
    else removed.push({ id, label, by: STORY_BY.refiner });
  }
  return { revision: 1, ...(GUIDE_SIZES.includes(size) ? { size } : {}), register: reg, parts, removed };
}

/** A stored record → the same record with only what it may hold (`intro: true` marks a person's first story), or null (no part and no removed, or no positive
 *  whole revision). Each id appears at most once across `parts` and `removed`. Never throws. */
export function normalizeStory(raw) {
  if (!isObject(raw)) return null;
  if (!Number.isInteger(raw.revision) || raw.revision < 1) return null;
  const reg = registerOf(raw.register);
  const seen = new Set();
  const entry = (e) => {
    if (!isObject(e) || !GUIDE_CHECK_IDS.includes(e.id) || seen.has(e.id) || !AUTHORS.has(e.by)) return null;
    return { id: e.id, label: GUIDE_CHECK_LABELS[reg][e.id], by: e.by };
  };
  const parts = [];
  for (const e of Array.isArray(raw.parts) ? raw.parts : []) {
    const base = entry(e);
    const text = base ? cleanFill(e.text) : '';
    if (!text) continue;
    seen.add(base.id);
    parts.push({ id: base.id, label: base.label, text, by: base.by });
  }
  const removed = [];
  for (const e of Array.isArray(raw.removed) ? raw.removed : []) {
    const base = entry(e);
    if (!base) continue;
    seen.add(base.id);
    removed.push(base);
  }
  if (parts.length === 0 && removed.length === 0) return null;
  return { revision: raw.revision, ...(GUIDE_SIZES.includes(raw.size) ? { size: raw.size } : {}), register: reg, parts, removed,
    ...(raw.intro === true ? { intro: true } : {}) };
}

/** The Story fold's head on the first step: how many parts Refiner filled in, how many the person changed, how many
 *  are open. '' for a record that is no story. */
export function storyHead(raw) {
  const story = normalizeStory(raw);
  if (!story) return '';
  const k = story.parts.length;
  const c = story.parts.filter((p) => p.by === STORY_BY.person).length;
  const o = story.removed.length;
  if (k === 0) return `Story · no parts filled in · ${o} open`;
  return `Story · Refiner filled in ${k} ${k === 1 ? 'part' : 'parts'} your message left open`
    + (c > 0 ? ` · ${c} changed by you` : '') + (o > 0 ? ` · ${o} open` : '');
}

/** The story a Start (`care`) ask carries, normalized, or null. Reads no flag; each caller pairs it with its own. */
export function careStory(pq) {
  try {
    return pq?.kind === 'care' ? normalizeStory(pq.care?.story) : null;
  } catch {
    return null;
  }
}
