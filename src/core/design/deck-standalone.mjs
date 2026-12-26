import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrubbedEnv } from '../plugin-shim.mjs';
import { lastWords } from '../../shared/error-text.mjs';
import { assembleDesign, eachStandaloneRef } from './assemble.mjs';
import { DesignError } from './ids.mjs';
import { abortError } from '../async-util.mjs';
import { isDeckKind } from './kinds.mjs';

export const BUILD_STANDALONE = fileURLToPath(new URL('../../../assets/deck-kit/build-standalone.mjs', import.meta.url));

const STDERR_KEEP_BYTES = 2048;
const RM = Object.freeze({ recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
const INPUT = 'deck.html';
const OUTPUT = 'deck.standalone.html';

const bundleError = (reason) => new DesignError('IO', `Could not bundle the deck: ${reason}`);

const bundlerRemote = (u) => /^(https?:)?\/\//.test(u) || /^data:/i.test(u);
const STYLESHEET = /rel=["']?stylesheet/i;
const ATTR = /\s(?:src|href|poster|srcset)\s*=\s*/gi;
const ATTR_ALSO = /[/"':](?:src|href|poster|srcset)\s*=\s*/gi;
const HREF_AT = /\shref\s*=\s*/gi;
const VALUE = /["']([^"']+)["']|[^\s>]+/y;
const SAFE_PASSES = 4;

// Why: A lazy regex here is quadratic on a page of openers that never close, and it blocks the server.
function spans(text, open, ...steps) {
  const out = [];
  open.lastIndex = 0;
  for (let m; (m = open.exec(text)) !== null;) {
    const at = [open.lastIndex];
    let end = open.lastIndex;
    for (const step of steps) {
      step.lastIndex = end;
      const s = step.exec(text);
      if (!s) return out;
      at.push(s.index);
      end = step.lastIndex;
    }
    out.push({ index: m.index, end, at });
    open.lastIndex = end;
  }
  return out;
}
const styleBlocks = (text) => spans(text, /<style\b/gi, />/g, /<\/style>/gi);
const linkTags = (text) => spans(text, /<link\b/gi, />/g);
const preconnectLinks = (text) => spans(text, /<link rel="preconnect"/g, />\s*/g);
const htmlComments = (text) => spans(text, /<!--/g, /-->/g);

const WS = /\s*/y;
const CSS_SPECIAL = /['")]/g;
const isQuote = (ch) => ch === '"' || ch === "'";

function cssUrls(css) {
  const out = [];
  const skipSpace = (x) => { WS.lastIndex = x; WS.exec(css); return WS.lastIndex; };
  let from = 1, next = 0;
  const stopAt = (x) => {
    if (x < from || x > next) {
      CSS_SPECIAL.lastIndex = x;
      const m = CSS_SPECIAL.exec(css);
      from = x;
      next = m ? m.index : css.length;
    }
    return next;
  };
  const closes = new Map();
  const endAt = (x) => {
    if (css[x] === ')') return x + 1;
    if (!isQuote(css[x])) return -1;
    if (!closes.has(x)) { const r = skipSpace(x + 1); closes.set(x, css[r] === ')' ? r + 1 : -1); }
    return closes.get(x);
  };
  for (let i = css.indexOf('url('); i >= 0;) {
    const p = i + 4;
    const q = skipSpace(p);
    let at = -1, stop = -1, end = -1;
    if (isQuote(css[q])) {
      const d = stopAt(q + 1);
      if (d > q + 1 && (end = endAt(d)) >= 0) [at, stop] = [q + 1, d];
      else if (q > p && (end = endAt(q)) >= 0) [at, stop] = [q - 1, q];
    } else {
      const c = stopAt(q);
      if (c > q || q > p) { end = endAt(c); [at, stop] = [c > q ? q : q - 1, c]; }
    }
    if (end >= 0) {
      out.push({ index: i, at, value: css.slice(at, stop), end });
      i = css.indexOf('url(', end);
    } else i = css.indexOf('url(', i + 1);
  }
  return out;
}

function valuesAt(text, at, { offset = 0, overlap = true } = {}) {
  const out = [];
  at.lastIndex = 0;
  for (let m; (m = at.exec(text)) !== null;) {
    VALUE.lastIndex = m.index + m[0].length;
    const v = VALUE.exec(text);
    if (v) out.push({ start: offset + VALUE.lastIndex - v[0].length, end: offset + VALUE.lastIndex, value: v[1] ?? v[0] });
    at.lastIndex = overlap || !v ? m.index + 1 : VALUE.lastIndex;
  }
  return out;
}

function unsafeEdits(page) {
  const edits = [];
  for (const m of preconnectLinks(page)) edits.push({ start: m.index, end: m.end, to: '' });
  for (const b of styleBlocks(page)) {
    const open = b.at[1] + 1;
    for (const u of cssUrls(page.slice(open, b.at[2]))) {
      if (bundlerRemote(u.value) || u.value.startsWith('#')) continue;
      edits.push({ start: open + u.at, end: open + u.at + u.value.length, to: '#' });
    }
  }
  for (const t of linkTags(page)) {
    const tag = page.slice(t.index, t.end);
    if (!STYLESHEET.test(tag)) continue;
    for (const h of valuesAt(tag, HREF_AT, { offset: t.index })) if (!bundlerRemote(h.value) && !h.value.startsWith('#')) edits.push({ ...h, to: '"#"' });
  }
  // Why: Overlapping reads here are quadratic: a model's page of `/src=/src=` would freeze the server.
  const values = [...valuesAt(page, ATTR), ...valuesAt(page, ATTR_ALSO, { overlap: false })];
  for (const v of values) if (v.value.includes('\\') && !bundlerRemote(v.value)) edits.push({ ...v, to: '"#"' });
  return edits;
}

function applyEdits(text, edits) {
  let out = '';
  let at = 0;
  for (const e of edits.sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (e.start < at) continue;
    out += text.slice(at, e.start) + e.to;
    at = e.end;
  }
  return out + text.slice(at);
}

// Why: On Windows a `\\host\share` reference makes the bundler log in, with
// the user's credentials, at a host the model chose.
function bundlerSafe(html) {
  let page = html;
  for (let pass = 0; pass < SAFE_PASSES; pass++) {
    const edits = unsafeEdits(page);
    if (!edits.length) return page;
    page = applyEdits(page, edits);
  }
  throw bundleError('a reference in the page could not be made safe');
}

const FONT_CSS = 'https://fonts.googleapis.com/css2';

// Why: Read the output once for all refs: one read per ref is quadratic with many preconnect links.
function lostRemotes(raw, problems, html) {
  const lost = new Set();
  eachStandaloneRef(preconnectLinks(raw).map((m) => raw.slice(m.index, m.end)).join(''), (ref) => lost.add(ref));
  for (const { ref, why } of problems) if (why === 'remote' && ref.startsWith(FONT_CSS)) lost.add(ref);
  if (!lost.size) return lost;
  return eachStandaloneRef(html, (ref) => lost.delete(ref)) ? lost : new Set();
}

const countOf = (text, part) => text.split(part).length - 1;

const commentsOf = (html) => htmlComments(html).map((c) => html.slice(c.index, c.end)).join('\n');

const stopError = () => abortError('the export was stopped');

const bundlerWords = (stderr) => lastWords(stderr).replace(/^\[build\]\s*/, '').replace(/^✗\s*/, '');

function runBundler({ tmp, timeoutMs, signal, spawnImpl }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let child = null;
    let tail = Buffer.alloc(0);
    const settle = (err) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(tail.toString('utf8'));
    };
    function onAbort() {
      if (typeof child?.kill === 'function') {
        try { child.kill('SIGKILL'); } catch {}
      }
      settle(stopError());
    }
    try {
      child = spawnImpl(process.execPath, [BUILD_STANDALONE, join(tmp, INPUT), '--out', join(tmp, OUTPUT)], {
        cwd: tmp,
        env: scrubbedEnv(),
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        signal: signal ?? undefined,
      });
    } catch (e) {
      settle(signal?.aborted ? stopError() : bundleError(e?.message ?? String(e)));
      return;
    }
    child.stderr?.on('data', (chunk) => {
      tail = Buffer.concat([tail, Buffer.from(chunk)]);
      if (tail.length > STDERR_KEEP_BYTES) tail = tail.subarray(tail.length - STDERR_KEEP_BYTES);
    });
    child.on('error', (e) => settle(signal?.aborted ? stopError() : bundleError(e?.message ?? String(e))));
    child.on('close', (code, sig) => {
      if (signal?.aborted) settle(stopError());
      else if (sig) settle(bundleError('timed out'));
      else if (code !== 0) settle(bundleError(bundlerWords(tail.toString('utf8')) || `exit ${code}`));
      else settle(null);
    });
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function assembleDeckStandalone({
  workDir, plan, timeoutMs = 120000, signal = null, spawnImpl = spawn, tmpRoot = tmpdir(),
} = {}) {
  if (!isDeckKind(plan?.kind)) throw new DesignError('BAD_REQUEST', 'only a deck is bundled by the deck kit');
  const r = assembleDesign({ workDir, plan, mode: 'standalone', scriptFiles: true });
  if (signal?.aborted) throw stopError();
  const page = bundlerSafe(r.html);
  const tmp = await mkdtemp(join(tmpRoot, 'worca-deck-'));
  try {
    await writeFile(join(tmp, INPUT), page);
    for (const { name, text } of r.scripts) await writeFile(join(tmp, name), text);
    await runBundler({ tmp, timeoutMs, signal, spawnImpl });
    let html;
    try {
      html = await readFile(join(tmp, OUTPUT), 'utf8');
    } catch {
      throw bundleError('no output');
    }
    const commented = commentsOf(page);
    const tagOf = (name) => `<script src="${name}"></script>`;
    if (r.scripts.some(({ name }) => countOf(html, tagOf(name)) > countOf(commented, tagOf(name)))) throw bundleError('a script was left out.');
    const lost = lostRemotes(r.html, r.problems, html);
    const problems = r.problems.filter(({ ref, why }) => why !== 'remote' || !lost.has(ref));
    return { html, mode: 'standalone', sections: r.sections, problems };
  } finally {
    await rm(tmp, RM);
  }
}

export const _testing = Object.freeze({ cssUrls, styleBlocks, linkTags, preconnectLinks, htmlComments });
