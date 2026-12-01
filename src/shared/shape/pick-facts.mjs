// src/shared/shape/pick-facts.mjs — Shaper slice 16 (R-po-3): the facts of the criteria picks record. pickFacts builds
// the words each pick's Decisions row reads (slice 13); fitPickFacts shortens them by a fixed ladder until the whole
// record fits the audit log's cap (the caller's `fits`, src/core/artifacts.mjs metaFits), so every pick keeps its row.
// Pure and browser-safe: no imports, never mutates its input.

const FACT_MAX = 200;
const ROW_FIELDS = ['question', 'label', 'plainQuestion', 'plainLabel'];
const OTHER_FIELDS = ['others', 'plainOthers'];

/** The rungs, tried in order: `others` cuts (0 drops) the other answers, `row` cuts the four row fields. */
export const PICK_RUNGS = Object.freeze([
  Object.freeze({}),
  Object.freeze({ others: 60 }),
  Object.freeze({ others: 0 }),
  Object.freeze({ others: 0, row: 120 }),
  Object.freeze({ others: 0, row: 80 }),
  Object.freeze({ others: 0, row: 48 }),
  Object.freeze({ others: 0, row: 24 }),
]);

/** A text over `max` UTF-16 units, cut to `max` with "…" included and no lone high surrogate left before it. */
function shorten(text, max) {
  if (typeof text !== 'string' || text.length <= max) return text;
  let s = text.slice(0, max - 1);
  const last = s.charCodeAt(s.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) s = s.slice(0, -1);
  return `${s}…`;
}

/** The record's facts: per decision its id, the choice and the words of its row, each text cut to 200. */
export function pickFacts(decisions, picks) {
  const cut = (t) => String(t ?? '').slice(0, FACT_MAX);
  return { count: decisions.length, picks: decisions.map((x) => {
    const c = picks?.[x.id];
    // The option is found as decisionClarifications finds it.
    const opts = Array.isArray(x.options) ? x.options : [];
    const value = c ?? x.recommended;
    const chosen = opts.find((o) => o.value === value) || opts.find((o) => o.value === x.recommended) || null;
    const rest = opts.filter((o) => o !== chosen);
    return { id: x.id, choice: typeof c === 'string' ? c.slice(0, FACT_MAX) : (x.recommended ?? null),
      question: cut(x.text), label: cut(chosen?.label), others: rest.map((o) => cut(o.label)),
      ...(x.plain ? { plainQuestion: cut(x.plain) } : {}), ...(chosen?.plain ? { plainLabel: cut(chosen.plain) } : {}),
      ...(rest.some((o) => o.plain) ? { plainOthers: rest.map((o) => cut(o.plain || o.label)) } : {}) };
  }) };
}

function onRung(pick, { others, row }) {
  const out = {};
  for (const [k, v] of Object.entries(pick)) {
    if (OTHER_FIELDS.includes(k) && others !== undefined) {
      if (others === 0) continue;
      out[k] = Array.isArray(v) ? v.map((t) => shorten(t, others)) : v;
    } else out[k] = row !== undefined && ROW_FIELDS.includes(k) ? shorten(v, row) : v;
  }
  return out;
}

/** The first rung of PICK_RUNGS whose facts `fits(candidate)` accepts, else the last rung. */
export function fitPickFacts(facts, fits) {
  if (!Array.isArray(facts?.picks)) return facts;
  let candidate = facts;
  for (const rung of PICK_RUNGS) {
    candidate = rung === PICK_RUNGS[0] ? facts : { ...facts, picks: facts.picks.map((p) => onRung(p, rung)) };
    if (fits(candidate)) return candidate;
  }
  return candidate;
}
