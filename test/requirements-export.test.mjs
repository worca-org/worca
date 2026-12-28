import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { linkPlugin } from '../src/core/plugin-store.mjs';
import { createProfile } from '../src/core/plugin-config.mjs';
import { callSource, setMockSourceResponses, PluginOpError } from '../src/core/plugin-shim.mjs';
import { emptySpec } from '../src/core/requirements/spec.mjs';
import { createFeature, updateFeature, appendTurn, listTurns, getExportLink, getExportSetup } from '../src/core/requirements/store.mjs';
import { createImported } from '../src/core/requirements/import.mjs';
import { saveSetup, previewExport, runExport, _resetExportCaches } from '../src/core/requirements/export.mjs';

useTempHome(after, 'worca-req-export-');
const prevMock = process.env.WORCA_MOCK;
process.env.WORCA_MOCK = '1';
after(() => { if (prevMock === undefined) delete process.env.WORCA_MOCK; else process.env.WORCA_MOCK = prevMock; setMockSourceResponses(null); });

const TARGET = { ok: true, label: 'Project shop is registered' };
const SCOPE = { scopeType: 'project', scopeKey: 'shop-1' };
const seen = [];
const d = { callSource: (o) => { seen.push(o); return callSource(o); } };
const reset = () => { seen.length = 0; setMockSourceResponses(null); };

before(async () => {
  await linkPlugin('jira-source', fileURLToPath(new URL('../plugins/jira-source', import.meta.url)));
  createProfile('jira-source', 'acme', 'acme.atlassian.net (Cloud)');
  createProfile('jira-source', 'beta', 'jira.beta.test (Data Center)');
  _resetExportCaches();
  await saveSetup(SCOPE, { plugin: 'jira-source', sourceId: 'jira', profile: 'acme', project: 'SHOP', projectName: 'SHOP — Shop web',
    issueType: '10001', issueTypeName: 'Story', labels: ['worca'] }, { by: 'po' }, d);
});

const readySpec = () => ({ ...emptySpec(), goal: { text: 'Customers cancel', measure: 'fewer calls' },
  criteria: [{ id: 'R-po-1', text: 'Cancel while unpaid' }, { id: 'R-po-2', text: 'Refund in 3 days' }],
  assumptions: [{ id: 'A-1', text: 'Full refund', status: 'confirmed' }] });
function readyFeature(title = 'Cancel order', scope = SCOPE) {
  const f = createFeature({ ...scope, title, description: 'Before it ships' });
  appendTurn(f.seq, { kind: 'round', payload: { questions: [], done: true } });
  return updateFeature(f.seq, { status: 'done', criteriaSeq: 2, assumptionSeq: 1, spec: readySpec() });
}
async function exportNow(seq, body = { mode: 'create' }) {
  const p = await previewExport(seq, body, { target: TARGET }, d);
  return runExport(seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, d);
}
const exportTurns = (seq) => listTurns(seq).filter((t) => t.kind === 'export');

test('only what the preview shows: an edit after the preview is refused and nothing is sent; overrides go into the ticket, not the setup', async () => {
  reset();
  const f = readyFeature();
  const body = { mode: 'create', issueType: '10002', issueTypeName: 'Task', labels: ['needs review', 'worca'], priority: '3', priorityName: 'Medium' };
  const p = await previewExport(f.seq, body, { target: TARGET }, d);
  assert.deepEqual([p.ticket.issueType, p.ticket.labels, p.ticket.priority, p.fields.priority],
    ['10002', ['needs-review', 'worca', `worca-${f.id}`], '3', { value: '3', label: 'Medium' }]);
  updateFeature(f.seq, { spec: { ...readySpec(), rules: ['A new rule'] } });
  await assert.rejects(runExport(f.seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, d),
    (e) => e.code === 'CONFLICT' && e.data.stale === true);
  await assert.rejects(runExport(f.seq, body, { target: TARGET }, d), (e) => e.data && e.data.stale === true, 'no hash: refused');
  assert.equal(seen.filter((c) => c.op === 'createTicket').length, 0);
  assert.equal(getExportLink(f.seq), null);
  assert.equal((await exportNow(f.seq, body)).action, 'created');
  assert.deepEqual(getExportLink(f.seq).fields, { projectName: 'SHOP — Shop web', issueType: '10002', issueTypeName: 'Task',
    labels: ['needs-review', 'worca'], priority: '3', priorityName: 'Medium', criteria: { target: 'description' } });
  assert.deepEqual(getExportSetup('project', 'shop-1').labels, ['worca'], 'the setup keeps its values');
});

