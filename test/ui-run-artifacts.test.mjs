// test/ui-run-artifacts.test.mjs — an Office artifact in the run pop-up, on a server without LibreOffice: the simplified
// preview that runs vendor code in the page. The rest of the artifact wiring is in ui-run-artifacts-shared.test.mjs, on
// one shared app; these two each need a window of their own, made with `runScripts` (a JSDOM constructor option the
// shared boot does not take), because the vendor libraries load once per window.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { installAppDom } from './helpers/app-dom.mjs';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

// Release each booted window after its test (see test/helpers/jsdom-release.mjs).
const trackDom = useDomRelease(afterEach);

const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });

async function boot({ fetchHandler } = {}) {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4317/', runScripts: 'outside-only', pretendToBeVisual: true }));
  const { window } = dom;
  const { wsBox } = installAppDom(window);

  const calls = [];
  window.fetch = (u, opts) => {
    calls.push({ url: String(u), opts: opts || {} });
    if (fetchHandler) { const r = fetchHandler(String(u), opts || {}); if (r) return r; }
    return ok({ config: { steps: {}, customModels: [] }, models: [], efforts: [], pipelines: 0, projects: 0, workspaces: 0 });
  };

  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch { /* read-only */ }
  }
  globalThis.window = window;
  globalThis.document = window.document;
  window.localStorage.clear();

  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  await new Promise((r) => setTimeout(r, 0));

  wsBox.ws.dispatch('open', {});
  return { window, calls };
}

async function settle(window, n = 6) { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); }

async function untilIn(window, fn, tries = 300) { for (let i = 0; i < tries; i++) { if (fn()) return true; await new Promise((r) => setTimeout(r, 2)); } return false; }

test('T-R2 in the real app: HEAD 501 on a run\'s .xlsx renders the simplified preview in the pop-up from the download form', async () => {
  const { officeVendor } = await import('./helpers/office-vendor.mjs');
  const { fixture, respond } = await import('./helpers/office-lite-fixtures.mjs');
  const PDF = '/api/runs/p1/artifact-raw/reports/q3.xlsx?as=pdf';
  const DL = '/api/runs/p1/artifact-raw/reports/q3.xlsx?download=1';
  const ctx = await boot({ fetchHandler: (url, opts) => (url === PDF ? Promise.resolve({ ok: false, status: 501, json: async () => ({}) })
    : url === DL && (opts.method || 'GET') === 'GET' ? Promise.resolve(respond(fixture('budget.xlsx'))) : null) });
  const vendor = officeVendor(ctx.window);
  ctx.window.__worcaTestHooks = { officeImport: vendor.importer };
  await ctx.window.__np.openRunArtifactPopup({ pipelineId: 'p1' }, { kind: null, relPath: 'reports/q3.xlsx' });
  const doc = ctx.window.document;
  assert.ok(await untilIn(ctx.window, () => doc.querySelector('.apv .olp[data-office-path="sheet"]')), doc.querySelector('.apv')?.textContent.slice(0, 300));
  assert.equal(doc.querySelector('.apv .olp-note').textContent, 'Simplified preview: install LibreOffice for full fidelity');
  assert.ok([...doc.querySelectorAll('.apv table.olp-table td')].some((td) => td.textContent === '1,234'));
  assert.deepEqual(vendor.calls, ['/vendor/jszip/jszip.min.js']);
  assert.ok(!ctx.calls.some((c) => c.url.includes('/vendor/')), 'vendor code never goes through fetch');
});

test('T-R4 in the real app: no vendor import until an Office file opens with a 501', async () => {
  const { officeVendor } = await import('./helpers/office-vendor.mjs');
  const { fixture, respond } = await import('./helpers/office-lite-fixtures.mjs');
  const heads = { '/api/runs/p1/artifact-raw/a/ok.docx?as=pdf': 200, '/api/runs/p1/artifact-raw/a/no.docx?as=pdf': 501 };
  const ctx = await boot({ fetchHandler: (url, opts) => {
    if (opts.method === 'HEAD' && heads[url]) return Promise.resolve({ ok: heads[url] === 200, status: heads[url], json: async () => ({}) });
    if (url === '/api/runs/p1/artifact-raw/a/no.docx?download=1') return Promise.resolve(respond(fixture('memo.docx')));
    if (url.includes('/artifact?rel=')) return ok({ text: '# Plan\n' });
    return null;
  } });
  const vendor = officeVendor(ctx.window);
  let count = 0;
  ctx.window.__worcaTestHooks = { officeImport: (u) => { count += 1; return vendor.importer(u); }, askMarkdown: async () => ({ marked: (await import('marked')).marked, createDOMPurify: (await import('dompurify')).default }) };
  const doc = ctx.window.document;
  const close = async () => { doc.querySelector('.apv .apv-close')?.click(); await settle(ctx.window, 4); };
  await ctx.window.__np.openRunArtifactPopup({ pipelineId: 'p1' }, { kind: 'plan', relPath: 'plans/plan.md', bytes: 7 });
  await settle(ctx.window, 8);
  await close();
  await ctx.window.__np.openRunArtifactPopup({ pipelineId: 'p1' }, { kind: null, relPath: 'a/ok.docx' });
  await settle(ctx.window, 8);
  assert.ok(doc.querySelector('.apv embed[type="application/pdf"]'));
  assert.equal(count, 0);
  assert.ok(!ctx.calls.some((c) => c.url.includes('/vendor/')));
  await close();
  await ctx.window.__np.openRunArtifactPopup({ pipelineId: 'p1' }, { kind: null, relPath: 'a/no.docx' });
  assert.ok(await untilIn(ctx.window, () => doc.querySelector('.apv .olp[data-office-path="docx"] .docx-wrapper')), doc.querySelector('.apv')?.textContent.slice(0, 300));
  assert.ok(count >= 1);
});
