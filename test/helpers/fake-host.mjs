// test/helpers/fake-host.mjs — one page feature run on its own: a small page, a fetch that answers from a table, and stand-ins
// for whatever the feature takes from the app. No app.js, no index.html, no stylesheet.
//
//   const page = usePage({ beforeEach, afterEach });       a fresh window per test
//   page.body('<ul id="list"></ul>');                      its markup
//   page.answers['POST /api/x'] = { status: 409, body: { error: 'taken' } };   or a body, a function(call), LOST or CUT_OFF
//   const { deps, asked } = page.deps({ state });          what is not named is a stand-in that records its calls
import { JSDOM } from 'jsdom';

const NAMES = ['window', 'document', 'location', 'localStorage', 'navigator', 'fetch'];
/** The answer of a request whose connection dropped: nobody knows what the server did. */
export const LOST = Symbol('no answer');
/** A 200 whose body cannot be read: the connection dropped half way, or a proxy sent its own page. */
export const CUT_OFF = Symbol('a body that cannot be read');

/** An answer that comes when `release()` is called: `[answer, release]`. `body` is what it says, or a function of what was asked. */
export const held = (body) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  return [async (...asked) => { await gate; return typeof body === 'function' ? body(...asked) : body; }, release];
};

export function usePage({ beforeEach, afterEach }) {
  const page = { calls: [], answers: {} };
  const kept = new Map();
  beforeEach(() => {
    for (const n of NAMES) kept.set(n, Object.getOwnPropertyDescriptor(globalThis, n));
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/#', pretendToBeVisual: true });
    Object.assign(page, { window: dom.window, document: dom.window.document, calls: [], answers: {} });
    dom.window.Element.prototype.scrollIntoView = () => {};
    const given = { window: dom.window, document: dom.window.document, location: dom.window.location, localStorage: dom.window.localStorage, navigator: dom.window.navigator, fetch: ask };
    for (const n of NAMES) Object.defineProperty(globalThis, n, { configurable: true, writable: true, value: given[n] });
  });
  afterEach(() => {
    page.window.close();
    for (const [n, d] of kept) { if (d) Object.defineProperty(globalThis, n, d); else delete globalThis[n]; }
  });

  async function ask(url, { method = 'GET', body } = {}) {
    const call = { method, url: String(url), body: typeof body === 'string' ? JSON.parse(body) : body };
    page.calls.push(call);
    const path = call.url.split('?')[0];
    let said = page.answers[`${method} ${call.url}`] ?? page.answers[`${method} ${path}`];
    if (typeof said === 'function') said = await said(call);
    if (said === LOST) throw new TypeError('Failed to fetch');
    if (said === CUT_OFF) return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input'); }, text: async () => '{"gro' };
    if (said === undefined) said = { status: 404, body: { error: `no answer for ${method} ${path}` } };
    const { status, body: data } = said && Number.isInteger(said.status) && 'body' in said ? said : { status: 200, body: said };
    return { ok: status < 400, status, json: async () => structuredClone(data), text: async () => JSON.stringify(data) };
  }

  page.body = (html) => { page.document.body.innerHTML = html; return page.document.body; };
  page.$ = (sel) => page.document.querySelector(sel);
  page.sent = (method) => page.calls.filter((c) => c.method === method).map((c) => [c.url, c.body]);
  page.click = (node) => node.dispatchEvent(new page.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  /** Counts what is added to and taken off `node` from now on: a function that gives the listeners still there. */
  page.listeners = (node) => {
    const on = new Set(); const { addEventListener: add, removeEventListener: remove } = node;
    const key = (type, fn, o) => `${type} ${id(fn)} ${!!(o === true || o?.capture)}`;
    const ids = new Map(); const id = (fn) => ids.get(fn) ?? ids.set(fn, ids.size).get(fn);
    node.addEventListener = (type, fn, o) => { on.add(key(type, fn, o)); add.call(node, type, fn, o); };
    node.removeEventListener = (type, fn, o) => { on.delete(key(type, fn, o)); remove.call(node, type, fn, o); };
    return () => on.size;
  };
  page.settle = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

  /** `known`, and for every other name a stand-in: callable, records `[name, ...args]` in `asked`, answers undefined. */
  page.deps = (known = {}) => {
    const asked = [];
    const made = new Map();
    const standIn = (name) => {
      if (!made.has(name)) {
        made.set(name, new Proxy((...args) => { asked.push([name, ...args]); }, {
          get: (fn, prop) => (typeof prop === 'symbol' || prop === 'then' || prop in fn ? fn[prop] : standIn(`${name}.${prop}`)),
        }));
      }
      return made.get(name);
    };
    const deps = new Proxy(known, { get: (own, name) => (typeof name === 'symbol' || name in own ? own[name] : standIn(name)) });
    return { deps, asked, names: () => asked.map((a) => a[0]) };
  };
  return page;
}
