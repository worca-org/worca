// ui/public/shape/story-edit.mjs — change, remove and Fill in again on the first step's Story (flag shaperSmallRuns),
// wired by story-fold.mjs. The pencil turns a part's proposal into a field in place (Enter saves, Escape leaves, a blur
// keeps the field and its draft); the X makes the part open; "Fill in again" has Refiner fill the open parts. Each
// edit posts to POST /api/shape/pipelines/:pid/story, and the engine re-emits the first step at the next revision,
// which rebuilds the card. So what must survive that repaint lives in a per-pipeline view state: the pending result
// (the revision it waits for, where the focus goes, what the status line says), the Effort pick, both folds' open
// state and an open field's draft. A reload drops it. Every story text is set through textContent, value and title.
import { cleanFill, GUIDE_FILL_MAX } from '../../../src/shared/prompt-check/write-out.mjs';
import { storyHead } from '../../../src/shared/shape/story.mjs';
import { removeStoryPart, storyOpenIds } from '../../../src/shared/shape/story-edit.mjs';

export const FILL_LABEL = 'Fill in again';
export const FILL_TITLE = 'Refiner fills in the open parts again';
const FILL_BUSY = 'Refiner is filling in the open parts';
const FILLING = 'Refiner fills in the open parts…';
const NOTHING_ADDED = 'Refiner had nothing to add.';
const NOT_OPEN = 'This story can no longer be changed.';
const NOT_WORKED = 'That did not work. Try again.';

/** POSTs one edit; `{ ok: true, filled?, version? }` (`version`: the frame version a Start may answer with after this
 *  edit, a whole number or "N.M"), or `{ ok: false, error }` with the server's message. Never throws. */
