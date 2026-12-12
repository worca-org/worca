// src/core/pr-template.mjs
// The repository's own pull request template, read from git (not from a worktree that may be gone).
// Locations follow what each host recognises; Bitbucket has no file convention, so it gets none.
// A PULL_REQUEST_TEMPLATE/ directory of several templates is deliberately ignored: which one applies
// is the author's choice on the host, so the default three-section draft is the honest fallback.
import { gitOutput } from './git-info.mjs';

/** The longest template handed to the model; a longer one is cut at a line break. */
export const PR_TEMPLATE_CAP = 8_000;

const NAME = 'pull_request_template.md';
const DIRS = {
  github: ['.github', '', 'docs'],
  azure: ['.azuredevops', '.vsts', 'docs', ''],
};

/** Directories ('' = repo root) searched for `forge`, in priority order; [] when the host has no convention. */
export function templateDirs(forge = 'github') {
  if (forge === 'azure') return DIRS.azure;
  if (forge === 'bitbucket' || forge === 'bitbucket-server') return [];
  return DIRS.github;
}

// git-info's guarded runner: no repository-local hook or config command runs (git-guard.mjs).
const defaultGit = (args, cwd) => gitOutput(cwd, args);

/** Cut `text` to PR_TEMPLATE_CAP at a line break (pure). A cut that lands inside a comment or a code fence moves
 *  back to just before the block, so the template never ends inside one. */
export function capTemplate(text) {
  const t = String(text ?? '');
  if (t.length <= PR_TEMPLATE_CAP) return t;
  const head = t.slice(0, PR_TEMPLATE_CAP);
  const nl = head.lastIndexOf('\n');
  const cut = nl >= PR_TEMPLATE_CAP * 0.8 ? head.slice(0, nl) : head;
  const lines = cut.split('\n');
  const s = scan(lines);
  if (!s.open) return cut.trimEnd();
  const at = lines.slice(0, s.openLine).reduce((n, l) => n + l.length + 1, 0) + (s.open === 'comment' ? s.openCol : 0);
  return cut.slice(0, at).trimEnd();
}

/**
 * The repo's PR template text for `forge`, or null. Reads at the first of `refs` that resolves (the base remote's
 * default branch, the PR's base, then the run's feature branch / HEAD): a resolving ref with no template is the
 * answer, so a template the run added on its own branch is never used while a base ref resolves. `git` is injectable for tests:
 * (args, cwd) -> stdout string, or null on failure.
 * @returns {Promise<string|null>}
 */
export async function findPrTemplate(projectDir, { forge = 'github', refs = ['HEAD'], git = defaultGit } = {}) {
  const dirs = templateDirs(forge);
  if (!projectDir || !dirs.length) return null;
  for (const ref of refs.filter(Boolean)) {
    let resolved = false;
    for (const dir of dirs) {
      const listing = await git(['ls-tree', '--full-tree', '--name-only', ref, ...(dir ? [`${dir}/`] : [])], projectDir);
      if (listing == null) break;   // this ref does not resolve: try the next one
      resolved = true;
      const path = listing.split('\n').map((l) => l.trim()).find((l) => (dir ? l.slice(dir.length + 1) : l).toLowerCase() === NAME
        && (!dir || l.toLowerCase().startsWith(`${dir.toLowerCase()}/`)));
      if (!path) continue;
      const text = await git(['show', `${ref}:${path}`], projectDir);
      if (text != null && text.trim()) return capTemplate(text.replace(/\r\n/g, '\n'));
    }
    if (resolved) return null;
  }
  return null;
}

