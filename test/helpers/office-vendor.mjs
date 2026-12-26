import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
export const VENDOR_FILES = Object.freeze({
  '/vendor/jszip/jszip.min.js': path.join(path.dirname(require.resolve('jszip')), '..', 'dist', 'jszip.min.js'),
  '/vendor/docx-preview/docx-preview.min.js': path.join(path.dirname(require.resolve('docx-preview')), 'docx-preview.min.js'),
});
const sources = new Map();
const sourceOf = (url) => {
  if (!sources.has(url)) sources.set(url, readFileSync(VENDOR_FILES[url], 'utf8'));
  return sources.get(url);
};

export function officeVendor(win) {
  const calls = [];
  const created = [];
  const revoked = [];
  const evaluated = new Map();
  const types = [];
  const failing = new Set();
  // Why: The setImmediate that jszip brings never settles in jsdom: without this one the tests hang.
  win.setImmediate = setImmediate;
  win.clearImmediate = clearImmediate;
  let n = 0;
  win.URL.createObjectURL = (blob) => { const u = `blob:http://localhost:4317/olp-${++n}`; created.push(u); types.push(blob ? blob.type : undefined); return u; };
  win.URL.revokeObjectURL = (u) => { revoked.push(u); };
  async function importer(url) {
    calls.push(url);
    if (failing.delete(url)) throw new Error(`import failed: ${url}`);
    if (!Object.hasOwn(VENDOR_FILES, url)) throw new Error(`unknown module: ${url}`);
    if (!evaluated.has(url)) {
      evaluated.set(url, new Promise((resolve) => { setImmediate(resolve); }).then(() => { win.eval(sourceOf(url)); }));
    }
    await evaluated.get(url);
    return {};
  }
  return {
    importer, calls, created, revoked, types,
    failNext: (url) => { failing.add(url); },
  };
}
