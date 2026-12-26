import { BEARER_RE, MESSENGER_PASSES, QUERY_TOKEN_RE, TELEGRAM_BOT_RE } from '../chat/redact.mjs';
import { CREDENTIAL_PASSES, MARK_TAG } from '../../shared/secret-redact.mjs';

// Why: Without the second branch many BEGIN lines and no END are rescanned from each one, and the server hangs.
export const PEM_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----)|[\s\S]*)/g;

export const ASK_EXTRA_PATTERNS = Object.freeze([
  [/\bsk-ant-[A-Za-z0-9_-]{16,}/g, 'sk-ant-<redacted>'],
  [/\b(gh[opsur])_[A-Za-z0-9]{20,}\b/g, '$1_<redacted>'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, 'github_pat_<redacted>'],
  [/\bAKIA[0-9A-Z]{16}\b/g, 'AKIA<redacted>'],
  [PEM_KEY_RE, (all, end) => (end ? '-----BEGIN PRIVATE KEY-----\n<redacted>\n-----END PRIVATE KEY-----' : all)],
]);

const PASSES = [...MESSENGER_PASSES, ...ASK_EXTRA_PATTERNS, ...CREDENTIAL_PASSES];

const WORD = '(?:[A-Z]{1,5}[a-z]{0,16}|[a-z]{1,16})';
const PLAIN_RE = new RegExp(`^[^A-Za-z0-9]*(?:${WORD}(?:[-/]${WORD}){0,2})?[^A-Za-z0-9]*$`);
const isPlain = (value) => value.length <= 64 && PLAIN_RE.test(value);
const NAMED = new Map([[TELEGRAM_BOT_RE, /^bot\d+:/], [BEARER_RE, /^bearer\s+/i], [QUERY_TOKEN_RE, /^token=/i]]);
const PROSE_PASSES = PASSES.map(([re, rep]) => {
  const name = NAMED.get(re);
  if (!name) return [re, rep];
  const once = new RegExp(re.source, re.flags.replace('g', ''));
  return [re, (all) => (name.test(all) && isPlain(all.replace(name, '')) ? all : all.replace(once, rep))];
});

export const TAGGED_MARK_RE = new RegExp(`(<redacted(?:-jwt)?)${MARK_TAG}(>)|(\\*{3})${MARK_TAG}`, 'g');
const HAS_TAG = new RegExp(TAGGED_MARK_RE.source);
const MARK = /<redacted(?:-jwt)?>|\*{3}/g;

const writtenFor = (rep, args) => (typeof rep === 'function' ? rep(...args) : rep.replace(/\$(\d)/g, (_, n) => args[n] ?? ''));

function afterPass(spans, hits) {
  const out = [];
  let i = 0;
  let shift = 0;
  let drift = 0;
  const skipTo = (pos) => {
    for (; i < spans.length && spans[i].end <= pos; i++) { out.push({ ...spans[i], at: spans[i].at + shift, end: spans[i].end + shift }); drift = spans[i].to - spans[i].end; }
  };
  for (const { off, all, text } of hits) {
    const mark = [...text.matchAll(MARK)].at(-1);
    const [pre, post] = [text.slice(0, mark.index), text.slice(mark.index + mark[0].length)];
    const fits = all.length >= pre.length + post.length && all.startsWith(pre) && all.endsWith(post);
    const glue = fits ? /[\w.-]*$/.exec(pre)[0].length : pre.length;
    let at = off + pre.length - glue;
    let end = off + all.length - (fits ? post.length : 0);
    skipTo(at);
    let from = at + drift;
    let to = null;
    for (; i < spans.length && spans[i].at < end; i++) {
      if (spans[i].at < at) { at = spans[i].at; from = spans[i].from; }
      drift = spans[i].to - spans[i].end;
      if (spans[i].end >= end) { end = spans[i].end; to = spans[i].to; }
    }
    const start = at + shift;
    const m0 = off + shift + pre.length - start;
    shift += text.length - all.length;
    out.push({ at: start, end: end + shift, from, to: to ?? end + drift, m0, m1: m0 + mark[0].length });
  }
  skipTo(Infinity);
  return out;
}

function trace(raw, passes) {
  let text = '';
  let spans = [];
  let done = 0;
  for (const m of raw.matchAll(TAGGED_MARK_RE)) {
    text += raw.slice(done, m.index);
    const bare = m[3] ?? m[1] + m[2];
    spans.push({ at: text.length, end: text.length + bare.length, from: m.index, to: m.index + m[0].length, m0: 0, m1: bare.length, kept: true });
    text += bare;
    done = m.index + m[0].length;
  }
  text += raw.slice(done);
  for (const [re, rep] of passes) {
    const hits = [];
    const next = text.replace(re, (...args) => {
      const out = writtenFor(rep, args);
      if (out !== args[0]) hits.push({ off: args.at(-2), all: args[0], text: out });
      return out;
    });
    if (!hits.length) continue;
    spans = afterPass(spans, hits);
    text = next;
  }
  return { text, spans };
}

export function maskTagged(s, tagOf = null, passes = PASSES) {
  const raw = s == null ? '' : String(s);
  const { text, spans } = trace(raw, passes);
  const hidden = [];
  let out = '';
  let done = 0;
  for (const p of spans) {
    out += text.slice(done, p.at);
    done = p.end;
    if (p.kept) { out += raw.slice(p.from, p.to); continue; }
    const value = raw.slice(p.from, p.to);
    const tag = tagOf ? tagOf(value) : null;
    const bare = text.slice(p.at, p.end);
    const mark = bare.slice(p.m0, p.m1);
    const shown = tag ? bare.slice(0, p.m0) + (mark.endsWith('>') ? `${mark.slice(0, -1)}#${tag}>` : `${mark}#${tag}`) + bare.slice(p.m1) : bare;
    hidden.push({ tag, shown, raw: value, at: p.from });
    out += shown;
  }
  return { text: out + text.slice(done), hidden };
}