// A template's bare `Closes #` placeholder: with nothing after the number sign it would reach the PR as a
// broken empty reference beside worca's own Closes/Refs line (added on create), so the empty line is dropped.
const EMPTY_ISSUE_LINE = /^[ \t]*(?:[-*][ \t]+)?(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?)(?:[ \t]*:[ \t]*(?:#[ \t]*)?|[ \t]*#[ \t]*)(?:<!--.*?-->[ \t]*)?$/i;

/** Drop lines that are only an empty issue reference, and the blank line that was left doubled (pure). */
export function dropEmptyIssueRefs(text) {
  const lines = String(text ?? '').split('\n');
  const kept = lines.filter((l) => !EMPTY_ISSUE_LINE.test(l));
  return kept.length === lines.length ? kept.join('\n') : kept.join('\n').replace(/\n{3,}/g, '\n\n');
}

const ISSUE_LEAD = /^([ \t]*(?:[-*][ \t]+)?)(close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?)([ \t]*:)?/i;

/** The template with its first empty issue reference filled with `ref` (`#12` or `owner/repo#12`), keeping the
 *  keyword; unchanged when `ref` is empty or the template has none (pure). */
export function fillIssueRef(template, ref) {
  if (!ref) return template;
  const lines = String(template ?? '').split('\n');
  const { states } = scanBlocks(lines);
  const i = lines.findIndex((l, k) => states[k] === 'text' && EMPTY_ISSUE_LINE.test(l));
  if (i < 0) return template;
  const [, lead, kw, colon] = ISSUE_LEAD.exec(lines[i]);
  lines[i] = `${lead}${kw}${colon || ''} ${ref}`;
  return lines.join('\n');
}

// ── Enforcing the template's fixed parts on the model's draft ──────────────────
// The prompt asks the model to keep the checklist and boilerplate; these pure helpers make sure of it.

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t#]*$/;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;
const CHECK_ITEM = /^([ \t]*[-*][ \t]+)\[([ xX])\][ \t]+(.*)$/;
const WORD_MATCH = 0.6;   // share of a template text's words the draft must keep to count as the same text
const FIXED_MIN_WORDS = 12;   // shorter text is a placeholder or a hint the model replaces, not boilerplate

/** scanBlocks with where the block still open at the end began: its line, and the column of its `<!--`. */
function scan(lines) {
  const states = [];
  let fence = null;
  let comment = false;
  let openLine = -1;
  let openCol = -1;
  lines.forEach((line, i) => {
    if (fence) {
      states.push('code');
      const c = FENCE_CLOSE.exec(line);
      if (c && c[1][0] === fence[0] && c[1].length >= fence.length) fence = null;
      return;
    }
    if (!comment) {
      const f = FENCE.exec(line);
      if (f) { states.push('code'); fence = f[1]; openLine = i; return; }
    }
    states.push(comment ? 'comment' : 'text');
    for (let pos = 0; ;) {
      if (comment) {
        const end = line.indexOf('-->', pos);
        if (end < 0) break;
        comment = false;
        pos = end + 3;
      } else {
        const begin = line.indexOf('<!--', pos);
        if (begin < 0) break;
        comment = true;
        openLine = i;
        openCol = begin;
        pos = begin + 4;
      }
    }
  });
  return { states, open: fence ? 'code' : comment ? 'comment' : null, fence, openLine, openCol };
}

/**
 * Each line of `input` (text or lines) as 'text', 'code' (a fence line or inside a fence) or 'comment' (a line that
 * begins inside an HTML comment); `open` is the block still open at the end ('code', 'comment' or null), `fence` its
 * marker when it is a fence. The block that opened first wins: a fence marker inside a comment is comment, a `<!--`
 * inside a fence is code (pure).
 */
export function scanBlocks(input) {
  const { states, open, fence } = scan(Array.isArray(input) ? input : String(input ?? '').split('\n'));
  return { states, open, fence };
}

/** `text` with an HTML comment or code fence still open at its end closed, so what follows it shows (pure). */
export function closeOpenBlocks(text) {
  const { open, fence } = scanBlocks(text);
  if (open === 'comment') return `${text}\n-->`;
  if (open === 'code') return `${text}\n${fence}`;
  return text;
}

/** `line` without its comments: closed ones, and a `<!--` left open to the end of the line. */
const stripComments = (line) => line.replace(/<!--[\s\S]*?-->/g, '').replace(/<!--[\s\S]*$/, '');

/** A heading's key: without comments, lowercased, each run of characters that are not letters or digits (any
 *  script) one space; the trimmed lowercase text when that leaves nothing. */
function headingKey(text) {
  return stripComments(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() || text.trim().toLowerCase();
}

/** `text` as { pre: { lines, states } before the first heading, sections: [{ key, path, heading, lines, states }] }.
 *  Only a `text` line is a heading; `path` is the keys of the enclosing headings and its own. */
function splitSections(text) {
  const lines = String(text ?? '').split('\n');
  const { states } = scanBlocks(lines);
  const pre = { lines: [], states: [] };
  const sections = [];
  const stack = [];
  lines.forEach((line, i) => {
    const h = states[i] === 'text' ? HEADING.exec(line) : null;
    if (h) {
      const key = headingKey(h[2]);
      while (stack.length && stack[stack.length - 1].level >= h[1].length) stack.pop();
      stack.push({ level: h[1].length, key });
      sections.push({ key, path: stack.map((x) => x.key), heading: line, lines: [], states: [] });
      return;
    }
    const at = sections.length ? sections[sections.length - 1] : pre;
    at.lines.push(line);
    at.states.push(states[i]);
  });
  return { pre, sections };
}

const joinSections = ({ pre, sections }) => [...pre.lines, ...sections.flatMap((s) => [s.heading, ...s.lines])].join('\n');
const samePath = (a, b) => a.length === b.length && a.every((k, i) => k === b[i]);

/** The draft section each template section holds (or null), in three passes: a key the template has once takes the
 *  first unclaimed draft section with it; a key it repeats matches by path, then by order among the rest. */
function matchSections(tplSections, draftSections) {
  const count = new Map();
  for (const t of tplSections) count.set(t.key, (count.get(t.key) || 0) + 1);
  const claimed = new Set();
  const match = tplSections.map(() => null);
  const take = (k, ok) => {
    const d = draftSections.find((x) => !claimed.has(x) && x.key === tplSections[k].key && ok(x));
    if (d) { claimed.add(d); match[k] = d; }
  };
  tplSections.forEach((t, k) => { if (count.get(t.key) === 1) take(k, () => true); });
  tplSections.forEach((t, k) => { if (count.get(t.key) > 1) take(k, (d) => samePath(d.path, t.path)); });
  tplSections.forEach((t, k) => { if (!match[k]) take(k, () => true); });
  return match;
}

const normItem = (t) => t.toLowerCase().replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim();
const words = (t) => new Set(String(t).toLowerCase().match(/[a-z0-9]{4,}/g) || []);
/** The share of `tpl`'s words that `text` keeps (0 when `tpl` has none). */
function kept(tpl, text) {
  const want = words(tpl);
  if (!want.size) return 0;
  const have = words(text);
  let n = 0;
  for (const w of want) if (have.has(w)) n++;
  return n / want.size;
}

/** Fixed text: a section of FIXED_MIN_WORDS words or more, with no placeholder, guidance comment, empty issue
 *  reference or checklist. */
function isFixed(body) {
  const t = body.join('\n');
  return words(t).size >= FIXED_MIN_WORDS && !t.includes('<!--')
    && !body.some((l) => CHECK_ITEM.test(l) || EMPTY_ISSUE_LINE.test(l) || /^[ \t]*[-*][ \t]*$/.test(l));
}

/** A template section as inserted when the draft dropped it: no comments (a line that held only one goes), no empty
 *  references, code kept as it is. */
function insertedSection(t) {
  const body = [];
  t.lines.forEach((l, i) => {
    if (t.states[i] === 'comment') return;
    if (t.states[i] === 'code') { body.push(l); return; }
    const bare = stripComments(l);
    if (bare === l) body.push(l);
    else if (bare.trim()) body.push(bare.trimEnd());
  });
  return { key: t.key, path: t.path, heading: stripComments(t.heading).trimEnd(),
    lines: dropEmptyIssueRefs(body.join('\n')).replace(/\n{3,}/g, '\n\n').split('\n') };
}

const normTail = (t) => normItem(t).replace(/[\s.,;:!?]+$/, '');
const PLACEHOLDER_TAIL = /(:)[ \t]*(?:\.{3}|…)[ \t]*$/;
/** A template item's fixed text: without a `...` / `…` placeholder after a final colon. */
const fixedText = (t) => t.replace(PLACEHOLDER_TAIL, '$1').trim();
/** What `text` adds after the template item's `fixed` text: '' for nothing, null when `text` does not start with it. */
function noteAfter(fixed, text) {
  const nf = normTail(fixed);
  const nd = normTail(text);
  if (!nf || !nd.startsWith(nf) || /^[a-z0-9]/.test(nd.slice(nf.length)) && /[a-z0-9]$/.test(nf)) return null;
  const d = text.trim();
  const raw = d.startsWith(fixed) ? d.slice(fixed.length) : '';
  return /^[\s.,;:!?]*$/.test(raw) || /^[a-z0-9]/i.test(raw) && /[a-z0-9]$/i.test(fixed) ? '' : raw.trimEnd();
}

/** `body` with its checklist replaced by the template's items, in the template's order, each keeping the draft's
 *  tick (and the note the draft added after the item's text) when the draft has it. A draft item matches by text
 *  (ignoring case, spacing, trailing punctuation), then by starting with the item's text, then by most words kept
 *  when exactly one unmatched item has that best score; invented items are dropped. */
function enforceChecklist(body, states, items) {
  const drafted = body.map((l, i) => ({ i, m: states[i] === 'text' ? CHECK_ITEM.exec(l) : null })).filter((d) => d.m);
  const unused = new Set(drafted);
  const hits = items.map(() => null);
  const claim = (k, d, note = '') => { hits[k] = { d, note }; unused.delete(d); };
  items.forEach((it, k) => {
    const d = [...unused].find((x) => normTail(x.m[3]) === normTail(it.text));
    if (d) claim(k, d);
  });
  items.forEach((it, k) => {
    if (hits[k]) return;
    for (const d of unused) {
      const note = noteAfter(fixedText(it.text), d.m[3]);
      if (note != null) { claim(k, d, note); break; }
    }
  });
  for (const d of drafted) {
    if (!unused.has(d)) continue;
    const scores = items.map((it, k) => (hits[k] ? -1 : kept(it.text, d.m[3])));
    const best = Math.max(...scores);
    if (best >= WORD_MATCH && scores.filter((x) => x === best).length === 1) claim(scores.indexOf(best), d);
  }
  const ticked = items.map((it, k) => {
    const hit = hits[k];
    const text = hit && hit.note ? `${fixedText(it.text)}${hit.note}` : it.text;
    return `${it.lead}[${hit && hit.d.m[2] !== ' ' ? 'x' : ' '}] ${text}`;
  });
  if (!drafted.length) {
    let end = body.length;
    while (end > 0 && !body[end - 1].trim()) end--;
    return [...body.slice(0, end), ...ticked, ...body.slice(end)];
  }
  const out = body.filter((_, i) => !drafted.some((d) => d.i === i));
  out.splice(drafted[0].i, 0, ...ticked);
  return out;
}

/**
 * The model's `text` held to `template` (pure): every template section is present (a dropped one comes back where
 * the template has it, without its guidance comments), each template checklist is exactly the template's items with
 * the draft's ticks, and fixed text the draft kept (contributor terms, say) is restored verbatim. A section the
 * model filled in with its own words is left alone. No template: `text` unchanged.
 */
export function enforceTemplate(text, template) {
  if (!template) return text;
  const tpl = splitSections(template);
  const out = splitSections(text);
  const match = matchSections(tpl.sections, out.sections);
  let at = 0;   // where the next missing section goes: after the last template section found so far
  tpl.sections.forEach((t, k) => {
    const s = match[k];
    if (!s) {
      out.sections.splice(at, 0, insertedSection(t));
      at++;
      return;
    }
    at = out.sections.indexOf(s) + 1;
    const items = t.lines.filter((l, i) => t.states[i] === 'text').map((l) => CHECK_ITEM.exec(l)).filter(Boolean)
      .map((m) => ({ lead: m[1], text: m[3] }));
    if (items.length) s.lines = enforceChecklist(s.lines, s.states, items);
    else if (isFixed(t.lines) && kept(t.lines.join('\n'), s.lines.join('\n')) >= WORD_MATCH) s.lines = [...t.lines];
  });
  return joinSections(out);
}
