import { posix } from 'node:path';
import { Parser } from 'htmlparser2';

const ACTIVE = new Set(['script', 'iframe', 'object', 'embed']);
const ACTIVE_OPEN = /<(?=(?:script|iframe|object|embed)(?:[\s/>]|$))/gi;
const SLOT_ATTR = 'data-worca-slot';
const NOT_SPACE = /[^ \t\n\f\r]/;
const SKIP_SCHEME = /^(?:data|blob|about|mailto|tel):/i;
const REMOTE = /^(?:https?:|\/\/)/i;
const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const DRIVE = /^[a-z]:/i;
// Why: Browsers drop tabs and newlines in a URL, so a scheme with a tab in it still runs.
const URL_DROPPED = /[\t\n\r]/g;
const CSS_SPACE = /[ \t\n\r\f]/;
const HTML_SPACE = /[ \t\n\f\r]/;
const ESCAPED = Object.freeze({ type: 'escaped' });
export const RESOURCE_ATTRS = new Map([
  ['img', ['src', 'srcset']], ['source', ['src', 'srcset']], ['video', ['src', 'poster']], ['audio', ['src']],
  ['track', ['src']], ['script', ['src']], ['embed', ['src']], ['input', ['src']], ['object', ['data']],
  ['link', ['href']], ['image', ['href', 'xlink:href']], ['use', ['href', 'xlink:href']],
]);
const IMAGE_ATTRS = ['src', 'srcset', 'href', 'xlink:href'];
const LOADED_ATTRS = new Map([...RESOURCE_ATTRS, ['img', IMAGE_ATTRS], ['image', IMAGE_ATTRS], ['iframe', ['src']], ['base', ['href']], ['script', ['src', 'href', 'xlink:href']]]);
const NAV_ATTRS = new Map([['a', 'href'], ['area', 'href'], ['form', 'action']]);
const RESERVED_PREFIX = 'data-worca-';
const CSS_GROUP_RULES = new Set(['media', 'supports', 'container', 'layer']);
const CSS_KEYFRAMES = /^(?:-[a-z]+-)?keyframes$/;
// Why: A simpler number pattern backtracks: quadratic time on a long run of digits.
const CSS_VH = /(?<![\w#.])(?:\d+(?:\.\d*)?|\.\d+)[sld]?vh\b/i;
export const HTML_MAX_DEPTH = 512;
export const HTML_MAX_SCAN_LENGTH = 8 * 1024 * 1024;
const CDATA_OPEN = '<![CDATA[';
const RAW_TEXT = new Set(['script', 'style', 'title', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'plaintext']);
const DIVERGES = new Set(['svg', 'math', 'select', 'frameset', 'template']);
const SELF_ENDING = new Set(['option', 'optgroup']);
const RAW_END = /[\t\n\f\r />]/;
// Why: htmlparser2 takes two control characters for `<` and `/` in a raw-text end tag; a browser does not.
const CONTROL = /[\x0F\x1C]/;
const END_PROBE = '<!--worca-end-->';
const RESERVED_TEXT = /data-worca-/gi;

// Why: A regex rescans to the end from each end tag: quadratic time on a file of open end tags.
function quotedEndTag(text) {
  const tags = /<\/[A-Za-z]/g;
  let gt = -2;
  const next = { '"': -2, "'": -2 };
  const after = (ch, at) => { if (next[ch] !== -1 && next[ch] < at) next[ch] = text.indexOf(ch, at); return next[ch] === -1 ? Infinity : next[ch]; };
  for (let m = tags.exec(text); m; m = tags.exec(text)) {
    const at = m.index + 2;
    if (gt < at) gt = text.indexOf('>', at);
    if (gt === -1) return false;
    if (Math.min(after('"', at), after("'", at)) < gt) return true;
    tags.lastIndex = gt + 1;
  }
  return false;
}

export function divergenceWatch(text) {
  let found = null;
  if (text.includes(CDATA_OPEN)) found = 'cdata';
  else if (CONTROL.test(text)) found = 'control';
  else if (quotedEndTag(text)) found = 'endtag';
  let diverged = false;
  let regions = 0;
  let unsure = false;
  let probed = false;
  let reachedEnd = false;
  const open = [];
  const closesAt = (at, name) => name !== 'plaintext' && text.startsWith('</', at) && text.slice(at + 2, at + 2 + name.length).toLowerCase() === name && RAW_END.test(text[at + 2 + name.length] ?? '');
  const escapes = /<!--|<\/script[\t\n\f\r />]/gi;
  const nested = /<script[\t\n\f\r />]|<\/script[\t\n\f\r />]/gi;
  const first = (re, at) => { re.lastIndex = at; return re.exec(text); };
  const safe = (name, end) => {
    if (diverged || name === 'noscript') {
      const lt = text.indexOf('<', end);
      return lt !== -1 && closesAt(lt, name);
    }
    if (name !== 'script') return true;
    const comment = first(escapes, end);
    if (!comment || comment[0] !== '<!--') return true;
    const tag = first(nested, comment.index + 4);
    return !tag || tag[0][1] === '/';
  };
  return {
    open(name, end) {
      if (probed) return;
      if (found === null && RAW_TEXT.has(name) && !safe(name, end)) found = 'rawtext';
      if (DIVERGES.has(name)) { diverged = true; regions += 1; }
      open.push(end);
    },
    close(name, isImplied, end) {
      if (probed) return;
      const own = open.pop() === end;
      if (isImplied && !own && regions > 0 && !SELF_ENDING.has(name)) unsure = true;
      if (DIVERGES.has(name)) regions -= 1;
    },
    inRegion: () => regions > 0 || unsure,
    endProbe() {
      if (regions > 0) unsure = true;
      probed = true;
      return END_PROBE;
    },
    comment(data, end) {
      if (probed && data === END_PROBE.slice(4, -3) && end === text.length + END_PROBE.length) reachedEnd = true;
    },
    ended: () => reachedEnd && !unsure && !text.endsWith('<'),
    unread: () => found,
  };
}

export function reservedTextCount(html) {
  const text = String(html ?? '');
  RESERVED_TEXT.lastIndex = 0;
  let n = 0;
  while (RESERVED_TEXT.exec(text)) n += 1;
  return n;
}

export function boundedParser(text, handlers) {
  let depth = 0;
  let cut = -1;
  const live = {};
  for (const [name, fn] of Object.entries(handlers)) live[name] = (...args) => (cut < 0 ? fn(...args) : undefined);
  const parser = new Parser({
    ...live,
    onopentagname(name) {
      if (cut >= 0) return;
      if (depth >= HTML_MAX_DEPTH) {
        cut = text.lastIndexOf('<', parser.endIndex - 1);
        parser.pause();
        return;
      }
      depth += 1;
      handlers.onopentagname?.(name);
    },
    onclosetag(name, isImplied) {
      if (cut >= 0) return;
      depth -= 1;
      handlers.onclosetag?.(name, isImplied);
    },
  });
  const read = (beforeEnd) => {
    const long = text.length > HTML_MAX_SCAN_LENGTH;
    parser.write(long ? text.slice(0, HTML_MAX_SCAN_LENGTH) : text);
    if (cut >= 0) return { stop: cut, unread: 'depth' };
    if (long) {
      cut = HTML_MAX_SCAN_LENGTH;
      return { stop: cut, unread: 'size' };
    }
    beforeEnd?.();
    parser.end();
    return { stop: text.length, unread: null };
  };
  return { parser, read };
}

function urlEdgesStripped(value) {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) <= 0x20) start += 1;
  while (end > start && value.charCodeAt(end - 1) <= 0x20) end -= 1;
  return value.slice(start, end);
}

