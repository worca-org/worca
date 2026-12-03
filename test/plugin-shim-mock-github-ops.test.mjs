// test/plugin-shim-mock-github-ops.test.mjs — mock mode answers github-source's ops from MOCK_GITHUB (plan §4 Step 8), through
// callSource; every other op and every other plugin keeps answering from MOCK_DEFAULTS.
import { test, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { callSource, setMockSourceResponses } from '../src/core/plugin-shim.mjs';

useTempHome(after);

const call = (op, args, plugin = 'github-source') => callSource({ plugin, sourceId: 'main', op, args });

beforeEach(() => { process.env.WORCA_MOCK = '1'; setMockSourceResponses(null); });
afterEach(() => { delete process.env.WORCA_MOCK; setMockSourceResponses(null); });

test('T8.1 capabilities carry the repository rules', async () => {
  const cap = await call('capabilities', { inputs: {} });
  assert.equal(cap.repoScoped, true);
  assert.equal(cap.projectWord, 'repository');
  assert.equal(cap.ticketWord, 'issue');
  assert.equal(cap.shortName, 'GitHub');
  assert.deepEqual(cap.exportRules, { sectionTargets: ['comment', 'skip'], worcaLabel: false, priority: false, issueTypeOptional: true, editableTitle: true, maxText: 65536 });
  assert.equal(cap.import, true);
  assert.equal(cap.export, true);
  // import reads every key through this format (Jira's would drop each Octo/Shop#N row)
  assert.equal(cap.importFormat.keyExample, 'octo/shop#12');
  assert.equal(cap.importFormat.upperCase, false);
  const re = new RegExp(cap.importFormat.keyPattern);
  assert.ok(re.test('Octo/Shop#12') && !re.test('SHOP-12') && !re.test('Octo/Shop#012'));
});

test('T8.1b another plugin still gets the Jira-shaped capabilities', async () => {
  assert.deepEqual(await call('capabilities', {}, 'jira-source'), { writeBack: true, export: true, import: true, ticketUpdates: true });
});

test('T8.2 linkKey answers a key for an issue link and notIssue for a pull request', async () => {
  assert.deepEqual(await call('linkKey', { url: 'https://github.com/octo/shop/issues/12' }), { key: 'Octo/Shop#12' });
  assert.deepEqual(await call('linkKey', { url: 'https://github.com/octo/shop/pull/12' }), { notIssue: true });
  assert.equal(await call('linkKey', { url: 'https://mock.test/browse/SHOP-12' }), null);
});

test('T8.3 exportFields returns settable, for an issue and for a repository', async () => {
  const one = await call('exportFields', { key: 'Octo/Shop#12' });
  assert.ok(Array.isArray(one.settable) && one.settable.length >= 1);
  assert.equal(one.key, 'Octo/Shop#12');
  assert.equal(one.projectKey, 'Octo/Shop');
  assert.deepEqual(one.settable.find((f) => f.id === 'gh-labels').current, ['feature'], 'an existing issue carries its current values');
  assert.equal(one.settable.find((f) => f.id === 'gh-milestone').current, '');
  for (const f of one.settable) assert.ok(f.id.startsWith('gh-') && f.kind === 'list' && f.allowed.length >= 1);
  const repo = await call('exportFields', { project: 'Octo/Shop' });
  assert.ok(Array.isArray(repo.settable) && !repo.settable.some((f) => f.id === 'gh-type'));
  assert.ok(repo.settable.every((f) => !('current' in f)), 'a new issue has no current values');
  assert.deepEqual(await call('exportFields', { key: 'Octo/Shop#999' }), { gone: true });
});

test('the import and write ops answer with Octo/Shop#N keys and github.com urls', async () => {
  const { projects } = await call('importOptions', {});
  assert.deepEqual(projects, [{ value: 'Octo/Shop', label: 'Octo/Shop' }]);
  const { tickets } = await call('searchTickets', { project: 'Octo/Shop' });
  assert.ok(tickets.length >= 1);
  for (const t of tickets) assert.match(t.url, /^https:\/\/github\.com\/octo\/shop\/issues\/\d+$/);
  const t = await call('importTicket', { key: 'Octo/Shop#12' });
  assert.equal(t.key, 'Octo/Shop#12');
  assert.equal(t.url, 'https://github.com/octo/shop/issues/12');
  assert.deepEqual(await call('importTicket', { key: 'Octo/Shop#999' }), { gone: true });
  const made = await call('createTicket', { ticket: { project: 'Octo/Shop', title: 't', fields: [{ id: 'description', text: 'x' }] } });
  assert.match(made.key, /^Octo\/Shop#\d+$/);
  assert.equal(made.url, `https://github.com/octo/shop/issues/${made.key.split('#')[1]}`);
  assert.deepEqual(await call('commentTicket', { key: made.key, body: 'hi' }), { ok: true });
  const state = await call('ticketState', { key: made.key });
  assert.equal(state.fingerprint, made.fingerprint);
  assert.equal(await call('findTicket', { project: 'Octo/Shop', marker: 'm' }), null);
});

test('T8.4 listTasks for github-source still answers from MOCK_DEFAULTS', async () => {
  const { tasks } = await call('listTasks');
  assert.equal(tasks[0].id, 'MOCK-1');
  assert.deepEqual(await call('validateConfig'), { ok: true });
});

test('T8.5 setMockSourceResponses still wins over MOCK_GITHUB', async () => {
  setMockSourceResponses({ capabilities: { import: true } });
  assert.deepEqual(await call('capabilities', {}), { import: true });
});
