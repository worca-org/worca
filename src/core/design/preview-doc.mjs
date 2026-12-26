import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Parser } from 'htmlparser2';
import { assembleDesign, BRIDGE_MARKER, readConfined } from './assemble.mjs';
import { HTML_MAX_DEPTH } from './html-scan.mjs';
import { validatePlan } from './plan.mjs';

const NAMED_HOST_RE = /^[A-Za-z0-9.-]+(:\d{1,5})?$/;
const IPV6_HOST_RE = /^\[[0-9A-Fa-f:.]+\](:\d{1,5})?$/;
const PROTOS = new Set(['http', 'https']);

export function previewBase({ host, forwardedProto, protocol, token }) {
  if (typeof host !== 'string') return { ok: false };
  if (IPV6_HOST_RE.test(host)) return { ok: true, base: null };
  if (!NAMED_HOST_RE.test(host)) return { ok: false };
  const forwarded = typeof forwardedProto === 'string' ? forwardedProto.split(',')[0].trim().toLowerCase() : '';
  const proto = PROTOS.has(forwarded) ? forwarded : PROTOS.has(protocol) ? protocol : 'http';
  return { ok: true, base: `${proto}://${host}/design-preview/${token}/` };
}

const directive = (name, ...sources) => [name, ...sources.filter(Boolean)].join(' ');

// Why: A nonce in the run policy would switch 'unsafe-inline' off.
export function previewCsp({ mode, base, nonce }) {
  const run = mode === 'run';
  const b = base || '';
  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    run ? directive('script-src', "'unsafe-inline'", b) : `script-src 'nonce-${nonce}'`,
    directive('style-src', "'unsafe-inline'", b),
    directive('img-src', b, 'data:', 'blob:'),
    directive('font-src', b, 'data:'),
    directive('media-src', b, 'data:', 'blob:'),
    `connect-src ${run && b ? b : "'none'"}`,
    "frame-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
}

export function previewHeaders({ csp }) {
  return {
    'Content-Security-Policy': csp,
    'Access-Control-Allow-Origin': '*',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  };
}

const BRIDGE_URL = new URL('./preview/bridge.js', import.meta.url);
const MORPHDOM_ID = 'morphdom/dist/morphdom-umd.min.js';
const NONCE_RE = /^[A-Za-z0-9+/_-]+={0,2}$/;

let bridgeText = null;
let morphdomText = null;
const bridgeScript = () => (bridgeText ??= safeInlineScript(readFileSync(BRIDGE_URL, 'utf8')));
// Why: A named element in the shell overrides document's own members: morphdom would throw at load.
const MORPHDOM_DOCUMENT = `(function (doc) {
  function real(name) {
    for (var p = Object.getPrototypeOf(doc); p; p = Object.getPrototypeOf(p)) {
      var desc = Object.getOwnPropertyDescriptor(p, name);
      if (desc) return desc.get || desc.value;
    }
  }
  var createElement = real('createElement');
  var createElementNS = real('createElementNS');
  var createRange = real('createRange');
  var body = real('body');
  return {
    createElement: function (name) { return createElement.call(doc, name); },
    createElementNS: function (ns, name) { return createElementNS.call(doc, ns, name); },
    createRange: function () { return createRange.call(doc); },
    get body() { return body.call(doc); },
  };
})(document)`;
// Why: A named element in the shell becomes a window global and would steer this UMD wrapper.
const morphdomScript = () => (morphdomText ??= safeInlineScript(
  `(function (module, exports, define, document) {\n${readFileSync(createRequire(import.meta.url).resolve(MORPHDOM_ID), 'utf8')}\n}).call(window, undefined, undefined, undefined, ${MORPHDOM_DOCUMENT});`));

// Why: A comment opener in a script starts an escaped state that can swallow its end tag.
export function safeInlineScript(js) {
  return String(js ?? '').replace(/<\/(script)/gi, (_, name) => `<\\/${name}`).replace(/<!--/g, () => '<\\!--');
}

