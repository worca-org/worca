import { promisify } from 'node:util';

export function releaseDom(dom, document = dom.window.document) {
  if (!document) return;
  const elements = [...document.querySelectorAll('*')];
  try { dom.window.close(); } catch {}
  // Why: Node never unloads app.js, and it holds the DOM: without this a long file runs out of heap on CI.
  for (const el of elements) {
    el.replaceChildren();
    for (const attr of [...el.attributes]) el.removeAttributeNode(attr);
  }
  document.replaceChildren();
}

const intervals = new Set();
let openCount = 0;
let generation = 0;
let wrapped = false;
function wrapTimers() {
  if (wrapped) return;
  wrapped = true;
  const { setTimeout: startTimeout, setInterval: startInterval } = globalThis;
  // Why: app.js uses Node's timers: window.close() leaves its intervals, and they keep the process alive.
  globalThis.setInterval = function (...args) {
    const handle = startInterval.apply(this, args);
    if (openCount) intervals.add(handle);
    return handle;
  };
  globalThis.setTimeout = function (fn, ...rest) {
    if (!openCount || typeof fn !== 'function') return startTimeout.call(this, fn, ...rest);
    const born = generation;
    return startTimeout.call(this, function (...args) {
      if (born === generation) return fn.apply(this, args);
      // Why: A late timeout of a released window would paint its old state into the next test's window.
      if (openCount) return undefined;
      try {
        const out = fn.apply(this, args);
        // Why: An async timeout that rejects after its window was released would fail the whole test file.
        if (typeof out?.then === 'function') out.then(undefined, () => {});
        return out;
      // Why: A late timeout of a released window may throw, and that would fail tests that passed.
      } catch {}
    }, ...rest);
  };
  globalThis.setTimeout[promisify.custom] = startTimeout[promisify.custom];
}

export function useDomRelease(afterEach) {
  wrapTimers();
  const open = [];
  afterEach(() => {
    if (!open.length) return;
    openCount -= open.length;
    generation++;
    // Why: Not the timeouts: some free app.js state when they fire, and clearing them grows the heap.
    for (const handle of intervals) clearInterval(handle);
    intervals.clear();
    for (const [dom, document] of open.splice(0)) releaseDom(dom, document);
  });
  return (dom) => { open.push([dom, dom.window.document]); openCount++; return dom; };
}
