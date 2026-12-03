// ui/public/requirements-ticket-model.mjs — the pure model behind the ticket send form: merging ticked fields into the
// description, the section -> field mapping, the "needs these" list, the settable pickers and the Send gate. No DOM, no fetch.

const DESCRIPTION = 'description';
// Ids Worca always fills itself when it creates a ticket.
const SUPPLIED = new Set(['project', 'issuetype', 'summary', 'description', 'labels']);
// Kinds that must carry a value before Send; `other` and any unknown kind never block (I4).
const BLOCKING = new Set(['list', 'text', 'number', 'date']);

// Jira's key format, used when a source declares none.
const DEFAULT_FORMAT = { keyPattern: '^[A-Z][A-Z0-9_]*-\\d+$', keyFlags: 'i', upperCase: true };

const idOf = (x) => (x && typeof x === 'object' ? x.id : x);
const keyOf = (x) => (x && typeof x === 'object' ? x.key : x);
// The section pseudo targets a tracker offers through its rules.sectionTargets: a new comment, and "not sent".
const COMMENT = '@comment';
const SKIP = '@skip';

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

/** { sectionKey: fieldId }: the remembered choice while it is still a target (or an offered pseudo id), else the Description target. */
export function defaultMapping(sections, remembered, targets, pseudo = []) {
  const live = new Set([...(targets || []).map(idOf), ...(pseudo || [])]);
  const mapping = {};
  for (const s of sections || []) {
    const key = keyOf(s);
    const was = remembered && remembered[key];
    mapping[key] = was && live.has(was) ? was : DESCRIPTION;
  }
  return mapping;
}

/** The pseudo section targets a tracker's rules.sectionTargets offer: 'comment' → '@comment', 'skip' → '@skip'. */
export function pseudoOf(sectionTargets) {
  const offered = sectionTargets || [];
  return [...(offered.includes('comment') ? [COMMENT] : []), ...(offered.includes('skip') ? [SKIP] : [])];
}

/** The section select's options: Description first, then the text targets, then New comment and Not sent when offered. */
export function sectionTargetOptions(targets, sectionTargets) {
  const options = [{ value: DESCRIPTION, label: 'Description' }];
  for (const t of targets || []) {
    const id = idOf(t);
    if (id !== DESCRIPTION) options.push({ value: id, label: (t && t.name) || id });
  }
  const offered = pseudoOf(sectionTargets);
  if (offered.includes(COMMENT)) options.push({ value: COMMENT, label: 'New comment' });
  if (offered.includes(SKIP)) options.push({ value: SKIP, label: 'Not sent' });
  return options;
}

const hasValue = (v) => (Array.isArray(v) ? v.length > 0 : v != null && String(v) !== '');
const emptyOf = (f) => (f.multi ? [] : '');
const sameValue = (f, a, b) => {
  if (!f.multi) return String(a ?? '') === String(b ?? '');
  const x = [...(a || [])].map(String).sort();
  const y = [...(b || [])].map(String).sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

/** The settable values to send: only ids whose value differs from `current` (a multi value in any order is the same). An emptied field that
 *  has a current value is a clear (null, or [] for a multi field); an empty field with none is left out. */
export function changedValues(settable, values) {
  const out = {};
  for (const f of settable || []) {
    if (!values || values[f.id] === undefined) continue;
    const v = values[f.id];
    if (!hasValue(v)) {
      if (hasValue(f.current)) out[f.id] = f.multi ? [] : null;
    } else if (!sameValue(f, v, f.current)) {
      out[f.id] = f.multi ? [...v] : String(v);
    }
  }
  return out;
}

/** The pickers' starting values: the issue's own (`current`), else the remembered. On an existing issue a remembered value fills only a field
 *  with no current value; on a new one it fills every field. */
export function settableDefaults(settable, remembered, mode) {
  const out = {};
  for (const f of settable || []) {
    const was = remembered && remembered[f.id];
    const own = mode === 'existing' && hasValue(f.current) ? f.current : undefined;
    const v = own !== undefined ? own : hasValue(was) ? was : emptyOf(f);
    out[f.id] = Array.isArray(v) ? [...v] : v;
  }
  return out;
}

// A pasted link's ticket key: Jira's /browse/KEY and ?selectedIssue=KEY, GitHub's github.com/owner/repo/issues/N (or /pull/N).
const LINK_KEYS = [
  (s) => (/(?:\/browse\/|[?&]selectedIssue=)([A-Za-z][A-Za-z0-9_]*-\d+)\b/.exec(s) || [])[1],
  (s) => { const m = /github\.com\/([^/\s#?]+\/[^/\s#?]+)\/(?:issues|pull)\/(\d+)\b/i.exec(s); return m ? `${m[1]}#${m[2]}` : undefined; },
];

/** The ticket key a typed or pasted text names in this key format (fmt: the source's importFormat), else null. */
export function ticketKeyHint(fmt, text) {
  const f = fmt || DEFAULT_FORMAT;
  const re = new RegExp(f.keyPattern, f.keyFlags || '');
  const s = String(text || '').trim();
  const key = re.test(s) ? s : LINK_KEYS.map((fn) => fn(s)).find((k) => k && re.test(k));
  if (!key) return null;
  return f.upperCase ? key.toUpperCase() : key;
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
 *  the section. A refusal without an id has none either. Nor a field that has a picker (read.settable): its message shows under the picker. */
export function refusedInputs(refusals, read, opts = {}) {
  const settable = (read && read.settable) || [];
  const known = new Map([...((read && read.required) || []), ...((read && read.targets) || []), ...settable].map((f) => [f.id, f]));
  const pickers = new Set(settable.map((f) => f.id));
  const mapped = Object.values(opts.mapped || {});
  return (refusals || []).map((r) => {
    if (r.id == null || SUPPLIED.has(r.id) || (r.id === 'priority' && opts.priority)) return { id: r.id, name: r.name, message: r.message, input: null };
    if (mapped.includes(r.id)) return { id: r.id, name: r.name, message: `${r.message} Map its sections to another field.`, input: null };
    if (pickers.has(r.id)) return { id: r.id, name: r.name, message: r.message, input: null };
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