export function bridgeScriptTag({ mode, nonce } = {}) {
  if (mode === 'run') return `<script ${BRIDGE_MARKER}>${bridgeScript()}</script>`;
  if (mode !== 'build') throw new TypeError(`bridgeScriptTag: mode must be "build" or "run", not ${String(mode)}`);
  if (typeof nonce !== 'string' || !NONCE_RE.test(nonce)) throw new TypeError('bridgeScriptTag: the build doc needs a base64 nonce');
  return `<script ${BRIDGE_MARKER} nonce="${nonce}">${morphdomScript()}\n${bridgeScript()}</script>`;
}

// Why: A browser with scripting on reads noscript as raw text where htmlparser2 reads markup.
const DROP_WHOLE = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'noscript']);
// Why: A browser follows the animated href of an SVG link, and no CSP directive stops it.
const ANIMATIONS = new Set(['set', 'animate']);
// Why: htmlparser2 walks its whole stack for each tag: unbounded nesting costs quadratic time.
const BUILD_MAX_DEPTH = 2 * HTML_MAX_DEPTH;
const URL_ATTRS = new Set(['href', 'xlink:href', 'src', 'action', 'formaction', 'data']);
// Why: The URL parser drops tabs and newlines inside a scheme, so they go before the test.
const URL_JUNK_RE = /[\x00-\x20]/g;
const SCRIPT_URL_RE = /^(?:javascript|vbscript):/i;
const JS_SPACE_RE = /\s/;

const asciiLower = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
const escapeAttr = (v) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

function spaceBefore(s, to) {
  let i = to;
  while (i > 0 && JS_SPACE_RE.test(s[i - 1])) i -= 1;
  return i;
}

function namesHref(s, from, to, end = (at) => spaceBefore(s, at)) {
  if (to - from < 4) return false;
  const last = end(to);
  if (last - from < 4 || asciiLower(s.slice(last - 4, last)) !== 'href') return false;
  if (last - 4 === from || s[last - 5] === ':') return true;
  let i = from;
  while (i < last - 4 && JS_SPACE_RE.test(s[i])) i += 1;
  return i === last - 4;
}

const animatesHref = (key, value) => key === 'attributename' && (value.includes('&') || namesHref(value, 0, value.length));
// Why: The bridge's click guard cannot see into a closed shadow root.
const closedShadow = (key, value) => key === 'shadowroot' || (key === 'shadowrootmode' && (value.length !== 4 || asciiLower(value) !== 'open'));

// Why: A `form` attribute joins a control to any form, whose named controls then break the merge.
function hostileAttr([name, value], tagName) {
  const key = asciiLower(name);
  return key.startsWith('on') || key === 'form' || (URL_ATTRS.has(key) && SCRIPT_URL_RE.test(value.replace(URL_JUNK_RE, '')))
    || (tagName === 'template' && closedShadow(key, value));
}

function firstAttr(attrs, key) {
  return attrs.find(([name]) => asciiLower(name) === key)?.[1];
}

function rebuildTag(text, tag, end, tagName) {
  const seen = new Set();
  let out = text.slice(tag.start, tag.nameEnd);
  for (const [name, value, quote] of tag.attrs) {
    const key = asciiLower(name);
    if (seen.has(key)) continue;
    seen.add(key);
    if (hostileAttr([name, value], tagName)) continue;
    out += quote === undefined ? ` ${name}` : ` ${name}="${escapeAttr(value)}"`;
  }
  const selfClosing = end - 2 >= tag.attrsEnd && text[end - 2] === '/';
  return out + (selfClosing ? '/>' : '>');
}

const HIDDEN_OPEN_RE = /<(noscript|base|meta|set|animate|template|button|fieldset|input|object|output|select|textarea)(?=[\t\n\f\r />]|$)/gi;
const HTTP_EQUIV = 1;
const CLOSED_SHADOW = 2;
const HREF_ANIMATION = 4;
const FORM_OWNER = 8;
const HIDDEN_NEEDS = { meta: HTTP_EQUIV, template: CLOSED_SHADOW, set: HREF_ANIMATION, animate: HREF_ANIMATION, button: FORM_OWNER,
  fieldset: FORM_OWNER, input: FORM_OWNER, object: FORM_OWNER, output: FORM_OWNER, select: FORM_OWNER, textarea: FORM_OWNER };
