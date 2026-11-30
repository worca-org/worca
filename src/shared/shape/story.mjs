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

/** The block on a user row sent with the Refiner switch on (the composer's state at Send, the server's saved switch on).
 *  Only "on" is stamped: a row without it counts as sent off. It draws nothing. */
export const STORY_SWITCH_BLOCK = Object.freeze({ kind: 'story-switch', on: true });

/** True when `row` was sent with the Refiner switch on (it carries the story-switch stamp). */
export function sentWithStorySwitch(row) {
  return Array.isArray(row?.blocks) && row.blocks.some((b) => b && b.kind === STORY_SWITCH_BLOCK.kind && b.on === true);
}

/** The message a Shaper card answers: the nearest earlier user row that is not a synthetic notice, before the row
 *  holding card `cardId`. `{ text, role }` with the intent lead and role line stripped; null when the card or the user
 *  row is missing or nothing is left after the lead. With `sentOn`, null too when that row was not sent with the
 *  Refiner switch on (never an older row). */
export function storySourceOf(messages, cardId, { sentOn = false } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const at = list.findIndex((r) => Array.isArray(r?.blocks) && r.blocks.some((b) => b && b.kind === 'card' && b.id === cardId));
  if (at < 0) return null;
  for (let i = at - 1; i >= 0; i -= 1) {
    const r = list[i];
    if (!r || r.role !== 'user') continue;
    if (Array.isArray(r.blocks) && r.blocks.some((b) => b && b.kind === 'notice' && b.synthetic)) continue;
    if (sentOn && !sentWithStorySwitch(r)) return null;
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
  const { k, c, o } = storyCounts(story);
  if (k === 0) return `Story · no parts filled in · ${o} open`;
  return `Story · Refiner filled in ${k} ${k === 1 ? 'part' : 'parts'} your message left open`
    + (c > 0 ? ` · ${c} changed by you` : '') + (o > 0 ? ` · ${o} open` : '');
}

/** A normalized story's counts: k parts kept, c of them changed by the person, o open (removed). */
function storyCounts(story) {
  return { k: story.parts.length, c: story.parts.filter((p) => p.by === STORY_BY.person).length, o: story.removed.length };
}

/** The receipt's words for the story at Start: `Story: ` and the non-zero clauses of k parts, c changed by you and o
 *  open. '' for a record that is no story. Never throws. */
export function storyReceiptLine(raw) {
  try {
    const story = normalizeStory(raw);
    if (!story) return '';
    const { k, c, o } = storyCounts(story);
    const clauses = [k > 0 ? `${k} ${k === 1 ? 'part' : 'parts'}` : '', c > 0 ? `${c} changed by you` : '', o > 0 ? `${o} open` : ''];
    return `Story: ${clauses.filter(Boolean).join(', ')}`;
  } catch {
    return '';
  }
}

/** The Decisions tab's story rows: one per kept part in stored order (`label: text · by Refiner|by you`), then one per
 *  open point with who left it open in words. [] for a record that is no story. Never throws. */
export function storyRecordDetail(raw) {
  try {
    const story = normalizeStory(raw);
    if (!story) return [];
    return [
      ...story.parts.map((p) => `${p.label}: ${p.text} · ${p.by === STORY_BY.person ? 'by you' : 'by Refiner'}`),
      ...story.removed.map((r) => `${r.label}: ${r.by === STORY_BY.person ? 'open · removed by you' : 'open · Refiner left it open'}`),
    ];
  } catch {
    return [];
  }
}

/** The story a Start (`care`) ask carries, normalized, or null. Reads no flag; each caller pairs it with its own. */
export function careStory(pq) {
  try {
    return pq?.kind === 'care' ? normalizeStory(pq.care?.story) : null;
  } catch {
    return null;
  }
}

// ── While Refiner reads: how one read ends, the outcome stored with the run and the first step's line ───────────────
/** The first step's line when a read ended without a story (time limit, a failure, no model). */
export const STORY_NOT_READY = 'Story not ready · continue from your message.';

/** The reason codes a not-ready read may store (readStory's `reason` values), nothing else. */
export const STORY_READ_REASONS = Object.freeze(['timeout', 'model call failed', 'no model', 'cost limit', 'rate limited',
  'too long', 'busy', 'unreadable reply', 'aborted']);

const SKIP_REASONS = Object.freeze(['skip', 'switch']);
const clampReason = (r) => (STORY_READ_REASONS.includes(r) ? r : 'model call failed');

/** How a read ended: `interrupted` (a Pause or Stop) wins over everything, then a Skip or switch-off (`skipped`), then
 *  `story` or `none` for a read that answered, else `not-ready` with a known reason. Never throws. */
export function storyReadOutcome(result, { skipped = null, interrupted = false } = {}) {
  if (interrupted) return { state: 'interrupted' };
  if (SKIP_REASONS.includes(skipped)) return { state: 'skipped', reason: skipped };
  if (isObject(result) && result.ok === true) return result.story ? { state: 'story' } : { state: 'none' };
  return { state: 'not-ready', reason: clampReason(isObject(result) ? result.reason : undefined) };
}

/** A stored outcome → `{ state, reason }` for `skipped` (skip, switch) or `not-ready` (a known reason), else null. */
export function normalizeStoryRead(raw) {
  if (!isObject(raw)) return null;
  if (raw.state === 'skipped' && SKIP_REASONS.includes(raw.reason)) return { state: 'skipped', reason: raw.reason };
  if (raw.state === 'not-ready' && STORY_READ_REASONS.includes(raw.reason)) return { state: 'not-ready', reason: raw.reason };
  return null;
}

/** True only for a Start (`care`) ask marked `storyNotReady` that carries no story. Never throws. */
export function careNotReady(pq) {
  try {
    return pq?.kind === 'care' && pq.care?.storyNotReady === true && !careStory(pq);
  } catch {
    return false;
  }
}

/** The late-result guard: a read may apply its story only while the stored revision is still the one it started from. */
export function storyRevisionCurrent(base, story) {
  try {
    return (story?.revision ?? 0) === base;
  } catch {
    return false;
  }
}

/** The size the first step (the Start ask) reads: the stored story's size when it stays inside the variant that
 *  started (a requirements run: medium or large; any other run: small), else the run's own size. A run with no size
 *  gets none. Never throws. */
export function careSizeOf(input) {
  const runSize = input?.runSize;
  try {
    const { requirementsRun, story } = input;
    if (!GUIDE_SIZES.includes(runSize)) return runSize ?? null;
    const size = normalizeStory(story)?.size;
    const allowed = requirementsRun === true ? ['medium', 'large'] : ['small'];
    return allowed.includes(size) ? size : runSize;
  } catch {
    return runSize ?? null;
  }
}
