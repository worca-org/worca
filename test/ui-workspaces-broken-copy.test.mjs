// test/ui-workspaces-broken-copy.test.mjs — the browser's own copy of the metrics scopes, unreadable. The page reads the
// copy once in its life, before the first answer, so this has an app of its own (the readable copy:
// ui-workspaces-first-read.test.mjs).
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const WS = [{ id: 'wks-alpha-00000001', name: 'Alpha WS', description: '', projectPaths: ['/a/svc-iam', '/a/svc-ui'], projectKeys: ['k1', 'k2'], exists: [true, true], createdAt: 'x', updatedAt: 'x' }];
const TM_SCOPES = {
  projects: [],
  workspaces: [{ id: 'wks-alpha-00000001', name: 'Alpha WS', projectPaths: WS[0].projectPaths, home: { state: 'ok', slug: 'acme/gateway', runs: 12 }, members: [], counts: {} }],
  scopes: { projects: [], workspaces: [] },
  anyEnabled: true,
};
const answer = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const app = useSharedApp({ before, beforeEach, after }, {
  fetchHandler: (u) => {
    if (u.endsWith('/api/workspaces')) return answer({ workspaces: WS });
    if (u.includes('/api/team-metrics/scopes')) return answer(TM_SCOPES);
    return answer({ config: { steps: {}, customModels: [] }, models: [], efforts: [] });
  },
});

test('a broken persisted /scopes copy is forgotten, never thrown on: the rows get the pending summary and the live payload', async () => {
  const { window } = app;
  window.localStorage.setItem('worca-cc.tm.scopes.v1', '{not json');
  app.go('workspaces'); await app.settle(6);
  assert.equal(window.localStorage.getItem('worca-cc.tm.scopes.v1') === '{not json', false, 'the blob is dropped on first read');
  const alpha = window.document.querySelector('#ws-list .ws-item[data-workspace-id="wks-alpha-00000001"]');
  assert.match(alpha.querySelector('.ws-projects').textContent, /acme\/gateway/);
});
