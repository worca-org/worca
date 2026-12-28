import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';
import { shellNote } from '../src/shared/cli-finding.mjs';

const trackDom = useDomRelease(afterEach);
const SHELL = { engine: 'claude', state: 'shell', reason: 'shell-file', file: '~/.zshrc', command: 'git' };

async function bootApp() {
  const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));
  const { window } = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4317/' }));
  window.Element.prototype.scrollIntoView = function () {};
  window.WebSocket = class { constructor() { this.readyState = 1; } send() {} close() {} addEventListener() {} };
  window.fetch = () => Promise.resolve({ ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [], projects: [] }) });
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
  }
  globalThis.window = window; globalThis.document = window.document;
  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  await new Promise((r) => setTimeout(r, 0));
  return window;
}

test('a late shell note on a paused run reaches the run and its pause line; a running run keeps its detail', async () => {
  const { __np: np } = await bootApp();
  const r = np.makeRun({ runId: 'r1', title: 't', projectDir: '/p', status: 'paused' });
  r.pauseReason = 'error';
  r.pauseDetail = 'claude exited with code 1';
  np.onState(r, { status: 'paused', pauseDetail: `claude exited with code 1\n${shellNote(SHELL)}` });
  assert.match(r.pauseDetail, /replaces `git`/);
  assert.equal(np.rdStateCopy(r, 'Build'), 'Paused after an error: claude exited with code 1. The worktree and progress are kept.');
  const running = np.makeRun({ runId: 'r2', title: 't', projectDir: '/p', status: 'running' });
  running.pauseDetail = 'old';
  np.onState(running, { status: 'running', pauseDetail: 'new' });
  assert.equal(running.pauseDetail, 'old');
});