export function classifyRef(ref) {
  const value = urlEdgesStripped(String(ref ?? '')).replace(URL_DROPPED, '').trim();
  if (value === '' || value.startsWith('#') || SKIP_SCHEME.test(value)) return { type: 'skip' };
  if (REMOTE.test(value)) return { type: 'remote' };
  if (ANY_SCHEME.test(value) || value.startsWith('/') || value.startsWith('\\') || value.includes('\0')) return ESCAPED;
  let rel;
  try {
    rel = decodeURIComponent(value.split(/[?#]/, 1)[0]);
  } catch {
    return ESCAPED;
  }
  rel = posix.normalize(rel.replace(/\\/g, '/'));
  if (rel.includes('\0') || rel.startsWith('/') || DRIVE.test(rel) || rel.startsWith('..')) return ESCAPED;
  if (rel.split('/').some((segment) => segment.startsWith('.'))) return ESCAPED;
  return { type: 'local', rel };
}

function cssString(text, at) {
  const quote = text[at];
  for (let i = at + 1; i < text.length; i += 1) {
    if (text[i] === '\\') i += 1;
    else if (text[i] === quote) return { start: at + 1, end: i, next: i + 1 };
    else if (text[i] === '\n') return { start: at + 1, end: -1, next: i };
  }
  return { start: at + 1, end: -1, next: text.length };
}

const cssIdentChar = (ch) => ch !== undefined && (/[A-Za-z0-9_-]/.test(ch) || ch.charCodeAt(0) >= 0x80);
const skipCssSpace = (text, at) => { let i = at; while (i < text.length && CSS_SPACE.test(text[i])) i += 1; return i; };

export function scanCssUrls(css) {
  const text = String(css ?? '');
  const out = [];
  const push = (start, end) => out.push({ value: text.slice(start, end), start, end });
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      i = close === -1 ? text.length : close + 2;
    } else if (ch === '"' || ch === "'") {
      i = cssString(text, i).next;
    } else if (ch === '\\') {
      i += 2;
    } else if (/^url\(/i.test(text.slice(i, i + 4)) && !cssIdentChar(text[i - 1])) {
      const at = skipCssSpace(text, i + 4);
      if (text[at] === '"' || text[at] === "'") {
        const str = cssString(text, at);
        if (str.end >= 0) push(str.start, str.end);
        i = str.next;
        continue;
      }
      let end = at;
      while (end < text.length && !CSS_SPACE.test(text[end]) && !'()"\''.includes(text[end])) end += text[end] === '\\' ? 2 : 1;
      end = Math.min(end, text.length);
      const after = skipCssSpace(text, end);
      if (after >= text.length || text[after] === ')') push(at, end);
      i = after;
    } else if (/^@import/i.test(text.slice(i, i + 7)) && !cssIdentChar(text[i + 7])) {
      const at = skipCssSpace(text, i + 7);
      if (text[at] === '"' || text[at] === "'") {
        const str = cssString(text, at);
        if (str.end >= 0) push(str.start, str.end);
        i = str.next;
      } else {
        i = at;
      }
    } else {
      i += 1;
    }
  }
  return out;
}

export function srcsetUrls(raw) {
  const out = [];
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && (HTML_SPACE.test(raw[i]) || raw[i] === ',')) i += 1;
    const start = i;
    while (i < raw.length && !HTML_SPACE.test(raw[i])) i += 1;
    let end = i;
    if (raw[end - 1] === ',') {
      while (end > start && raw[end - 1] === ',') end -= 1;
    } else {
      while (i < raw.length && raw[i] !== ',') i += 1;
    }
    if (end > start) out.push({ value: raw.slice(start, end), start, end });
  }
  return out;
}