const isTagSpace = (c) => c === 9 || c === 10 || c === 12 || c === 13 || c === 32;

function valueReads(s) {
  let amps = null;
  const ends = new Map();
  return {
    amp(from, to) {
      if (amps === null) {
        amps = [];
        for (let i = s.indexOf('&'); i !== -1; i = s.indexOf('&', i + 1)) amps.push(i);
      }
      let lo = 0;
      let hi = amps.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (amps[mid] < from) lo = mid + 1;
        else hi = mid;
      }
      return lo < amps.length && amps[lo] < to;
    },
    end(to) {
      let at = ends.get(to);
      if (at === undefined) {
        at = spaceBefore(s, to);
        ends.set(to, at);
      }
      return at;
    },
  };
}

function attrFlags(name, s, from, to, reads) {
  const key = asciiLower(name);
  if (key === 'http-equiv') return HTTP_EQUIV;
  if (key === 'form') return FORM_OWNER;
  if (closedShadow(key, s.slice(from, Math.min(to, from + 5)))) return CLOSED_SHADOW;
  return key === 'attributename' && (reads.amp(from, to) || namesHref(s, from, to, reads.end)) ? HREF_ANIMATION : 0;
}

function valueEnds(s) {
  const STOP_RE = /[\t\n\f\r >]/g;
  let stops = [];
  let seen = 0;
  return (floor, j) => {
    if (floor >= seen) {
      stops = [];
      seen = floor;
    }
    let lo = 0;
    let hi = stops.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (stops[mid] < j) lo = mid + 1;
      else hi = mid;
    }
    if (lo < stops.length) return stops[lo];
    STOP_RE.lastIndex = seen;
    for (let m; (m = STOP_RE.exec(s)) !== null;) {
      stops.push(m.index);
      seen = m.index + 1;
      if (m.index >= j) return m.index;
    }
    seen = s.length;
    return s.length;
  };
}

// Why: Openers nested in one long tag each walk it again: no read may grow with a value's length.
function tagFlags(s, j, memo, valueEnd, reads) {
  const n = s.length;
  const floor = j;
  const path = [];
  let flags = 0;
  for (;;) {
    let known = memo.get(j);
    if (known === undefined) {
      path.push([j, 0]);
      while (j < n && (isTagSpace(s.charCodeAt(j)) || s.charCodeAt(j) === 47)) j += 1;
      if (j >= n || s.charCodeAt(j) === 62) break;
      known = memo.get(j);
    }
    if (known !== undefined) {
      flags = known;
      break;
    }
    const start = j;
    for (j += 1; j < n; j += 1) {
      const c = s.charCodeAt(j);
      if (isTagSpace(c) || c === 47 || c === 62 || c === 61) break;
    }
    const name = s.slice(start, j);
    while (j < n && isTagSpace(s.charCodeAt(j))) j += 1;
    let from = j;
    let to = j;
    if (s.charCodeAt(j) === 61) {
      j += 1;
      while (j < n && isTagSpace(s.charCodeAt(j))) j += 1;
      const q = s.charCodeAt(j);
      if (q === 34 || q === 39) {
        const close = s.indexOf(s[j], j + 1);
        from = j + 1;
        to = close === -1 ? n : close;
        j = to + 1;
      } else {
        from = j;
        j = valueEnd(floor, j);
        to = j;
      }
    }
    path.push([start, attrFlags(name, s, from, to, reads)]);
  }
  for (let i = path.length - 1; i >= 0; i -= 1) {
    flags |= path[i][1];
    memo.set(path[i][0], flags);
  }
  return flags;
}

function escapeHidden(html, keep) {
  const memo = new Map();
  const valueEnd = valueEnds(html);
  const reads = valueReads(html);
  let k = 0;
  return html.replace(HIDDEN_OPEN_RE, (open, name, at) => {
    while (k < keep.length && keep[k][1] <= at) k += 1;
    if (k < keep.length && keep[k][0] <= at) return open;
    const needs = HIDDEN_NEEDS[asciiLower(name)];
    return needs === undefined || tagFlags(html, at + open.length, memo, valueEnd, reads) & needs ? `&lt;${name}` : open;
  });
}