export function redactAskText(s) {
  return masked(s, PASSES);
}

const masked = (s, passes) => {
  if (s == null) return '';
  const raw = String(s);
  return HAS_TAG.test(raw) ? maskTagged(raw, null, passes).text : passes.reduce((t, [re, rep]) => t.replace(re, rep), raw);
};

export function redactProse(s) {
  return masked(s, PROSE_PASSES);
}

export const CUT_AHEAD = 16_384;

export function redactHead(s, max) {
  return head(s, max, redactAskText);
}

export function proseHead(s, max) {
  return head(s, max, redactProse);
}

const head = (s, max, mask) => {
  const raw = s == null ? '' : String(s);
  const near = raw.slice(0, max + CUT_AHEAD);
  return cutOut(mask(near), { tail: near.length < raw.length }).slice(0, max);
};

export function redactTail(s, max) {
  const raw = s == null ? '' : String(s);
  const near = raw.slice(-(max + CUT_AHEAD));
  // Why: Marks are shorter than what they hide, so the raw cut can end up in
  // what is shown: half a login would stand there.
  return redactCutText(near, { head: near.length < raw.length }).slice(-max);
}

export function redactLastLines(text, n) {
  const lines = Array.isArray(text) ? text : String(text ?? '').split('\n');
  return redactAskLines(lines.slice(-(n + KEY_LINES))).slice(-n);
}

export function streamTail(max, mask) {
  let raw = '';
  let cut = false;
  return {
    add(chunk) {
      raw += chunk;
      if (raw.length > max + CUT_AHEAD) { raw = raw.slice(-(max + CUT_AHEAD)); cut = true; }
    },
    text: () => (cut ? redactCutText(mask(raw), { head: true }) : mask(raw)).slice(-max),
  };
}

const KEY_LINE_RE = /-----(BEGIN|END) [A-Z ]*PRIVATE KEY-----/g;
const KEY_LINES = 200;
const afterKey = (s, from) => { let at = from; for (let n = 0; n <= KEY_LINES; n++) { const nl = s.indexOf('\n', at); if (nl < 0) return s.length; at = nl + 1; } return at - 1; };
const beforeKey = (s, to) => { let at = to; for (let n = 0; n <= KEY_LINES; n++) { const nl = at > 0 ? s.lastIndexOf('\n', at - 1) : -1; if (nl < 0) return 0; at = nl; } return at + 1; };

function keyLinesOut(s) {
  let out = '';
  let done = 0;
  const mark = (from, to) => { if (to > done) { out += s.slice(done, Math.max(done, from)) + s.slice(Math.max(done, from), to).replace(/[^\n]+/g, '<redacted>'); done = to; } };
  // Why: Searching the line end again for each mark takes seconds on one long line with many of them.
  let eol = -1;
  const lineEnd = (at) => { if (eol < at) { eol = s.indexOf('\n', at); if (eol < 0) eol = s.length; } return eol; };
  const edges = [...s.matchAll(KEY_LINE_RE)];
  for (const [i, m] of edges.entries()) {
    const end = m.index + m[0].length;
    const next = edges[i + 1];
    if (m[1] === 'BEGIN') mark(m.index, next?.[1] === 'END' ? next.index + next[0].length : afterKey(s, lineEnd(end)));
    else if (end > done) { const open = s.slice(done, m.index); mark(done + beforeKey(open, open.length), end); }
  }
  return out + s.slice(done);
}

export function redactAskLines(lines) {
  const src = (Array.isArray(lines) ? lines : []).map((l) => String(l ?? '').replace(/\r?\n/g, ' '));
  if (!src.length) return [];
  const keyless = keyLinesOut(src.join('\n'));
  const shown = redactAskText(keyless).split('\n');
  return shown.length === src.length ? shown : keyless.split('\n').map((l) => redactAskText(l));
}

// Why: A token can be this long: with a smaller limit the rest of a cut one is shown.
const CUT_WORD = 8192;
const CUT_LINE = 1024;
const ENDS_WORD = /[\s"'`]/;

export function redactCutText(s, { head = false, tail = false } = {}) {
  return cutOut(redactAskText(s), { head, tail });
}

function cutOut(masked, { head = false, tail = false }) {
  let t = masked;
  const keys = [...t.matchAll(KEY_LINE_RE)];
  const [first, last] = [keys[0], keys.at(-1)];
  const noTail = (s) => {
    let i = s.length;
    for (const least = i - CUT_WORD; i > 0 && i > least && !ENDS_WORD.test(s[i - 1]); i--);
    return s.slice(0, i);
  };
  const noHead = (s) => {
    let i = s.indexOf('\n') + 1;
    if (!i || i > CUT_LINE) for (i = 0; i < s.length && i < CUT_WORD && !ENDS_WORD.test(s[i]); i++);
    return s.slice(i);
  };
  if (tail && last?.[1] === 'BEGIN') t = `${t.slice(0, last.index)}<redacted>${noTail(t.slice(afterKey(t, last.index)))}`;
  else if (tail) t = noTail(t);
  if (head && first?.[1] === 'END') t = `${noHead(t.slice(0, beforeKey(t, first.index)))}<redacted>${t.slice(first.index + first[0].length)}`;
  else if (head) t = noHead(t);
  return t;
}
