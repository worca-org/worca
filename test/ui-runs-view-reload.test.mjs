// test/ui-runs-view-reload.test.mjs — a reload ON the Runs page, before the server's first hello: the pane trusts the run
// it remembers, and the hello and then History correct it. One load, played once in this file's before(): the first
// hello comes once per page. The rest of the page is in ui-runs-view.test.mjs.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const KEY = 'proj-0000abcd';
const LAST = 'worca-cc.runs.last';
const RUN = { id: 'aaaa0001', projectKey: KEY, projectName: 'proj', projectDir: '/tmp/proj', title: 'Ended thing', status: 'done',
  startedAt: '2026-09-29T09:18:00Z', mtime: 3 };
const OTHER = { ...RUN, id: 'aaaa0002', title: 'Other thing', mtime: 2 };

let rows = [RUN, OTHER];
const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const app = useSharedApp({ before, beforeEach, after }, {
  url: 'http://localhost:4317/#runs',
  // The view is stored too: Show = Running, by project.
  local: { [LAST]: JSON.stringify({ runId: 'gone', pipelineId: RUN.id, projectKey: KEY }),
    'worca-cc.runs.view': JSON.stringify({ show: 'running', groupBy: 'project', person: '' }) },
  fetchHandler: (url) => {
    if (url.includes('/api/history?archived=1')) return ok({ pipelines: [], ghAvailable: true });
    if (url.endsWith('/api/history')) return ok({ pipelines: rows, ghAvailable: true });
    if (url.endsWith(`/${RUN.id}`)) return ok({ state: { title: RUN.title, status: 'done', steps: [], stepper: null } });
    return null;
  },
});

// The page after each step: where it is, what it remembers, and whether a run is open in the pane.
const seen = {};
const page = () => ({ hash: app.window.location.hash, depth: app.window.history.length,
  last: JSON.parse(app.window.localStorage.getItem(LAST) || 'null'),
  open: app.document.getElementById('hist-shell').classList.contains('detail-open') });
before(async () => {
  await app.settle(4);
  seen.loaded = page();
  app.recv({ type: 'hello', runs: [] }); await app.settle(8);
  seen.hello = page();
  rows = [OTHER];                                        // the run was deleted in another tab
  app.recv({ type: 'pipelines-changed' }); await app.settle(16);
  seen.deleted = page();
});

test('a reload onto #runs whose remembered run ended meanwhile lands on its saved page', () => {
  // Before `hello` the memory is trusted and the live stub opens. That open must not overwrite the stored
  // pipeline/project, or the bounce after `hello` has nowhere to go.
  assert.equal(seen.loaded.hash, '#running/gone', 'restored before hello');
  assert.equal(seen.loaded.last.pipelineId, RUN.id);
  assert.equal(seen.loaded.last.projectKey, KEY);
  assert.equal(seen.hello.hash, `#history/${KEY}/${RUN.id}`);
  assert.equal(seen.hello.depth, seen.loaded.depth,
    'the dead #running/gone entry was REPLACED: a pushed bounce would leave it for Back to bounce off again');
  assert.ok(seen.hello.open);
});

test('a restored live run that ended and was deleted lands on the list, not on a page that cannot load', () => {
  assert.equal(seen.deleted.hash, '#runs');
  assert.equal(seen.deleted.open, false);
  assert.equal(seen.deleted.last, null);
});

test('the View menu\'s choice survives a reload', async () => {
  const { window, document: doc } = app;
  window.localStorage.removeItem(LAST);                  // the list itself, not the remembered run
  app.go('runs'); await app.settle(8);
  const chip = doc.getElementById('runs-view-chip');
  assert.equal(chip.querySelector('.runs-view-chip-t').textContent, 'Running · 0 of 1 runs', 'only the filter is named');
  chip.querySelector('.runs-view-reset').dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true }));
  await app.settle(4);
  assert.equal(chip.hidden, true);
  assert.ok(doc.querySelector(`#runs-list .runs-sec[data-section="project:${KEY}"]`), 'still by project');
});