function cssStep(text, at) {
  const ch = text[at];
  if (ch === '/' && text[at + 1] === '*') {
    const close = text.indexOf('*/', at + 2);
    return close === -1 ? -1 : close + 2;
  }
  if (ch === '"' || ch === "'") return cssString(text, at).next;
  if (ch === '\\') return Math.min(at + 2, text.length);
  if ((ch === 'u' || ch === 'U') && /^url\(/i.test(text.slice(at, at + 4)) && !cssIdentChar(text[at - 1])) {
    const open = skipCssSpace(text, at + 4);
    if (text[open] !== '"' && text[open] !== "'") {
      for (let i = open; i < text.length; i += 1) {
        if (text[i] === '\\') i += 1;
        else if (text[i] === ')') return i + 1;
      }
      return -1;
    }
  }
  return at + 1;
}

function cssPrelude(css, at, atRule, nested) {
  let out = '';
  let depth = 0;
  let i = at;
  while (i < css.length) {
    const ch = css[i];
    if (depth === 0 && (ch === '{' || (atRule && ch === ';') || (nested && ch === '}'))) return { text: out, stop: ch, next: i };
    if (ch === '(' || ch === '[') depth += 1;
    else if ((ch === ')' || ch === ']') && depth > 0) depth -= 1;
    const next = cssStep(css, i);
    if (next === -1) return { text: out, stop: '', next: css.length };
    if (!(ch === '/' && css[i + 1] === '*')) out += css.slice(i, next);
    i = next;
  }
  return { text: out, stop: '', next: css.length };
}

function cssBlockEnd(css, at) {
  let depth = 1;
  let i = at;
  while (i < css.length) {
    const ch = css[i];
    if (ch === '{') depth += 1;
    else if (ch === '}' && (depth -= 1) === 0) return i + 1;
    i = cssStep(css, i);
    if (i === -1) return -1;
  }
  return -1;
}

function splitSelectors(prelude) {
  const out = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  while (i < prelude.length) {
    const ch = prelude[i];
    if (ch === '(' || ch === '[') depth += 1;
    else if ((ch === ')' || ch === ']') && depth > 0) depth -= 1;
    else if (ch === ',' && depth === 0) {
      out.push(prelude.slice(start, i));
      start = i + 1;
    }
    i = ch === '"' || ch === "'" ? cssString(prelude, i).next : ch === '\\' ? i + 2 : i + 1;
  }
  out.push(prelude.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

function blankCss(css) {
  const chars = css.split('');
  const wipe = (from, to) => { for (let k = from; k < to; k += 1) if (chars[k] !== '\n') chars[k] = ' '; };
  let i = 0;
  while (i < css.length) {
    const next = cssStep(css, i);
    if (next === -1) { wipe(i, css.length); break; }
    if (next > i + 1) wipe(i, next);
    i = next;
  }
  return chars.join('');
}

export function scanCss(css) {
  const text = String(css ?? '');
  const selectors = [];
  const keyframes = [];
  let nested = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (CSS_SPACE.test(ch)) { i += 1; continue; }
    if (ch === '}') { if (nested > 0) nested -= 1; i += 1; continue; }
    if (ch === '/' && text[i + 1] === '*') { i = cssStep(text, i); if (i === -1) break; continue; }
    if (ch === '@') {
      let n = i + 1;
      while (cssIdentChar(text[n])) n += 1;
      const name = text.slice(i + 1, n).toLowerCase();
      const pre = cssPrelude(text, n, true, nested > 0);
      if (pre.stop === '') break;
      if (pre.stop !== '{') { i = pre.next + (pre.stop === ';' ? 1 : 0); continue; }
      if (CSS_GROUP_RULES.has(name)) { nested += 1; i = pre.next + 1; continue; }
      if (CSS_KEYFRAMES.test(name)) {
        const label = pre.text.trim();
        keyframes.push(/^(["']).*\1$/s.test(label) ? label.slice(1, -1) : label);
      }
      i = cssBlockEnd(text, pre.next + 1);
      if (i === -1) break;
      continue;
    }
    const pre = cssPrelude(text, i, false, nested > 0);
    if (pre.stop === '}') { i = pre.next; continue; }
    if (pre.stop === '') break;
    for (const selector of splitSelectors(pre.text)) selectors.push(selector);
    i = cssBlockEnd(text, pre.next + 1);
    if (i === -1) break;
  }
  return { selectors, keyframes, urls: scanCssUrls(text).map((u) => u.value), vh: CSS_VH.test(blankCss(text)) };
}

function walkElements(text, { onopen, onclose }, extra = {}) {
  const stack = [];
  let atEof = false;
  const { parser, read } = boundedParser(text, {
    ...extra,
    onopentagname(name) {
      extra.onopentagname?.(name);
      const start = text.lastIndexOf('<', parser.endIndex - 1);
      stack.push({ name, parserStart: parser.startIndex, frame: onopen(name, start) });
    },
    onclosetag(name, isImplied) {
      let i = stack.length - 1;
      while (i >= 0 && stack[i].name !== name) i -= 1;
      if (i < 0) return;
      const [el, ...unfinished] = stack.splice(i);
      for (const u of unfinished) if (u.frame) onclose(u.frame, text.length, true);
      if (!el.frame) return;
      let end;
      if (atEof) end = text.length;
      else if (isImplied && parser.startIndex !== el.parserStart) end = text.lastIndexOf('<', parser.endIndex - 1);
      else { const gt = text.indexOf('>', parser.endIndex); end = gt === -1 ? text.length : gt + 1; }
      onclose(el.frame, end, isImplied);
    },
  });
  const { stop } = read(() => { atEof = true; });
  for (const el of stack) if (el.frame) onclose(el.frame, stop, true);
  return stop;
}

export function stripActive(html) {
  const text = String(html ?? '');
  const spans = [];
  const stop = walkElements(text, {
    onopen: (name, start) => (ACTIVE.has(name) ? { start } : null),
    onclose: (frame, end) => { spans.push([frame.start, end]); },
  });
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let out = '';
  let at = 0;
  for (const [start, end] of spans) {
    if (end <= at) continue;
    out += text.slice(at, Math.max(at, start));
    at = end;
  }
  return escapeActive(out + text.slice(at, Math.max(at, stop)));
}

export function escapeActive(html) {
  return String(html ?? '').replace(ACTIVE_OPEN, () => '&lt;');
}

export function scanShellSlots(html) {
  const text = String(html ?? '');
  const entries = [];
  let pending = null;
  let events = 0;
  const dirty = () => { events += 1; };
  walkElements(text, {
    onopen: (name, start) => {
      pending = { name, start, slot: null };
      return pending;
    },
    onclose: (frame, end, isImplied) => {
      const { slot } = frame;
      if (!slot) return;
      slot.entry.end = end;
      slot.entry.ok = frame.name === 'div' && slot.entry.id !== '' && !isImplied && events === slot.events;
    },
  }, {
    onopentagname: () => dirty(),
    onopentag(name, attribs) {
      if (!pending || !Object.hasOwn(attribs, SLOT_ATTR)) return;
      const entry = { id: attribs[SLOT_ATTR], start: pending.start, end: text.length, ok: false,
        extraAttrs: Object.keys(attribs).some((key) => key !== SLOT_ATTR) };
      entries.push(entry);
      pending.slot = { entry, events };
    },
    ontext(data) { if (NOT_SPACE.test(data)) dirty(); },
    oncomment: () => dirty(),
    onprocessinginstruction: () => dirty(),
  });
  return entries;
}

export function scanTags(html) {
  const tags = [];
  const { read } = boundedParser(String(html ?? ''), {
    onopentag(name, attribs) {
      tags.push({ name, attrs: { ...attribs } });
    },
  });
  read();
  return tags;
}

export function scanHtml(html) {
  const text = String(html ?? '');
  const roots = [];
  const stray = [];
  const ids = [];
  const refs = [];
  const reserved = [];
  const loaded = (value) => refs.push({ value, nav: false });
  let depth = 0;
  let openedAt = -1;
  let style = null;
  let probing = false;
  const watch = divergenceWatch(text);
  const { parser, read } = boundedParser(text, {
    oncomment(data) {
      watch.comment(data, parser.endIndex + 1);
    },
    onopentagname() {
      openedAt = depth;
      depth += 1;
    },
    onopentag(name, attribs) {
      if (probing) return;
      watch.open(name, parser.endIndex + 1);
      if (openedAt === 0) roots.push({ name, attrs: { ...attribs } });
      openedAt = -1;
      for (const [attr, value] of Object.entries(attribs)) {
        if (attr === 'id') ids.push(value);
        if (attr.startsWith(RESERVED_PREFIX)) reserved.push({ tag: name, name: attr, value });
        if (attr === 'style') for (const u of scanCssUrls(value)) loaded(u.value);
        else if (NAV_ATTRS.get(name) === attr) refs.push({ value, nav: true });
        else if (attr === 'srcset' && LOADED_ATTRS.get(name)?.includes(attr)) for (const u of srcsetUrls(value)) loaded(u.value);
        else if (LOADED_ATTRS.get(name)?.includes(attr)) loaded(value);
      }
      if (name === 'style') style = [];
    },
    ontext(data) {
      if (probing && parser.endIndex >= text.length) return;
      if (style) style.push(data);
      else if (depth === 0) stray.push(data);
    },
    onclosetag(name, isImplied) {
      watch.close(name, isImplied, parser.endIndex + 1);
      depth = Math.max(0, depth - 1);
      if (probing || name !== 'style' || !style) return;
      for (const u of scanCssUrls(style.join(''))) loaded(u.value);
      style = null;
    },
  });
  const stopped = read(() => { probing = true; parser.write(watch.endProbe()); }).unread;
  const strayText = stray.join('');
  const unread = watch.unread() ?? stopped ?? (watch.ended() ? null : 'unclosed');
  return { roots, strayText: NOT_SPACE.test(strayText) ? strayText : '', ids, refs, reserved, unread };
}