export function stripBuildDoc(html, { nonce, dropLinks = false } = {}) {
  // Why: No length cap: a doc with embedded pictures can be very long, and a cut would drop its tail.
  const text = String(html ?? '');
  const keepNonce = typeof nonce === 'string' && nonce !== '' ? nonce : null;
  const cuts = [];
  const stack = [];
  let tag = null;
  let atEof = false;
  const parser = new Parser({
    onopentagname(name) {
      if (stack.length >= BUILD_MAX_DEPTH) throw new RangeError(`stripBuildDoc: the build doc nests elements more than ${BUILD_MAX_DEPTH} deep`);
      // Why: After `</p >` parser.startIndex points at that `>`: a cut from there would eat it.
      const start = text.lastIndexOf('<', parser.endIndex - 1);
      tag = { start, nameEnd: parser.endIndex, attrsEnd: parser.endIndex, attrs: [] };
      stack.push({ name, parserStart: parser.startIndex, drop: DROP_WHOLE.has(name) ? start : -1, keep: -1 });
    },
    onattribute(name, value, quote) {
      // Why: htmlparser2 skips a form inside a form but still reports its attributes: there is no tag then.
      if (!tag) return;
      tag.attrs.push([name, value, quote]);
      tag.attrsEnd = parser.endIndex;
    },
    onopentag(name, attribs, isImplied) {
      const t = tag;
      tag = null;
      if (!t || isImplied) return;
      const end = parser.endIndex + 1;
      const el = stack[stack.length - 1];
      if (el.drop >= 0) {
        if (name === 'script' && keepNonce !== null && firstAttr(t.attrs, 'nonce') === keepNonce) {
          el.drop = -1;
          el.keep = t.start;
        }
        return;
      }
      if (ANIMATIONS.has(name) && t.attrs.some(([key, value]) => animatesHref(asciiLower(key), value))) el.drop = t.start;
      else if (name === 'base' || (dropLinks && name === 'link') || (name === 'meta' && firstAttr(t.attrs, 'http-equiv') !== undefined)) cuts.push([t.start, end, '']);
      else if (t.attrs.some((a) => hostileAttr(a, name))) cuts.push([t.start, end, rebuildTag(text, t, end, name)]);
    },
    onclosetag(name, isImplied) {
      let i = stack.length - 1;
      while (i >= 0 && stack[i].name !== name) i -= 1;
      if (i < 0) return;
      const [el, ...unfinished] = stack.splice(i);
      for (const u of unfinished) if (u.drop >= 0) cuts.push([u.drop, text.length, '']);
      if (el.drop < 0 && el.keep < 0) return;
      let end;
      if (atEof) end = text.length;
      else if (isImplied && parser.startIndex !== el.parserStart) end = text.lastIndexOf('<', parser.endIndex - 1);
      else {
        const gt = text.indexOf('>', parser.endIndex);
        end = gt === -1 ? text.length : gt + 1;
      }
      cuts.push(el.drop >= 0 ? [el.drop, end, ''] : [el.keep, end, text.slice(el.keep, end), true]);
    },
  }, { lowerCaseAttributeNames: false });
  parser.write(text);
  atEof = true;
  parser.end();
  cuts.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let out = '';
  let at = 0;
  const kept = [];
  for (const [start, end, put, keep] of cuts) {
    if (end <= at) continue;
    if (start >= at) {
      out += text.slice(at, start);
      if (keep) kept.push([out.length, out.length + put.length]);
      out += put;
    }
    at = end;
  }
  return escapeHidden(out + text.slice(at), kept);
}

export function renderPreviewDoc({ workDir, kind, mode, nonce, inline = false, assemble = assembleDesign }) {
  const tag = bridgeScriptTag({ mode, nonce });
  const { ok, plan } = validatePlan(readConfined(workDir, 'plan.json'), { kind });
  if (!ok && mode === 'run') return `<!doctype html><html><head>${tag}</head><body></body></html>`;
  const { html } = assemble({ workDir, plan: ok ? plan : null, kind, mode, bridge: tag, inline });
  return mode === 'build' ? stripBuildDoc(html, { nonce }) : html;
}
