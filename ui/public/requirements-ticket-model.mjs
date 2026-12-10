// ui/public/requirements-ticket-model.mjs — the pure model behind the Jira send form: merging ticked Jira fields into the
// description, the section -> field mapping, the "Jira needs these" list and the Send gate. No DOM, no fetch.

const DESCRIPTION = 'description';
// Ids Worca always fills itself when it creates a ticket.
const SUPPLIED = new Set(['project', 'issuetype', 'summary', 'description', 'labels']);
// Kinds that must carry a value before Send; `other` and any unknown kind never block (I4).
const BLOCKING = new Set(['list', 'text', 'number', 'date']);

const idOf = (x) => (x && typeof x === 'object' ? x.id : x);
const keyOf = (x) => (x && typeof x === 'object' ? x.key : x);

/** The description with each ticked field appended as "## <name>" + its text, in the order of `fields`. */
export function mergeFields(description, fields, pickedIds) {
  const picked = new Set(pickedIds || []);
  let out = description || '';
  for (const f of fields || []) {
    if (!picked.has(f.id)) continue;
    out = `${out}${out ? '\n\n' : ''}## ${f.name}\n\n${f.text}`;
  }
  return out;
}

/** { sectionKey: fieldId }: the remembered choice while it is still a target, else the Description target. */
export function defaultMapping(sections, remembered, targets) {
  const live = new Set((targets || []).map(idOf));
  const mapping = {};
  for (const s of sections || []) {
    const key = keyOf(s);
    const was = remembered && remembered[key];
    mapping[key] = was && live.has(was) ? was : DESCRIPTION;
  }
  return mapping;
}

/** The required fields Jira still needs from the person; `priority` is Worca's own once one is chosen (opts.priority). */
export function neededFields(required, mapping, filledIds, opts = {}) {
  const skip = new Set([...SUPPLIED, ...Object.values(mapping || {}), ...(filledIds || [])]);
  if (opts.priority) skip.add('priority');
  return (required || []).filter((f) => !skip.has(f.id));
}

/** The input a field of this kind is edited with. */
export function fieldInput(kind, allowed, multi) {
  switch (kind) {
    case 'list': return { type: 'select', options: allowed, multi: !!multi };
    case 'text': return { type: 'textarea' };
    case 'number': return { type: 'number' };
    case 'date':
    case 'datetime': return { type: 'date' };
    case 'other': return { type: 'link' };
    default: return { type: 'text' };
  }
}

const filled = (v) => (Array.isArray(v) ? v.length > 0 : v != null && String(v).trim() !== '');

/** True when every needed field of a blocking kind has a value. */
export function canSend({ needed, values }) {
  return (needed || []).every((f) => !BLOCKING.has(f.kind) || filled((values || {})[f.id]));
}

/** One descriptor per refused field: its input and Jira's message. Kind and choices come from the refusal, else the last read. A field Worca
 *  fills itself (its supplied ones, and the priority when one is chosen: opts.priority) has no input, only the message: a value typed there
 *  would replace what the preview shows. Nor a field a section is mapped to (opts.mapped: the mapping): its value would replace
 *  the section. A refusal without an id has none either. */
export function refusedInputs(refusals, read, opts = {}) {
  const known = new Map([...((read && read.required) || []), ...((read && read.targets) || [])].map((f) => [f.id, f]));
  const mapped = Object.values(opts.mapped || {});
  return (refusals || []).map((r) => {
    if (r.id == null || SUPPLIED.has(r.id) || (r.id === 'priority' && opts.priority)) return { id: r.id, name: r.name, message: r.message, input: null };
    if (mapped.includes(r.id)) return { id: r.id, name: r.name, message: `${r.message} Map its sections to another field.`, input: null };
    const f = known.get(r.id) || {};
    const kind = r.kind || f.kind;
    const allowed = r.kind ? r.allowed : (r.allowed || f.allowed);
    const multi = r.kind ? r.multi : (r.multi || f.multi);
    return { id: r.id, name: r.name, message: r.message, input: fieldInput(kind, allowed, multi) };
  });
}

/** A connection's label: "<source> · <profile>" when several sources exist, else the profile (the source when it has none). */
export function connLabel(source, profile, several) {
  if (!profile) return source;
  return several ? `${source} · ${profile}` : profile;
}