export async function postStoryEdit(pipelineId, body, { fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl(`/api/shape/pipelines/${encodeURIComponent(pipelineId)}/story`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    let out = null;
    try { out = await res.json(); } catch { out = null; }
    if (res.ok && out && out.ok === true) {
      const version = Number.isInteger(out.version) || (typeof out.version === 'string' && /^\d+\.\d+$/.test(out.version)) ? out.version : undefined;
      return { ok: true, ...(Number.isInteger(out.filled) ? { filled: out.filled } : {}), ...(version !== undefined ? { version } : {}) };
    }
    const message = out && out.error && typeof out.error.message === 'string' && out.error.message ? out.error.message : NOT_WORKED;
    return { ok: false, error: message };
  } catch {
    return { ok: false, error: NOT_WORKED };
  }
}

const views = new Map();   // pipeline id → its view state, for this page's life

const fresh = () => ({ pending: null, field: null, busy: null, focus: null, wired: [] });

/** The view state of a pipeline's Story (a throwaway one with no pipeline): `pending` `{ revision, target, status,
 *  card }`, `pick`, `storyOpen`, `estimateOpen`, `field` `{ id, draft, focused }`, `busy`, `focus` (the storyFocusKey
 *  of the focused control, which a repaint focuses again), and `wired` (the wirings on the page: the same run can be
 *  drawn on more than one surface). */
export function storyViewState(pipelineId) {
  if (!pipelineId) return fresh();
  let vs = views.get(pipelineId);
  if (!vs) { vs = fresh(); views.set(pipelineId, vs); }
  return vs;
}

const PART_ROW = '.care-story .rd-kv-row[data-fact]';

/** The key of a first step control `target` inside the card `root` (`.care-start`), which a repaint can find again:
 *  'go', 'radio:{position}', 'estimate-fold', 'story-head', 'fill', 'pencil:{id}' or 'x:{id}'; null for anything else. */
export function storyFocusKey(root, target) {
  if (!root || !target || target === root || typeof target.matches !== 'function' || !root.contains(target)) return null;
  if (target.matches('.care-go')) return 'go';
  if (target.matches('[role="radio"][data-position]')) return `radio:${target.dataset.position}`;
  if (target.matches('button.care-fold')) return 'estimate-fold';
  if (target.matches('.care-story button.plan-check-line')) return 'story-head';
  if (target.matches('button.care-story-fill')) return 'fill';
  const row = target.matches('button') ? target.closest(PART_ROW) : null;
  if (row && root.contains(row)) {
    const at = [...row.querySelectorAll('button')].indexOf(target);
    if (at === 0) return `pencil:${row.dataset.fact}`;
    if (at === 1) return `x:${row.dataset.fact}`;
  }
  return null;
}

/** The control of `key` (storyFocusKey) inside the card `root`, or null when that card has none. */
export function storyFocusTarget(root, key) {
  if (!root || typeof key !== 'string') return null;
  if (key === 'go') return root.querySelector('.care-go');
  if (key === 'estimate-fold') return root.querySelector('button.care-fold');
  if (key === 'story-head') return root.querySelector('.care-story button.plan-check-line');
  if (key === 'fill') return root.querySelector('button.care-story-fill');
  const m = /^(radio|pencil|x):(\w+)$/.exec(key);
  if (!m) return null;
  if (m[1] === 'radio') return root.querySelector(`[role="radio"][data-position="${m[2]}"]`);
  const row = [...root.querySelectorAll(PART_ROW)].find((r) => r.dataset.fact === m[2]);
  return row?.querySelectorAll('button')[m[1] === 'pencil' ? 0 : 1] || null;
}

/**
 * Wires the pencils, the X buttons and "Fill in again" of a Story fold `el` drawn for `story`.
 * `opts.send(pipelineId, body)` defaults to postStoryEdit. `opts.seen` is the frame version the card was drawn from,
 * sent on change and remove bodies when it is not null. Returns `{ focusPending(), flushOpen() }`.
 */
export function wireStoryEdits(doc, el, story, { pipelineId = null, send = postStoryEdit, seen = null } = {}) {
  const vs = storyViewState(pipelineId);
  const status = el.querySelector('.care-story-status');
  // The new head, announced after a removal or a fill, is already on screen as the head: it is only read out.
  const say = (text) => {
    if (!status) return;
    status.classList.toggle('sr-only', text === storyHead(story));
    status.textContent = text;
  };
  const rowOf = (id) => el.querySelector(`.rd-kv-row[data-fact="${id}"]`);
  const pencilOf = (id) => rowOf(id)?.querySelectorAll('button')[0] || null;
  const xOf = (id) => rowOf(id)?.querySelectorAll('button')[1] || null;
  const fillBtn = () => el.querySelector('button.care-story-fill');
  const partOf = (id) => story.parts.find((p) => p.id === id) || null;
  const seenPart = seen != null ? { seen } : {};
  let field = null;   // { id, input, text }
  let card = null;    // the card this fold was fitted into

  const setBusy = (on) => {
    const b = fillBtn();
    if (!b) return;
    if (on) {
      b.setAttribute('aria-disabled', 'true');
      b.title = FILL_BUSY;
      b.setAttribute('aria-description', FILL_BUSY);
    } else {
      b.removeAttribute('aria-disabled');
      b.title = FILL_TITLE;
      b.removeAttribute('aria-description');
    }
  };

  function closeField({ keepDraft = false } = {}) {
    if (!field) return;
    field.input.remove();
    field.text.hidden = false;
    if (!keepDraft) vs.field = null;
    field = null;
  }
  function openField(id, { draft = null, focus = true } = {}) {
    const p = partOf(id);
    const row = rowOf(id);
    const text = row?.querySelector('.care-story-text');
    if (!p || !text) return;
    if (field) closeField();
    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'input input-sm care-story-input';
    input.setAttribute('aria-label', p.label);
    input.maxLength = GUIDE_FILL_MAX;
    input.value = draft ?? p.text;
    text.hidden = true;
    text.after(input);
    field = { id, input, text };
    vs.field = { id, draft: input.value, focused: false };
    input.addEventListener('input', () => { if (vs.field && vs.field.id === id) vs.field.draft = input.value; });
    input.addEventListener('focus', () => { if (vs.field && vs.field.id === id) vs.field.focused = true; });
    input.addEventListener('blur', () => { if (vs.field && vs.field.id === id) vs.field.focused = false; });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeField();
        pencilOf(id)?.focus();
        return;
      }
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      void saveField();
    });
    if (focus) { input.focus(); input.select(); }
  }

  /** The open field's change as an edit body, or null when it is empty or unchanged. */
  const changeOf = () => {
    if (!field) return null;
    const clean = cleanFill(field.input.value);
    const p = partOf(field.id);
    if (!clean || !p || clean === p.text) return null;
    return { revision: story.revision, action: 'change', id: field.id, text: field.input.value, ...seenPart };
  };

  /** One send in flight per Story. `pending` is recorded before the send; an applied edit is finished by the repaint
   *  at its revision (focusPending), a refusal or a fill that added nothing here. */
  async function run(body, pending, acted) {
    if (vs.busy) return null;
    if (!pipelineId) { say(NOT_OPEN); acted()?.focus(); return { ok: false, error: NOT_OPEN }; }
    vs.busy = body.action;
    vs.pending = { ...pending, card };
    const mine = vs.pending;
    let out;
    try { out = await send(pipelineId, body); } catch { out = { ok: false, error: NOT_WORKED }; }
    if (!out || typeof out !== 'object') out = { ok: false, error: NOT_WORKED };
    vs.busy = null;
    vs.wired = vs.wired.filter((w) => w.el.isConnected);
    for (const w of vs.wired) w.api.idle();
    if (out.ok && !(body.action === 'fill' && out.filled === 0)) return out;
    if (vs.pending === mine) vs.pending = null;
    // The fold that acted, or its card's newer fold, or else the newest one on the page.
    const own = (el.isConnected && api) || vs.wired.filter((w) => w.api.card() === card).at(-1)?.api || vs.wired.at(-1)?.api || api;
    own.answered(out.ok ? NOTHING_ADDED : out.error || NOT_WORKED, pending.acted);
    return out;
  }

  /** `{ ok, version? }`: ok when nothing needed saving or the change was saved; `version` is the server's start
   *  version for a saved change, when it gave one. */
  async function saveField() {
    const body = changeOf();
    if (!body) {
      const id = field?.id;
      closeField();
      if (id) pencilOf(id)?.focus();
      return { ok: true };
    }
    const out = await run(body, { revision: story.revision + 1, target: { kind: 'pencil', id: body.id }, status: '', field: body.id,
      acted: { kind: 'field', id: body.id } }, () => field?.input);
    if (!out?.ok) return { ok: false };
    return out.version !== undefined ? { ok: true, version: out.version } : { ok: true };
  }

  for (const p of story.parts) {
    pencilOf(p.id)?.addEventListener('click', () => { if (!(field && field.id === p.id)) openField(p.id); else field.input.focus(); });
    xOf(p.id)?.addEventListener('click', () => {
      if (vs.busy) return;
      const at = story.parts.findIndex((x) => x.id === p.id);
      const next = story.parts[at + 1];
      const after = removeStoryPart(story, { id: p.id });
      void run({ revision: story.revision, action: 'remove', id: p.id, ...seenPart }, {
        revision: story.revision + 1, target: next ? { kind: 'pencil', id: next.id } : { kind: 'fill' },
        status: after.ok ? storyHead(after.story) : '', acted: { kind: 'x', id: p.id },
      }, () => xOf(p.id));
    });
  }
  fillBtn()?.addEventListener('click', () => {
    if (vs.busy) return;
    if (pipelineId) { setBusy(true); say(FILLING); }
    void run({ revision: story.revision, action: 'fill' }, {
      revision: story.revision + 1, target: { kind: 'first-filled', open: storyOpenIds(story) }, status: 'head', acted: { kind: 'fill' },
    }, fillBtn);
  });

  // A repaint keeps an open field and its draft, unless the change it held is the one this revision applied.
  const p = vs.pending;
  if (vs.field && p && p.field === vs.field.id && story.revision >= p.revision) vs.field = null;
  const kept = vs.field;
  if (kept && partOf(kept.id)) openField(kept.id, { draft: kept.draft, focus: false });
  else vs.field = null;
  if (kept && vs.field) vs.field.focused = kept.focused;
  // A fill in flight survives the repaint its sizing frame causes: the rebuilt fold says it fills again.
  if (vs.busy === 'fill') { setBusy(true); say(FILLING); }

  const controlOf = (acted) => {
    if (!acted) return null;
    if (acted.kind === 'fill') return fillBtn();
    if (acted.kind === 'x') return xOf(acted.id);
    if (acted.kind === 'field') return field && field.id === acted.id ? field.input : pencilOf(acted.id);
    return null;
  };
  const api = {
    idle: () => setBusy(false),
    answered: (text, acted) => { say(text); controlOf(acted)?.focus(); },
    card: () => card,
    /** At or past the pending result's revision: say its status, focus its target and clear it. Below: nothing. The
     *  result belongs to the card that acted: another surface drawing the same run leaves it while that card is on the
     *  page. */
    focusPending(fitted = null) {
      card = fitted;
      const pend = vs.pending;
      if (!pend) {
        if (field && vs.field?.focused) field.input.focus();
        return;
      }
      if (story.revision < pend.revision) return;
      if (pend.card && pend.card !== card && pend.card.isConnected) return;
      vs.pending = null;
      say(pend.status === 'head' ? storyHead(story) : pend.status || '');
      let target = null;
      if (pend.target.kind === 'pencil') target = pencilOf(pend.target.id) || fillBtn();
      else if (pend.target.kind === 'fill') target = fillBtn();
      else if (pend.target.kind === 'first-filled') {
        const first = story.parts.find((x) => pend.target.open.includes(x.id));
        target = (first && pencilOf(first.id)) || fillBtn();
      }
      target?.focus();
    },
    /** Start requirements with a field open: saves a changed, non-empty draft first. `{ ok, version? }`: Start goes on
     *  when ok, answering with `version` when the save gave one (else with the card's own version). */
    async flushOpen() {
      if (!changeOf()) return { ok: true };
      return saveField();
    },
  };
  vs.wired = [...vs.wired.filter((w) => w.el.isConnected), { el, api }];
  return api;
}
