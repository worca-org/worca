// src/shared/shape/story-edit.mjs — the edits a person makes on a Story while the first step is open (shaperSmallRuns):
// change a part, remove it, have Refiner fill the open ones, and which ids are open. Pure rules over a normalized story
// (normalizeStory): each applied edit returns `{ ok: true, story }` with the revision bumped by 1, each refusal
// `{ ok: false, code }` and no story. The input is never changed. Pure, browser-safe, never throws.
import { GUIDE_CHECK_IDS, GUIDE_CHECK_LABELS, GUIDE_SIZES } from '../prompt-check/assessment.mjs';
import { cleanFill } from '../prompt-check/write-out.mjs';
import { normalizeStory, STORY_BY } from './story.mjs';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const refuse = (code) => ({ ok: false, code });
const bumped = (story, parts, removed) => ({ ...story, revision: story.revision + 1, parts, removed });

/** The open ids (the story's `removed`), in stored order; none for a record that is no story. */
export function storyOpenIds(raw) {
  const story = normalizeStory(raw);
  return story ? story.removed.map((p) => p.id) : [];
}

/** A part's text changed by the person: same place, the cleaned text, by the person. */
export function changeStoryPart(raw, { id, text } = {}) {
  const story = normalizeStory(raw);
  if (!story) return refuse('not-a-story');
  const at = story.parts.findIndex((p) => p.id === id);
  if (at < 0) return refuse('unknown-part');
  const clean = cleanFill(text);
  if (!clean) return refuse('empty');
  if (clean === story.parts[at].text) return refuse('unchanged');
  const parts = story.parts.map((p, i) => (i === at ? { ...p, text: clean, by: STORY_BY.person } : p));
  return { ok: true, story: bumped(story, parts, story.removed) };
}

/** A part removed by the person: it becomes open (appended to `removed`, by the person) and its text is dropped. */
export function removeStoryPart(raw, { id } = {}) {
  const story = normalizeStory(raw);
  if (!story) return refuse('not-a-story');
  const p = story.parts.find((x) => x.id === id);
  if (!p) return refuse('unknown-part');
  const parts = story.parts.filter((x) => x.id !== id);
  return { ok: true, story: bumped(story, parts, [...story.removed, { id: p.id, label: p.label, by: STORY_BY.person }]) };
}

/** Refiner's proposals for the open parts: each open id with a usable cleaned proposal becomes a part by Refiner, after
 *  the kept parts in the five parts' order; the rest stay open. Nothing filled: the story as it is, `filled: 0`. */
export function fillStoryParts(raw, proposals) {
  const story = normalizeStory(raw);
  if (!story || story.removed.length === 0) return refuse('nothing-open');
  const own = isObject(proposals) ? proposals : {};
  const open = new Set(story.removed.map((p) => p.id));
  const filled = [];
  for (const id of GUIDE_CHECK_IDS) {
    if (!open.has(id) || !Object.hasOwn(own, id)) continue;
    const text = cleanFill(own[id]);
    if (text) filled.push({ id, label: GUIDE_CHECK_LABELS[story.register][id], text, by: STORY_BY.refiner });
  }
  if (filled.length === 0) return { ok: true, story, filled: 0 };
  const done = new Set(filled.map((p) => p.id));
  return {
    ok: true, filled: filled.length,
    story: bumped(story, [...story.parts, ...filled], story.removed.filter((p) => !done.has(p.id))),
  };
}

/** Refiner's size for the story, read again after an edit: the same story at the same revision with `size` set. A size
 *  never bumps the revision, so an edit typed while sizing stays on a valid base. */
export function setStorySize(raw, size) {
  const story = normalizeStory(raw);
  if (!story) return refuse('not-a-story');
  if (!GUIDE_SIZES.includes(size)) return refuse('bad-size');
  return { ok: true, story: { ...story, size } };
}