test('a ticket a person edited in the tracker is not written over unless told to; a ticket belongs to the first feature made from it', async () => {
  reset();
  const f = readyFeature();
  setMockSourceResponses({ createTicket: () => ({ key: 'SHOP-801', url: 'https://mock.test/browse/SHOP-801', fingerprint: 'f801' }) });
  const { key } = await exportNow(f.seq);
  const before = getExportLink(f.seq);
  updateFeature(f.seq, { spec: { ...readySpec(), rules: ['One more'] } });
  setMockSourceResponses({ ticketState: () => ({ exists: true, fingerprint: 'edited by a person' }) });
  seen.length = 0;
  await assert.rejects(exportNow(f.seq, { mode: 'update' }), { code: 'CONFLICT' });
  assert.equal(seen.some((c) => c.op === 'updateTicket'), false);
  assert.deepEqual(getExportLink(f.seq), before);
  assert.equal((await exportNow(f.seq, { mode: 'update', force: true })).action, 'updated');

  const plan = { conn: { plugin: 'jira-source', sourceId: 'jira', profile: 'acme' }, tracker: 'Jira', key, url: null, meta: {}, fingerprint: 'x', criteria: [], comments: 0, generated: [], diskFiles: [], downloads: [], notOnTicket: null };
  const second = createImported(SCOPE, { title: 'Again', description: 'd' }, plan);
  assert.equal(getExportLink(second.seq), null);
  assert.deepEqual(listTurns(second.seq).filter((t) => t.kind === 'import').map((t) => [t.payload.linked, t.payload.linkedTo]), [[false, f.id]]);
  const other = createImported(SCOPE, { title: 'Other', description: 'd' }, { ...plan, key: 'SHOP-900' });
  assert.equal(getExportLink(other.seq).key, 'SHOP-900');
});

test('a lost answer: the next export finds the ticket by label, marker and footer, links it and updates it; no duplicate', async () => {
  reset();
  const f = readyFeature();
  setMockSourceResponses({ createTicket: () => { throw new PluginOpError('timeout', 'exceeded'); } });
  await assert.rejects(exportNow(f.seq), (e) => e.data.kind === 'timeout');
  const marker = getExportLink(f.seq).pendingMarker;
  const label = `worca-${f.id}`;
  setMockSourceResponses({ findTicket: (a) => (a.marker === marker && a.label === label && a.project === 'SHOP'
    ? { key: 'SHOP-777', url: 'https://mock.test/browse/SHOP-777', fingerprint: 'f777', lastLine: `From Worca ${f.id} · exported 26 Oct 2026`, marker,
      labels: ['worca', label] } : null) });
  seen.length = 0;
  const r = await exportNow(f.seq);
  assert.deepEqual([r.action, r.key], ['updated', 'SHOP-777']);
  assert.deepEqual(seen.map((c) => c.op), ['findTicket', 'updateTicket'], 'no create, no state check');
  assert.deepEqual(exportTurns(f.seq).map((t) => [t.payload.action, t.payload.key]), [['linked', 'SHOP-777'], ['updated', 'SHOP-777']]);
  assert.deepEqual([getExportLink(f.seq).key, getExportLink(f.seq).pendingMarker], ['SHOP-777', null]);
});

