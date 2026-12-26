import { randomBytes } from 'node:crypto';
import { closeSync, fstatSync, mkdirSync, readdirSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { Parser } from 'htmlparser2';
import { DesignError } from './ids.mjs';
import { pathInside, realOrNullSync } from '../fs-scope.mjs';
import { copyTreeOut } from './paths.mjs';
import { openRegularFileSync, readRegularTextSync } from '../regular-file.mjs';
import {
  boundedParser, classifyRef, divergenceWatch, escapeActive, HTML_MAX_DEPTH, HTML_MAX_SCAN_LENGTH, reservedTextCount, RESOURCE_ATTRS, scanCss, scanCssUrls, scanHtml, scanShellSlots,
  scanTags, srcsetUrls, stripActive,
} from './html-scan.mjs';
import { boardCss, filmPlanScript, isBoardKind, isDeckKind, isDocKind, isFilmKind, kindHead, kitFolder, kitScriptNames, usesSlots, wrapFills } from './kinds.mjs';
import { scanHeadings, tocHtml } from './doc-kind.mjs';
import { readLookSource } from './look-source.mjs';
import { SOUND_DIR, soundTracks } from './sound.mjs';
import { escapeHtml } from '../../shared/html.mjs';

export const BRIDGE_MARKER = 'data-worca-bridge';
export const STANDALONE_MAX_FILE_BYTES = 25 * 1024 * 1024;
export const STANDALONE_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
// Why: Node's realpath rereads the path at each link: a longer reference through links hangs the server.
const PATH_MAX_BYTES = 4096;
export const DEFAULT_SHELL = '<!doctype html><html><head><meta charset="utf-8"><!--worca:head--></head><body><!--worca:sections--><!--worca:foot--></body></html>';

const MODES = Object.freeze(['build', 'run', 'dist', 'standalone']);
const MARKERS = Object.freeze({ head: 'worca:head', sections: 'worca:sections', foot: 'worca:foot' });
const SLOT_ATTR = 'data-worca-slot';
const NOT_SPACE = /[^ \t\n\f\r]/;
const HTML_SPACE = /[ \t\n\f\r]/;
const RM = Object.freeze({ recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
const MIME = Object.freeze({
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg',
  mp4: 'video/mp4', webm: 'video/webm',
  js: 'text/javascript', css: 'text/css', vtt: 'text/vtt',
});

function mimeFor(url) {
  const ext = (url.split('?')[0].split('#')[0].split('.').pop() || '').toLowerCase();
  return Object.hasOwn(MIME, ext) ? MIME[ext] : 'application/octet-stream';
}

const inside = (root, p) => pathInside(root, p, { strict: true, fold: process.platform === 'win32' });
const realOf = (p) => { try { return realOrNullSync(realpathSync(p)); } catch { return null; } };

// Why: An agent can swap a folder for a link between a path check and the read, so only the opened file is judged.
export function readConfined(workDir, rel) {
  try {
    const root = realpathSync.native(workDir);
    const text = readRegularTextSync(realpathSync.native(resolve(workDir, rel)), { root });
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch {
    return null;
  }
}

const UNREAD = Object.freeze({
  depth: `nests elements more than ${HTML_MAX_DEPTH} deep, so what follows that point cannot be read`,
  size: `is longer than ${HTML_MAX_SCAN_LENGTH / (1024 * 1024)} MiB, so what follows that point cannot be read`,
  cdata: 'holds a <![CDATA[, which a browser ends at its first > outside svg and math, and lint cannot tell where a browser leaves those, so the markup after it cannot be read',
  rawtext: 'has markup inside a raw-text element (script, style, title, textarea, noscript and the like) that a browser can read as markup: after an svg, math, select, frameset or template, inside a noscript, or after <!-- <script in a script. So the markup after it cannot be read: take that markup out, or move the script or style into its own file',
  control: 'holds a U+000F or U+001C control character, which the lint parser can read as / or < in an end tag, so the markup after it cannot be read: take it out',
  endtag: 'has a quote inside an end tag (</p a="…">), where a browser and the lint parser end the tag at different >s, so the markup after it cannot be read: end tags carry no attributes',
  unclosed: 'ends inside a tag, comment or raw-text element, or leaves an svg, math, select, frameset or template open, or has an element inside one closed by another element\'s end tag, so a browser reads what follows it in the page differently: close every element explicitly, and end the file between tags',
});

function shellMap(shell) {
  const markers = { head: [], sections: [], foot: [] };
  const misplaced = [];
  const joined = [];
  let head = null;
  const watch = divergenceWatch(shell);
  const { parser, read } = boundedParser(shell, {
    oncomment(data) {
      const end = parser.endIndex + 1;
      for (const [name, inner] of Object.entries(MARKERS)) {
        const raw = `<!--${inner}-->`;
        if (data !== inner || !shell.startsWith(raw, end - raw.length)) continue;
        markers[name].push({ start: end - raw.length, end });
        if (watch.inRegion()) misplaced.push(raw);
        if (shell[end - raw.length - 1] === '<') joined.push(raw);
      }
    },
    onopentag(name, attribs) {
      if (Object.hasOwn(attribs, SLOT_ATTR) && watch.inRegion()) misplaced.push(`slot ${JSON.stringify(attribs[SLOT_ATTR])}`);
      watch.open(name, parser.endIndex + 1);
      if (name === 'head' && !head) head = { end: parser.endIndex + 1 };
    },
    onclosetag(name, isImplied) {
      watch.close(name, isImplied, parser.endIndex + 1);
    },
  });
  const stopped = read().unread;
  const slots = scanShellSlots(shell);
  for (const slot of slots) if (shell[slot.start - 1] === '<') joined.push(`slot ${JSON.stringify(slot.id)}`);
  return { markers, head, slots, misplaced, joined, unread: watch.unread() ?? stopped };
}

const slotless = (kind) => kitFolder(kind) !== null && !usesSlots(kind);

function shellFaults({ markers, head, slots, misplaced, joined, unread }, planIds, needHead, kind) {
  const faults = [];
  if (unread) faults.push({ marker: 'shell', message: `the shell ${UNREAD[unread]}` });
  if (misplaced.length) {
    faults.push({ marker: 'shell', message: `the shell puts ${listing(misplaced)} inside an svg, math, select, frameset or template, or after an element inside one that another element's end tag closed, where a browser reads what fills it in another context: put it outside them, and close every element inside them explicitly` });
  }
  if (joined.length) {
    faults.push({ marker: 'shell', message: `the shell has a bare < right before ${listing(joined)}, which a browser reads as the start of a tag with what fills it, or with the shell text after it when the fill is empty: take the < out, or write it as &lt;` });
  }
  const once = (name) => `<!--${MARKERS[name]}--> must appear exactly once, found ${markers[name].length}`;
  const firstAt = [...markers.head, ...markers.sections, ...markers.foot, ...slots.filter((s) => s.ok)].reduce((at, x) => Math.min(at, x.start), Infinity);
  if (markers.head.length !== 1) faults.push({ marker: 'head', message: once('head') });
  else if (needHead && !(head && head.end <= firstAt)) {
    faults.push({ marker: 'head', message: 'a <head> open tag must come before every marker and slot' });
  }
  if (markers.foot.length !== 1) faults.push({ marker: 'foot', message: once('foot') });
  const slotted = new Set(slots.filter((s) => s.ok).map((s) => s.id));
  const homeless = planIds.filter((id) => !slotted.has(id));
  if (slotless(kind)) {
    if (markers.sections.length !== 1) faults.push({ marker: 'sections', message: once('sections') });
  } else if (markers.sections.length > 1) {
    faults.push({ marker: 'sections', message: `<!--worca:sections--> may appear once, found ${markers.sections.length}` });
  } else if (markers.sections.length === 0 && homeless.length) {
    faults.push({ marker: 'sections', message: `<!--worca:sections--> is missing, and sections ${homeless.join(', ')} have no slot` });
  }
  for (const slot of slots) {
    if (!slot.ok) faults.push({ slot, message: `slot ${JSON.stringify(slot.id)} must be an empty <div data-worca-slot="…"></div>` });
  }
  return faults;
}

function isBridge(bridge) {
  if (typeof bridge !== 'string') return false;
  let depth = 0;
  let script = false;
  let marked = false;
  let start = -1;
  let end = -1;
  const parser = new Parser({
    onopentagname(name) {
      if (depth === 0) {
        script = name === 'script';
        start = bridge.lastIndexOf('<', parser.endIndex - 1);
      }
      depth += 1;
    },
    onopentag(name, attribs) {
      if (depth === 1 && Object.hasOwn(attribs, BRIDGE_MARKER)) marked = true;
    },
    onclosetag(name, isImplied) {
      depth -= 1;
      if (depth !== 0 || isImplied) return;
      const gt = bridge.indexOf('>', parser.endIndex);
      end = gt === -1 ? bridge.length : gt + 1;
    },
  });
  parser.end(bridge);
  const blank = (s) => !NOT_SPACE.test(s);
  return script && marked && end > start && blank(bridge.slice(0, start)) && blank(bridge.slice(end));
}

function doneSections(workDir) {
  let crew;
  try {
    crew = JSON.parse(readConfined(workDir, '.crew.json') ?? '[]');
  } catch {
    return new Set();
  }
  if (!Array.isArray(crew)) return new Set();
  return new Set(crew.filter((e) => e && typeof e === 'object' && e.status === 'done' && typeof e.id === 'string').map((e) => e.id));
}

function fillSection(workDir, id, build, done) {
  const html = readConfined(workDir, `sections/${id}/index.html`);
  if (build) {
    return done.has(id) && html !== null
      ? { id, state: 'included', fill: stripActive(html) }
      : { id, state: 'slot', fill: `<div data-worca-slot="${id}"></div>` };
  }
  return html === null ? { id, state: 'missing', fill: '' } : { id, state: 'included', fill: html };
}

const escapeStyle = (css) => css.replace(/<\/(style)/gi, (_, word) => `<\\/${word}`);
const escapeScript = (js) => js.replace(/<\/(script)/gi, (_, word) => `<\\/${word}`).replace(/<!--/g, () => '<\\!--');

function headText(workDir, included, tagged) {
  const sheets = [['tokens', 'tokens.css'], ['global', 'global.css'], ...included.map(({ id }) => [id, `sections/${id}/style.css`])];
  return sheets.flatMap(([name, rel]) => {
    const css = readConfined(workDir, rel);
    if (css === null) return [];
    return [`${tagged ? `<style data-worca-css="${name}">` : '<style>'}${escapeStyle(css)}</style>`];
  }).join('\n');
}

function readKit(workDir, name) {
  const text = readConfined(workDir, `.kit/${name}`);
  if (text === null) {
    throw Object.assign(new DesignError('IO', `The kit file ${name} is missing. Start a new round to stage it again.`), { kitFile: name });
  }
  return text;
}

function footScripts(workDir, included, { kind, plan, mode, embedded = false }) {
  const film = isFilmKind(kind);
  const scripts = film ? [{ name: 'film-plan.js', text: filmPlanScript({ plan, mode, embedded }) }] : [];
  if (isBoardKind(kind)) for (const name of kitScriptNames(kind)) scripts.push({ name, text: escapeScript(readKit(workDir, name)) });
  const global = readConfined(workDir, 'global.js');
  if (global !== null) scripts.push({ name: 'global.js', text: escapeScript(global) });
  for (const { id } of included) {
    const js = readConfined(workDir, `sections/${id}/script.js`);
    if (js === null) continue;
    scripts.push({
      name: `section-${id}.js`,
      text: film
        ? escapeScript(`F.scene(${JSON.stringify(id)},function(root,S){\n${js}\n});`)
        : `(function(root){\n${escapeScript(js)}\n})(document.querySelector('[data-section="${id}"]'));`,
    });
  }
  if (film) scripts.push({ name: 'film-start.js', text: 'F.start();' });
  return scripts;
}

function footText(scripts, files) {
  return scripts.map(({ name, text }) => (files ? `<script src="${name}"></script>` : `<script>${text}</script>`)).join('\n');
}

function filmAudioText(tracks) {
  if (!tracks) return '';
  const src = (file) => escapeHtml(`${SOUND_DIR}/${file}`);
  const lines = tracks.clips.map((c) => `<audio data-film-clip="${escapeHtml(c.id)}" data-start="${escapeHtml(c.start)}" data-seconds="${escapeHtml(c.seconds)}" preload="auto" src="${src(c.file)}"></audio>`);
  const m = tracks.music;
  if (m) lines.push(`<audio data-film-music data-seconds="${escapeHtml(m.seconds)}" data-gain="${escapeHtml(m.gain)}" preload="auto" loop src="${src(m.file)}"></audio>`);
  return lines.join('\n');
}

function splice(text, edits) {
  let out = '';
  let at = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
    out += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + text.slice(at);
}

// Why: A text search would also match a <head> inside a comment, and the bridge would never run.
function insertBridge(html, bridge) {
  let at = -1;
  const parser = new Parser({
    onopentag(name) {
      if (name !== 'head' || at >= 0) return;
      at = parser.endIndex + 1;
      parser.pause();
    },
  });
  parser.write(html);
  if (at < 0) throw new DesignError('BAD_SHELL', 'the page has no <head> for the bridge');
  return html.slice(0, at) + bridge + html.slice(at);
}

function realpathish(root, p) {
  const real = (end) => realOf(p.slice(0, end));
  const whole = real(p.length);
  if (whole !== null) return whole;
  if (!p.startsWith(root + sep)) return p;
  const ends = [root.length];
  for (let i = root.length + 1; i < p.length; i += 1) if (p[i] === sep) ends.push(i);
  let lo = 0;
  let hi = ends.length;
  let found = root;
  for (let mid = hi - 1; mid > lo; mid = (lo + hi) >>> 1) {
    const got = real(ends[mid]);
    if (got === null) hi = mid;
    else [lo, found] = [mid, got];
  }
  return join(found, p.slice(ends[lo] + 1));
}

function embedder(workDir) {
  const root = realOrNullSync(workDir);
  const cache = new Map();
  let total = 0;
  const load = (rel) => {
    if (root === null) return { why: 'missing' };
    const abs = resolve(root, rel);
    if (Buffer.byteLength(abs) >= PATH_MAX_BYTES) return { why: 'missing' };
    const real = realpathish(root, abs);
    if (!inside(root, real)) return { why: 'escaped' };
    let fd;
    try {
      fd = openRegularFileSync(real, { root });
    } catch (err) {
      return { why: err?.code === 'EOUTSIDE' ? 'escaped' : 'missing' };
    }
    try {
      const st = fstatSync(fd);
      if (st.size > STANDALONE_MAX_FILE_BYTES || total + st.size > STANDALONE_MAX_TOTAL_BYTES) return { why: 'too-large' };
      // Why: Reading to the end instead would let a file that is still being written pass the size limits.
      const bytes = Buffer.alloc(st.size);
      let got = 0;
      while (got < bytes.length) {
        const n = readSync(fd, bytes, got, bytes.length - got, null);
        if (n === 0) break;
        got += n;
      }
      return { uri: `data:${mimeFor(rel)};base64,${bytes.subarray(0, got).toString('base64')}`, bytes: got };
    } catch {
      return { why: 'missing' };
    } finally {
      closeSync(fd);
    }
  };
  return (rel) => {
    if (!cache.has(rel)) cache.set(rel, load(rel));
    const got = cache.get(rel);
    if (got.uri === undefined) return got;
    if (total + got.bytes > STANDALONE_MAX_TOTAL_BYTES) return { why: 'too-large' };
    total += got.bytes;
    return { uri: got.uri };
  };
}

function decodeAttr(raw) {
  if (!raw.includes('&')) return raw;
  let value = raw;
  const parser = new Parser({ onattribute(name, decoded) { value = decoded; } });
  parser.end(`<x a="${raw.replace(/"/g, '&quot;')}">`);
  return value;
}

function walkRefs(html, onRef, { skip = null } = {}) {
  const each = (offset, urls, decode) => {
    for (const u of urls) onRef(decode ? decodeAttr(u.value) : u.value, offset + u.start, offset + u.end);
  };
  let tag = '';
  let style = null;
  const { parser, read } = boundedParser(html, {
    onopentagname(name) {
      tag = name;
    },
    onattribute(name, value, quote) {
      if (quote === undefined || (name !== 'style' && !RESOURCE_ATTRS.get(tag)?.includes(name))) return;
      if (skip?.has(value) && tag === 'script' && name === 'src') return;
      const raw = html.slice(parser.startIndex, parser.endIndex);
      let at = raw.indexOf('=') + 1;
      if (at === 0) return;
      while (at < raw.length && HTML_SPACE.test(raw[at])) at += 1;
      if (quote === '"' || quote === "'") at += 1;
      const start = parser.startIndex + at;
      const end = quote ? parser.endIndex - 1 : parser.endIndex;
      if (end < start) return;
      if (name === 'style') each(start, scanCssUrls(html.slice(start, end)), true);
      else if (name === 'srcset') each(start, srcsetUrls(html.slice(start, end)), true);
      else onRef(value, start, end);
    },
    onopentag(name) {
      if (name === 'style') style = { start: parser.endIndex + 1, end: parser.endIndex + 1 };
    },
    ontext() {
      if (style) style.end = parser.endIndex + 1;
    },
    onclosetag(name) {
      if (name !== 'style' || !style) return;
      each(style.start, scanCssUrls(html.slice(style.start, style.end)), false);
      style = null;
    },
  });
  return read();
}

export function eachStandaloneRef(html, onRef) {
  return walkRefs(html, (value) => onRef(String(value).trim())).unread === null;
}

function inlineRefs(html, workDir, { skip = null } = {}) {
  const embed = embedder(workDir);
  const problems = [];
  const reported = new Set();
  const report = (ref, why) => {
    const key = JSON.stringify([ref, why]);
    if (reported.has(key)) return;
    reported.add(key);
    problems.push({ ref, why });
  };
  const edits = [];
  const replace = (value, start, end) => {
    const ref = classifyRef(value);
    if (ref.type === 'skip') return;
    const got = ref.type === 'local' ? embed(ref.rel) : { why: ref.type };
    if (got.uri === undefined) report(String(value).trim(), got.why);
    else edits.push({ start, end, text: got.uri });
  };
  if (walkRefs(html, replace, { skip }).unread) report('index.html', 'too-large');
  return { html: splice(html, edits), problems };
}

function pickShell(workDir, mode, planIds, needHead, kind) {
  const build = mode === 'build';
  const raw = readConfined(workDir, 'shell.html');
  if (raw === null && !build) throw new DesignError('BAD_SHELL', 'shell.html is missing');
  if (raw !== null) {
    const shell = build ? stripActive(raw) : raw;
    const map = shellMap(shell);
    const faults = shellFaults(map, planIds, needHead, kind);
    if (!faults.length) return { shell, map };
    if (!build) throw new DesignError('BAD_SHELL', `shell.html: ${faults.map((f) => f.message).join('; ')}`);
  }
  return { shell: DEFAULT_SHELL, map: shellMap(DEFAULT_SHELL) };
}

function copyAssets(workDir, rel, tmp) {
  copyTreeOut(workDir, rel.split('/'), join(tmp, rel));
}

function listFiles(dir, base = '') {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const rel = base ? `${base}/${d.name}` : d.name;
    return d.isDirectory() ? listFiles(join(dir, d.name), rel) : [rel];
  });
}

function writeDist(workDir, html, ids) {
  const parent = dirname(workDir);
  const distDir = join(parent, 'dist');
  const tmp = join(parent, `dist.tmp-${randomBytes(4).toString('hex')}`);
  let files;
  try {
    mkdirSync(tmp, { mode: 0o700 });
    writeFileSync(join(tmp, 'index.html'), html);
    for (const rel of ['assets', ...ids.map((id) => `sections/${id}/assets`)]) copyAssets(workDir, rel, tmp);
    files = listFiles(tmp).sort();
    rmSync(distDir, RM);
    renameSync(tmp, distDir);
  } catch (err) {
    try {
      rmSync(tmp, RM);
    } catch {}
    throw new DesignError('IO', `could not write dist: ${err.message}`);
  }
  return { distDir, files };
}

export function assembleDesign({ workDir, plan, mode, bridge = null, inline = false, kind = null, scriptFiles = false, sound = true, embedded = false } = {}) {
  if (!MODES.includes(mode)) throw new DesignError('BAD_REQUEST', `unknown assembly mode ${JSON.stringify(String(mode))}`);
  const build = mode === 'build';
  const live = build || mode === 'run';
  if (bridge !== null) {
    if (!live) throw new DesignError('BAD_REQUEST', `${mode} never carries the bridge`);
    if (!isBridge(bridge)) throw new DesignError('BAD_REQUEST', `the bridge must be one <script ${BRIDGE_MARKER}> element`);
  }
  const designKind = plan?.kind ?? kind ?? 'web';
  const files = scriptFiles === true;
  if (files && (mode !== 'standalone' || !isDeckKind(designKind))) {
    throw new DesignError('BAD_REQUEST', 'script files are for a deck\'s standalone page only');
  }
  const board = isBoardKind(designKind);
  const noSlots = slotless(designKind);
  const ids = Array.isArray(plan?.sections) ? plan.sections.filter((s) => typeof s?.id === 'string').map((s) => s.id) : [];
  const { shell, map } = pickShell(workDir, mode, ids, bridge !== null, designKind);
  const done = build ? doneSections(workDir) : new Set();
  const parts = ids.map((id) => fillSection(workDir, id, build, done));
  const included = parts.filter((p) => p.state === 'included');
  const fills = new Map(parts.map((p) => [p.id, p.fill]));

  const edits = [];
  const slotted = new Set();
  for (const slot of noSlots ? map.slots.filter((s) => s.ok) : []) edits.push({ start: slot.start, end: slot.end, text: '' });
  for (const slot of plan && !noSlots ? map.slots : []) {
    if (fills.has(slot.id)) {
      edits.push({ start: slot.start, end: slot.end, text: slotted.has(slot.id) ? '' : fills.get(slot.id) });
      slotted.add(slot.id);
    } else if (!build) {
      edits.push({ start: slot.start, end: slot.end, text: '' });
    }
  }
  const fillMarker = (name, text) => { for (const at of map.markers[name]) edits.push({ ...at, text }); };
  const boardStyle = build && board ? `<style data-worca-board-css>${boardCss()}</style>` : '';
  fillMarker('head', [kindHead({ kind: designKind, mode, plan }), headText(workDir, included, live), boardStyle].filter(Boolean).join('\n'));
  const sectionFills = parts.filter((p) => !slotted.has(p.id) && p.fill).map((p) => p.fill).join('\n');
  const toc = isDocKind(designKind) && !build && plan?.toc !== false
    ? tocHtml({ sections: included.map((p) => ({ id: p.id, html: p.fill })), numbered: plan?.numbered === true })
    : '';
  fillMarker('sections', wrapFills({ kind: designKind, mode, fills: sectionFills, toc }));
  const scripts = build ? [] : footScripts(workDir, included, { kind: designKind, plan, mode, embedded });
  const audioText = plan && isFilmKind(designKind) && (mode === 'dist' || mode === 'standalone') && sound !== false
    ? filmAudioText(soundTracks(workDir, { ...plan, kind: designKind }))
    : '';
  fillMarker('foot', [audioText, footText(scripts, files)].filter(Boolean).join('\n'));
  let html = splice(shell, edits);
  if (build) html = escapeActive(html);
  let problems = [];
  if (mode === 'standalone' || inline === true) {
    ({ html, problems } = inlineRefs(html, workDir, { skip: files ? new Set(scripts.map((s) => s.name)) : null }));
  }
  if (bridge !== null) html = insertBridge(html, bridge);

  const result = { html, mode, sections: parts.map(({ id, state }) => ({ id, state })), problems };
  if (files) result.scripts = scripts;
  if (mode === 'dist') Object.assign(result, writeDist(workDir, html, ids));
  return result;
}

const PART_FILES = Object.freeze([['html', 'index.html'], ['css', 'style.css'], ['js', 'script.js']]);
const SHELL_FILE = 'shell.html';
const GLOBAL_CSS = Object.freeze(['tokens.css', 'global.css']);
const LINT_MAX_FINDINGS = 200;

const finding = (rule, severity, section, file, message) => ({ rule, severity, section, file, message });
const listing = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const reservedMessage = ({ tag, name }) => `<${tag} ${name}>: worca reserves data-worca-* attributes`;

function unparsedReserved(text, parsed, section, file) {
  const extra = reservedTextCount(text) - parsed;
  if (extra <= 0) return null;
  return finding('reserved-attr', 'error', section, file,
    `${file} holds "data-worca-" ${extra} more time${extra === 1 ? '' : 's'} than in attributes lint could read: worca reserves data-worca-* attributes, and a browser can read such text as one, so take it out`);
}

const MISSING_NAME_MAX = 200;

function filesOnDisk(workDir) {
  const root = realOrNullSync(workDir);
  if (root === null) return null;
  const known = new Map();
  const isFile = (rel) => {
    const abs = resolve(root, rel);
    if (Buffer.byteLength(abs) >= PATH_MAX_BYTES) return false;
    try {
      const real = realOf(abs);
      return real !== null && inside(root, real) && statSync(real).isFile();
    } catch {
      return false;
    }
  };
  return (rel) => {
    if (!known.has(rel)) known.set(rel, isFile(rel));
    return known.get(rel);
  };
}

function refFindings(refs, section, file, out = [], onDisk = null) {
  const absent = new Set();
  for (const { value, nav } of refs) {
    const ref = classifyRef(value);
    const shown = JSON.stringify(String(value).trim());
    if (ref.type === 'escaped') out.push(finding('escapes-work', 'error', section, file, `${shown} points outside the design's work folder`));
    else if (ref.type === 'remote' && !nav) out.push(finding('external-url', 'error', section, file, `${shown} loads from another site: put the file in assets/ and point at it there`));
    else if (ref.type === 'local' && !nav && onDisk && !absent.has(ref.rel) && !onDisk(ref.rel)) {
      absent.add(ref.rel);
      const name = ref.rel.length > MISSING_NAME_MAX ? `${ref.rel.slice(0, MISSING_NAME_MAX)}…` : ref.rel;
      out.push(finding('missing-file', 'error', section, file, `${JSON.stringify(name)} is not a file in this design, so nothing loads there: bring the file into assets/ and point at where it landed, or take the reference out`));
    }
  }
  return out;
}

function rootFault({ roots, strayText, unread }, id, kind) {
  if (unread) return UNREAD[unread];
  if (roots.length !== 1) return `must hold exactly one root element, found ${roots.length}`;
  if (strayText) return 'has text outside its root element';
  const [{ name, attrs }] = roots;
  if (name === 'html' || name === 'head' || name === 'body') return `has <${name}> as its root, which a section cannot be`;
  if (attrs['data-section'] !== id) return `needs data-section="${id}" on its root element`;
  if (isDeckKind(kind) && !(name === 'section' && Object.hasOwn(attrs, 'data-label'))) return 'needs a <section data-label="…"> root: one slide';
  if (kind === 'video' && !(name === 'div' && Object.hasOwn(attrs, 'data-scene'))) return 'needs a <div data-scene> root: one scene';
  return null;
}

function lintSection(workDir, { id, parts }, kind, onDisk = null) {
  const planned = Array.isArray(parts) ? parts : [];
  const findings = [];
  const text = {};
  for (const [part, name] of PART_FILES) {
    const file = `sections/${id}/${name}`;
    text[part] = readConfined(workDir, file);
    if (planned.includes(part) && text[part] === null) {
      findings.push(finding('missing-part', 'error', id, file, `the plan gives ${id} a ${part} part, but ${file} is missing`));
    } else if (!planned.includes(part) && text[part] !== null) {
      findings.push(finding('unplanned-part', 'warn', id, file, `${file} is not one of ${id}'s planned parts, but it is still assembled`));
    }
  }
  let ids = [];
  if (text.html !== null) {
    const file = `sections/${id}/index.html`;
    const html = scanHtml(text.html);
    ids = html.ids;
    const fault = rootFault(html, id, kind);
    if (fault) findings.push(finding('section-root', 'error', id, file, `${file} ${fault}`));
    for (const attr of html.reserved) findings.push(finding('reserved-attr', 'error', id, file, reservedMessage(attr)));
    const unparsed = unparsedReserved(text.html, html.reserved.length, id, file);
    if (unparsed) findings.push(unparsed);
    refFindings(html.refs, id, file, findings, onDisk);
  }
  if (text.css !== null) {
    const file = `sections/${id}/style.css`;
    const css = scanCss(text.css);
    const literal = id.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);
    const scope = new RegExp(`^\\[data-section=(["']?)${literal}\\1\\]`);
    for (const selector of css.selectors) {
      if (!scope.test(selector.trim())) findings.push(finding('css-scope', 'error', id, file, `selector ${JSON.stringify(selector.trim())} must start with [data-section="${id}"]`));
    }
    for (const name of css.keyframes) {
      if (name !== id && !name.startsWith(`${id}-`)) findings.push(finding('keyframes-prefix', 'error', id, file, `@keyframes ${JSON.stringify(name)} must be named ${id} or start with ${id}-`));
    }
    refFindings(css.urls.map((value) => ({ value, nav: false })), id, file, findings, onDisk);
    if (kind === 'web' && css.vh) {
      findings.push(finding('section-vh', 'warn', id, file, `${file} uses a vh unit, which changes as the stage zooms: give heights in px or clamp() without vh`));
    }
  }
  if (isFilmKind(kind)) findings.push(...filmFindings(id, text));
  return { findings, ids };
}

const FILM_JS = Object.freeze([
  /\b(?:setTimeout|setInterval|requestAnimationFrame|requestIdleCallback|fetch)\s*\(/g,
  /\bnew\s+Date\b/g,
  /\bDate\.now\b/g,
  /\bperformance\.now\b/g,
  /\bMath\.random\b/g,
  /\b(?:gsap|tl|S\.tl|timeline)\.from\s*\(/g,
  /\bawait\b/g,
  /\bwillChange\b/g,
]);
const FILM_CSS = /(^|[;{\s])((?:animation|transition)(?:-[a-z-]+)?|will-change)\s*:/g;
const FILM_MEDIA = Object.freeze(['video', 'audio']);

// Why: A regex goes quadratic on unclosed comments or quotes: one such script would hang the server.
function stripComments(text, line) {
  let out = '';
  let from = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '"' || ch === "'" || (line && ch === '`')) {
      i += 1;
      while (i < text.length && text[i] !== ch && (ch === '`' || text[i] !== '\n')) i += text[i] === '\\' ? 2 : 1;
      i += 1;
    } else if (ch === '/' && (next === '*' || (line && next === '/'))) {
      const end = next === '*' ? text.indexOf('*/', i + 2) : text.indexOf('\n', i + 2);
      out += `${text.slice(from, i)} `;
      i = end === -1 ? text.length : end + (next === '*' ? 2 : 0);
      from = i;
    } else {
      i += 1;
    }
  }
  return out + text.slice(from);
}

const filmFinding = (section, file, token) => finding('film-determinism', 'error', section, file, `${token} breaks a seek: the film must be a pure function of time`);

function filmCssTokens(css) {
  const props = [...stripComments(css, false).matchAll(FILM_CSS)].map((m) => m[2]);
  return [...scanCss(css).keyframes.map((name) => `@keyframes ${name}`), ...props];
}

function filmFindings(id, text) {
  const findings = [];
  const add = (name, tokens) => {
    const file = `sections/${id}/${name}`;
    for (const token of new Set(tokens)) findings.push(filmFinding(id, file, token));
  };
  if (text.html !== null) add('index.html', scanTags(text.html).filter(({ name }) => FILM_MEDIA.includes(name)).map(({ name }) => `<${name}>`));
  if (text.css !== null) add('style.css', filmCssTokens(text.css));
  if (text.js !== null) {
    const js = stripComments(text.js, true);
    const hits = FILM_JS.flatMap((re) => [...js.matchAll(re)].map((m) => ({ at: m.index, token: m[0].replace(/\s*\($/, '()').replace(/\s+/g, ' ') })));
    add('script.js', hits.sort((a, b) => a.at - b.at).map((h) => h.token));
  }
  return findings;
}

function lintShell(workDir, planIds, kind, onDisk = null) {
  const shell = readConfined(workDir, SHELL_FILE) ?? '';
  const map = shellMap(shell);
  const faults = shellFaults(map, planIds, true, kind);
  const board = isBoardKind(kind);
  const noSlots = slotless(kind);
  const pieces = isDeckKind(kind) ? 'slide' : isDocKind(kind) ? 'section' : 'scene';
  const findings = [];
  const add = (rule, severity, section, message) => findings.push(finding(rule, severity, section, SHELL_FILE, message));
  for (const fault of faults) if (fault.marker) add('shell-marker', 'error', null, fault.message);
  const malformed = new Map(faults.filter((fault) => fault.slot).map((fault) => [fault.slot, fault.message]));
  const known = new Set(planIds);
  const seen = new Set();
  for (const slot of map.slots) {
    const section = slot.id || null;
    const shown = JSON.stringify(slot.id);
    if (!slot.ok) {
      add('shell-slot-malformed', 'error', section, malformed.get(slot) ?? `slot ${shown} is malformed`);
      continue;
    }
    if (noSlots) {
      add('shell-slot-kind', 'error', section, `slot ${shown}: a ${kind} takes no slots, every ${pieces} goes to <!--worca:sections--> in plan order, so take the slot out`);
      continue;
    }
    if (!known.has(slot.id)) add('shell-slot-unknown', 'error', section, `slot ${shown} is not a section in the plan`);
    if (seen.has(slot.id)) add('shell-slot-duplicate', 'error', section, `slot ${shown} appears more than once, and only the first is filled`);
    seen.add(slot.id);
    if (slot.extraAttrs) {
      add('shell-slot-attrs', 'warn', section, `slot ${shown} has other attributes, which go when the section fills it: lay it out from its parent or [data-section="${slot.id}"] in global.css`);
    }
  }
  if (board) {
    const stages = scanTags(shell).filter(({ name, attrs }) => name === 'deck-stage' || Object.hasOwn(attrs, 'data-film'));
    if (stages.length) {
      const what = listing([...new Set(stages.map(({ name }) => (name === 'deck-stage' ? '<deck-stage>' : `<${name} data-film>`)))]);
      add('shell-stage', 'error', null, `the shell holds ${what}: worca writes the stage around the ${pieces}s itself, so take it out and leave <!--worca:sections--> where the ${pieces}s go`);
    }
  }
  const html = scanHtml(shell);
  for (const attr of html.reserved) if (attr.name !== 'data-worca-slot') add('reserved-attr', 'error', null, reservedMessage(attr));
  const unparsed = unparsedReserved(shell, html.reserved.length, null, SHELL_FILE);
  if (unparsed) findings.push(unparsed);
  refFindings(html.refs, null, SHELL_FILE, findings, onDisk);
  return { findings, ids: html.ids };
}

function docHeadingFindings(workDir, id) {
  const file = `sections/${id}/index.html`;
  const html = readConfined(workDir, file);
  if (html === null) return [];
  const heads = scanHeadings(html, id);
  const out = [];
  for (const { level, text, id: headId } of heads) {
    if (headId === null) {
      out.push(finding('doc-heading-id', 'warn', id, file, `<h${level}> ${JSON.stringify(text)} has no id that starts with "${id}-": the contents list cannot link to it`));
    }
  }
  const firstH2 = heads.findIndex((h) => h.level === 2);
  if (firstH2 < 0) out.push(finding('doc-no-heading', 'warn', id, file, `section ${id} has no <h2>, so the contents list leaves it out`));
  if (heads.some((h, i) => h.level === 3 && (firstH2 < 0 || i < firstH2))) {
    out.push(finding('doc-heading-order', 'warn', id, file, `section ${id} has an <h3> before its first <h2>, so the contents list leaves that <h3> out`));
  }
  return out;
}

export function lintDesign({ workDir, plan } = {}) {
  const kind = plan?.kind;
  const sections = Array.isArray(plan?.sections) ? plan.sections.filter((s) => typeof s?.id === 'string') : [];
  const planIds = sections.map((s) => s.id);
  const onDisk = filesOnDisk(workDir);
  const groups = sections.map((s) => ({ name: s.id, section: s.id, file: `sections/${s.id}/index.html`, ...lintSection(workDir, s, kind, onDisk) }));
  const globals = GLOBAL_CSS.flatMap((file) => {
    const css = readConfined(workDir, file);
    if (css === null) return [];
    const film = isFilmKind(kind) ? [...new Set(filmCssTokens(css))].map((token) => filmFinding(null, file, token)) : [];
    return [...refFindings(scanCss(css).urls.map((value) => ({ value, nav: false })), null, file, [], onDisk), ...film];
  });
  if (isDocKind(kind)) {
    for (const group of groups) group.findings.push(...docHeadingFindings(workDir, group.section));
    const look = readLookSource(readConfined(workDir, 'brand.md'), { hasProject: true });
    for (const message of look.errors ?? []) globals.push(finding('look-source', 'error', null, 'brand.md', message));
    if (readConfined(workDir, 'global.js') !== null) {
      globals.push(finding('doc-script', 'warn', null, 'global.js', 'a document runs no script: the PDF and the thumbnail never run global.js'));
    }
  }
  const shell = { name: SHELL_FILE, section: null, file: SHELL_FILE, ...lintShell(workDir, planIds, kind, onDisk) };

  const holders = new Map();
  for (const group of [...groups, shell]) {
    for (const value of group.ids) {
      if (value === '') continue;
      if (!holders.has(value)) holders.set(value, []);
      holders.get(value).push(group);
    }
  }
  for (const [value, list] of holders) {
    if (list.length < 2) continue;
    const names = [...new Set(list.map((g) => g.name))];
    const times = list.length > names.length ? ` ${list.length} times,` : '';
    list[0].findings.push(finding('duplicate-id', 'error', list[0].section, list[0].file, `id ${JSON.stringify(value)} is used${times} by ${listing(names)}`));
  }

  const all = [...groups.flatMap((g) => g.findings), ...globals, ...shell.findings];
  const counts = { error: 0, warn: 0 };
  for (const f of all) counts[f.severity] += 1;
  const findings = all.length > LINT_MAX_FINDINGS
    ? [...all.slice(0, LINT_MAX_FINDINGS), finding('truncated', 'warn', null, null, `${all.length - LINT_MAX_FINDINGS} more findings are not listed`)]
    : all;
  return { ok: counts.error === 0, findings, counts };
}

export const _testing = Object.freeze({ filmAudioText });
