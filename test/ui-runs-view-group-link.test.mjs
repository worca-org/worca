// test/ui-runs-view-group-link.test.mjs — a run group's link opened in a new tab, before the server's first hello: the
// page asks for the groups itself, and Back lands on the Runs list as the app opens it for someone with nothing stored.
// Both moments come once per load, so they are played in this file's before(). The rest is in ui-runs-view.test.mjs.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const RUN = { id: 'aaaa0001', projectKey: 'proj-0000abcd', projectName: 'proj', projectDir: '/tmp/proj', title: 'Ended thing', status: 'done',
  startedAt: '2026-09-29T09:18:00Z', mtime: 3 };
const OTHER = { ...RUN, id: 'aaaa0002', projectKey: 'other-0000beef', projectName: 'other', projectDir: '/tmp/other', title: 'Other thing', mtime: 2 };
const member = (position, run) => ({ position, title: run.title, pipelineId: run.id, ticketId: null, status: 'done', pr: null, ticket: null, adhoc: false, after: null });
const GROUP = { id: 'g_00000000000a', kind: 'user', title: 'Two runs', projectKey: null, cost: null, members: [member(1, RUN), member(2, OTHER)] };
const ALONE = { ...RUN, id: 'aaaa0003', title: 'Alone', mtime: 1 };

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const app = useSharedApp({ before, beforeEach, after }, {
  url: `http://localhost:4317/#group/${GROUP.id}`,
  fetchHandler: (url) => {
    if (url.endsWith('/api/run-groups')) return ok({ groups: [GROUP] });
    if (url.endsWith('/api/history')) return ok({ pipelines: [RUN, OTHER, ALONE], ghAvailable: true });
    return null;
  },
});

let groupPage;
let list;
before(async () => {
  const doc = app.document;
  await app.settle(8);
  groupPage = doc.getElementById('group-detail').textContent;
  doc.querySelector('#group-detail .gpage-back')?.dispatchEvent(new app.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  await app.settle(8);
  const host = doc.getElementById('runs-list');
  list = { hash: app.window.location.hash, sections: [...host.querySelectorAll('.runs-sec')].map((s) => s.dataset.section),
    rows: [...host.querySelectorAll('.runs-item[data-row-key] > a.runs-row .runs-row-title')].map((n) => n.textContent),
    selecting: host.classList.contains('is-selecting'), selectAll: !doc.getElementById('runs-bulk').hidden };
});

test('a run group\'s link opens its page without waiting for the server\'s hello', () => {
  assert.match(groupPage, /Two runs/);
  assert.doesNotMatch(groupPage, /Loading group/);
});

test('the Runs list opens in its time sections, not by project, and with nothing to tick', () => {
  assert.deepEqual(list, { hash: '#runs', sections: ['recent'], rows: ['Two runs', 'Alone'], selecting: false, selectAll: false });
});
