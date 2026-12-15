// test/requirements-export.test.mjs — the export job (plans/requirements-a6-design.md D4–D14) in mock mode: the real callSource
// with the shim's canned answers (setMockSourceResponses for gone, edited, refused, reach failures), jira-source linked with
// two connections. No tracker, no model.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { useTempHome } from './helpers/temp-home.mjs';
import { linkPlugin, uninstallPlugin } from '../src/core/plugin-store.mjs';
import { createProfile, writeTicketUpdates } from '../src/core/plugin-config.mjs';
import { callSource, setMockSourceResponses, PluginOpError } from '../src/core/plugin-shim.mjs';
import { emptySpec } from '../src/core/requirements/spec.mjs';
import {
  createFeature, getFeature, updateFeature, appendTurn, listTurns, getExportLink, getExportSetup, upsertExportSetup, setPendingExport, saveExportLink,
  getJiraChoice, putJiraChoice,
} from '../src/core/requirements/store.mjs';
import { exportTime, buildTicket } from '../src/core/requirements/ticket.mjs';
import { rememberChoice, choiceKeyFor } from '../src/core/requirements/ticket-choices.mjs';
import { rulesOf } from '../src/core/requirements/trackers.mjs';
import { getDb } from '../src/core/db.mjs';
import { startOrientation, settled, isBusy } from '../src/core/requirements/interview.mjs';
import { markStarting, unmarkStarting, ticketClaimedBy } from '../src/core/requirements/starting.mjs';
import {
  saveSetup, exportOptions, exportSetupView, previewExport, runExport, forgetLink, exportView, isExporting, _resetExportCaches, linkExport, exportFieldsView,
} from '../src/core/requirements/export.mjs';

useTempHome(after, 'worca-req-export-');
const prevMock = process.env.WORCA_MOCK;
process.env.WORCA_MOCK = '1';
after(() => { if (prevMock === undefined) delete process.env.WORCA_MOCK; else process.env.WORCA_MOCK = prevMock; setMockSourceResponses(null); });

const TARGET = { ok: true, label: 'Project shop is registered' };
const SCOPE = { scopeType: 'project', scopeKey: 'shop-1' };
const seen = [];
// The mock's new-issue read lists required fields (Team, Business case, Risk register); most tests are about something else, so a read
// answers none unless a test turns `needing` on.
let needing = false;
const d = { callSource: async (o) => { seen.push(o); const r = await callSource(o); return o.op === 'exportFields' && !needing && r && r.required ? { ...r, required: [] } : r; } };
const reset = () => { seen.length = 0; needing = false; setMockSourceResponses(null); };
/** What reached the tracker besides the capability probe and the fields reads (which every preview and send makes). */
const writes = () => seen.filter((c) => c.op !== 'capabilities' && c.op !== 'exportFields');
const CONN_ACME = { plugin: 'jira-source', sourceId: 'jira', profile: 'acme' };
const CONN_BETA = { plugin: 'jira-source', sourceId: 'jira', profile: 'beta' };
const fp = (text) => createHash('sha256').update(text).digest('hex');   // the mock shim's fingerprint
const waitFor = async (pred) => { for (let i = 0; i < 200 && !pred(); i += 1) await new Promise((r) => setTimeout(r, 5)); };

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
/** A feature that passes all six checks with TARGET. */
function readyFeature(title = 'Cancel order') {
  const f = createFeature({ ...SCOPE, title, description: 'Before it ships' });
  appendTurn(f.seq, { kind: 'round', payload: { questions: [], done: true } });
  return updateFeature(f.seq, { status: 'done', criteriaSeq: 2, assumptionSeq: 1, spec: readySpec() });
}
async function exportNow(seq, body = { mode: 'create' }) {
  const p = await previewExport(seq, body, { target: TARGET }, d);
  return runExport(seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, d);
}
const exportTurns = (seq) => listTurns(seq).filter((t) => t.kind === 'export');

test("create: the setup's connection, a marker, exactly the previewed ticket; the link and the turn are stored", async () => {
  reset();
  const f = readyFeature();
  const p = await previewExport(f.seq, { mode: 'create' }, { target: TARGET }, d);
  assert.deepEqual([p.mode, p.key, p.tracker, p.comment, p.edited, p.gone, p.link], ['create', null, 'Jira', null, false, false, null]);
  assert.deepEqual(p.ticket.labels, ['worca', `worca-${f.id}`]);
  assert.match(p.ticket.description, new RegExp(`\\nFrom Worca ${f.id} · exported \\d{1,2} [A-Z][a-z]{2} \\d{4}\\n$`));
  assert.deepEqual([p.fields.project, p.fields.issueType, p.fields.connection, p.fields.conn, p.fields.fixedLabel, 'criteria' in p.fields, p.fields.summary],
    [{ value: 'SHOP', label: 'SHOP — Shop web' }, { value: '10001', label: 'Story' }, 'acme.atlassian.net (Cloud)',
      { plugin: 'jira-source', sourceId: 'jira', profile: 'acme' }, `worca-${f.id}`, false, 'Cancel order']);
  assert.deepEqual(seen.filter((c) => c.op !== 'capabilities').map((c) => [c.op, c.args]), [['exportFields', { project: 'SHOP', issueType: '10001' }]],
    'a create preview only reads the fields');
  const r = await runExport(f.seq, { mode: 'create', previewHash: p.previewHash }, { by: 'po', target: TARGET }, d);
  assert.deepEqual(r, { action: 'created', key: 'SHOP-123', url: 'https://mock.test/browse/SHOP-123' });
  const call = seen.find((c) => c.op === 'createTicket');
  assert.deepEqual([call.plugin, call.sourceId, call.profile, call.timeoutMs], ['jira-source', 'jira', 'acme', 60_000]);
  const { marker, ...sent } = call.args.ticket;
  assert.match(marker, /^rexp_[0-9a-f]{12}$/);
  assert.deepEqual(sent, p.ticket, 'only what the preview showed');
  const l = getExportLink(f.seq);
  assert.deepEqual([l.key, l.url, l.profile, l.trackerProject, l.pendingMarker, l.fingerprint, l.spec.goal.text, l.fields.issueTypeName, l.fields.labels],
    ['SHOP-123', 'https://mock.test/browse/SHOP-123', 'acme', 'SHOP', null, fp(p.ticket.description), 'Customers cancel', 'Story', ['worca']]);
  const t = exportTurns(f.seq).at(-1);
  assert.deepEqual([t.payload.action, t.payload.tracker, t.payload.key, t.payload.url, t.by, 'reason' in t.payload],
    ['created', 'Jira', 'SHOP-123', 'https://mock.test/browse/SHOP-123', 'po', false]);
  assert.equal(isExporting(f.seq), false);
});

test('only what the preview shows (D6): an edit after the preview is refused and nothing is sent; overrides go into the ticket, not the setup', async () => {
  reset();
  const f = readyFeature();
  const body = { mode: 'create', issueType: '10002', issueTypeName: 'Task', labels: ['needs review', 'worca'], priority: '3', priorityName: 'Medium' };
  const p = await previewExport(f.seq, body, { target: TARGET }, d);
  assert.deepEqual([p.ticket.issueType, p.ticket.labels, p.ticket.priority, p.fields.priority],
    ['10002', ['needs-review', 'worca', `worca-${f.id}`], '3', { value: '3', label: 'Medium' }]);
  updateFeature(f.seq, { spec: { ...readySpec(), rules: ['A new rule'] } });
  await assert.rejects(runExport(f.seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, d),
    (e) => e.code === 'CONFLICT' && e.data.stale === true && e.message === 'The spec changed since the preview. Look at the preview again.');
  await assert.rejects(runExport(f.seq, body, { target: TARGET }, d), (e) => e.data && e.data.stale === true, 'no hash: refused');
  assert.equal(seen.filter((c) => c.op === 'createTicket').length, 0);
  assert.equal(getExportLink(f.seq), null);
  assert.equal((await exportNow(f.seq, body)).action, 'created');
  assert.deepEqual(getExportLink(f.seq).fields, { projectName: 'SHOP — Shop web', issueType: '10002', issueTypeName: 'Task',
    labels: ['needs-review', 'worca'], priority: '3', priorityName: 'Medium', targets: ['description'], mapping: {} });
  assert.deepEqual(getExportSetup('project', 'shop-1').labels, ['worca'], 'the setup keeps its values');
});

test('not Ready (D5): NOT_READY with the failing keys; a reason leads the description and is recorded; over 500 is refused', async () => {
  reset();
  const f = createFeature({ ...SCOPE, title: 'Half', description: 'd' });
  updateFeature(f.seq, { status: 'done', spec: { ...readySpec(), openQuestions: ['Who pays?'] } });
  await assert.rejects(previewExport(f.seq, { mode: 'create' }, { target: TARGET }, d),
    (e) => e.code === 'NOT_READY' && e.data.failing.includes('interview') && e.data.failing.includes('openQuestions'));
  await assert.rejects(previewExport(f.seq, { mode: 'create', reason: 'x'.repeat(501) }, { target: TARGET }, d), (e) => e.code === 'BAD_REQUEST');
  const why = 'The team estimates in Jira tomorrow.';
  const noFolder = { ok: false, hint: 'the folder of project shop is missing' };
  const p = await previewExport(f.seq, { mode: 'create', reason: why }, { target: noFolder }, d);
  assert.ok(p.ticket.description.startsWith(`Exported before Ready: ${why}\n\n## Goal`), 'every check can be overridden, the target too');
  await runExport(f.seq, { mode: 'create', reason: why, previewHash: p.previewHash }, { by: 'po', target: noFolder }, d);
  assert.equal(exportTurns(f.seq).at(-1).payload.reason, why);
  const ready = readyFeature();
  const q = await previewExport(ready.seq, { mode: 'create', reason: 'ignored' }, { target: TARGET }, d);
  assert.doesNotMatch(q.ticket.description, /Exported before Ready/, 'a Ready feature ignores a reason');
});

test("update (D7, D9): the link's own connection, no marker; edited is refused until forced; gone writes nothing", async () => {
  reset();
  const f = readyFeature();
  await exportNow(f.seq);
  upsertExportSetup({ ...SCOPE, ...getExportSetup('project', 'shop-1'), profile: 'beta' });   // the setup moves on; the ticket stays pinned
  try {
    updateFeature(f.seq, { spec: { ...readySpec(), rules: ['Refunds go back the way they came.'] } });
    seen.length = 0;
    const p = await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d);
    assert.deepEqual([p.key, p.edited, p.gone, p.link.key, p.changes], ['SHOP-123', false, false, 'SHOP-123', [{ line: 'Business rules: 1 line added', id: null }]]);
    assert.deepEqual(seen.map((c) => [c.op, c.profile]), [['exportFields', 'acme'], ['ticketState', 'acme']]);
    const r = await runExport(f.seq, { mode: 'update', previewHash: p.previewHash }, { by: 'po', target: TARGET }, d);
    assert.deepEqual(r, { action: 'updated', key: 'SHOP-123', url: 'https://mock.test/browse/SHOP-123' });
    const upd = seen.find((c) => c.op === 'updateTicket');
    assert.deepEqual([upd.profile, upd.args.key, 'marker' in upd.args.ticket], ['acme', 'SHOP-123', false]);
    assert.equal(getExportLink(f.seq).fingerprint, fp(p.ticket.description));
    assert.equal(exportTurns(f.seq).at(-1).payload.action, 'updated');
  } finally { upsertExportSetup({ ...SCOPE, ...getExportSetup('project', 'shop-1'), profile: 'acme' }); }
  updateFeature(f.seq, { spec: { ...readySpec(), rules: ['Rule two'] } });
  setMockSourceResponses({ ticketState: { exists: true, url: 'https://mock.test/browse/SHOP-123', fingerprint: 'edited-in-jira' } });
  const q = await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d);
  assert.equal(q.edited, true);
  const n = listTurns(f.seq).length;
  await assert.rejects(runExport(f.seq, { mode: 'update', previewHash: q.previewHash }, { by: 'po', target: TARGET }, d),
    (e) => e.code === 'CONFLICT' && e.data.edited === true && e.message === 'SHOP-123 was edited in Jira since your last export. Updating replaces its description.');
  assert.equal(listTurns(f.seq).length, n, 'nothing recorded');
  assert.equal((await runExport(f.seq, { mode: 'update', previewHash: q.previewHash, force: true }, { by: 'po', target: TARGET }, d)).action, 'updated');
  setMockSourceResponses({ ticketState: { exists: false }, updateTicket: { gone: true } });
  updateFeature(f.seq, { spec: { ...readySpec(), rules: ['Rule three'] } });
  const g = await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d);
  assert.equal(g.gone, true);
  const was = getExportLink(f.seq);
  await assert.rejects(runExport(f.seq, { mode: 'update', previewHash: g.previewHash, force: true }, { by: 'po', target: TARGET }, d),
    (e) => e.data.gone === true && e.message === 'SHOP-123 no longer exists in Jira.');
  assert.deepEqual(getExportLink(f.seq), was);
  // the plugin made the edit but could not read the description back: no fingerprint, never the old one (it changed)
  setMockSourceResponses({ updateTicket: { key: 'SHOP-123', url: 'https://mock.test/browse/SHOP-123', fingerprint: null } });
  updateFeature(f.seq, { spec: { ...readySpec(), rules: ['Rule four'] } });
  const nf = await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d);
  assert.equal(nf.edited, false);
  assert.equal((await runExport(f.seq, { mode: 'update', previewHash: nf.previewHash }, { by: 'po', target: TARGET }, d)).action, 'updated');
  assert.equal(getExportLink(f.seq).fingerprint, null);
});

test('comment (D7, D8): what changed since the last export; nothing changed is refused; the spec moves on, the fingerprint stays', async () => {
  reset();
  const f = readyFeature();
  await exportNow(f.seq);
  await assert.rejects(previewExport(f.seq, { mode: 'comment' }, { target: TARGET }, d), (e) => e.message === 'Nothing changed since the last export.');
  updateFeature(f.seq, { spec: { ...readySpec(), criteria: [...readySpec().criteria, { id: 'R-po-3', text: 'Support sees who cancelled' }] } });
  const p = await previewExport(f.seq, { mode: 'comment' }, { target: TARGET }, d);
  assert.equal(p.ticket, null);
  assert.match(p.comment, /^Updated in Worca since the last export \(\d{1,2} [A-Z][a-z]{2}\)\n\nAdded R-po-3 Support sees who cancelled\n\nFrom Worca FEAT-\d+\n$/);
  const fp0 = getExportLink(f.seq).fingerprint;
  assert.equal((await runExport(f.seq, { mode: 'comment', previewHash: p.previewHash }, { by: 'po', target: TARGET }, d)).action, 'commented');
  assert.equal(seen.find((c) => c.op === 'commentTicket').args.body, p.comment);
  const l = getExportLink(f.seq);
  assert.deepEqual([l.fingerprint, l.spec.criteria.length], [fp0, 3]);
  await assert.rejects(previewExport(f.seq, { mode: 'comment' }, { target: TARGET }, d), (e) => e.message === 'Nothing changed since the last export.');
  setMockSourceResponses({ commentTicket: { gone: true } });
  updateFeature(f.seq, { spec: readySpec() });
  const q = await previewExport(f.seq, { mode: 'comment' }, { target: TARGET }, d);
  await assert.rejects(runExport(f.seq, { mode: 'comment', previewHash: q.previewHash }, { by: 'po', target: TARGET }, d), (e) => e.data.gone === true);
});

test('modes: create only without a ticket, the others only with one; mode new is gone (a feature keeps its first ticket)', async () => {
  reset();
  const f = readyFeature();
  for (const mode of ['update', 'comment']) {
    await assert.rejects(previewExport(f.seq, { mode }, { target: TARGET }, d), (e) => e.message === 'This feature has no ticket yet.', mode);
  }
  await assert.rejects(previewExport(f.seq, { mode: 'split' }, { target: TARGET }, d), (e) => e.code === 'BAD_REQUEST');
  await exportNow(f.seq);
  await assert.rejects(previewExport(f.seq, { mode: 'create' }, { target: TARGET }, d), (e) => e.message === 'This feature has a ticket already. Export it again instead.');
  await assert.rejects(previewExport(f.seq, { mode: 'new' }, { target: TARGET }, d), (e) => e.code === 'BAD_REQUEST' && /new/.test(e.message));
  await assert.rejects(runExport(f.seq, { mode: 'new', previewHash: 'x' }, { target: TARGET }, d), (e) => e.code === 'BAD_REQUEST');
  assert.equal(getExportLink(f.seq).key, 'SHOP-123', 'the first link stays');
  assert.equal(seen.filter((c) => c.op === 'createTicket').length, 1);
});

test("refused (D11): the plugin's sentence, nothing created, the pending marker cleared", async () => {
  reset();
  setMockSourceResponses({ createTicket: { refused: { field: 'Team', message: 'Jira needs a value for “Team” in SHOP.' } } });
  const f = readyFeature();
  await assert.rejects(exportNow(f.seq), (e) => e.code === 'CONFLICT' && e.data.refused === true && e.data.field === 'Team'
    && e.message === 'Jira needs a value for “Team” in SHOP.');
  assert.equal(getExportLink(f.seq), null);
  assert.equal(exportTurns(f.seq).length, 0);
});

test('a refused update is fixed by Change the export setup: a setup on the link\'s connection and project gives the issue type and priority', async () => {
  reset();
  const was = getExportSetup('project', 'shop-1');
  try {
    const f = readyFeature();
    await exportNow(f.seq);
    updateFeature(f.seq, { spec: { ...readySpec(), rules: ['A new rule'] } });
    setMockSourceResponses({ updateTicket: { refused: { field: 'Priority', message: 'Jira refused “Priority”: Field cannot be set.' } } });
    const p = await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d);
    await assert.rejects(runExport(f.seq, { mode: 'update', previewHash: p.previewHash }, { by: 'po', target: TARGET }, d), (e) => e.data.refused === true);
    setMockSourceResponses(null);
    await saveSetup(SCOPE, { plugin: 'jira-source', sourceId: 'jira', profile: 'acme', project: 'SHOP', projectName: 'SHOP — Shop web', issueType: '10002',
      issueTypeName: 'Task', labels: ['worca'], priority: '3', priorityName: 'Medium' }, { by: 'po' }, d);
    const q = await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d);
    assert.deepEqual([q.ticket.issueType, q.ticket.priority, 'criteria' in q.ticket, 'criteria' in q.fields], ['10002', '3', false, false]);
    assert.match(q.ticket.description, /## Acceptance criteria/);
    assert.equal((await runExport(f.seq, { mode: 'update', previewHash: q.previewHash }, { by: 'po', target: TARGET }, d)).action, 'updated');
  } finally { upsertExportSetup({ ...SCOPE, ...was }); }
});

test('reach failures (D11): the sentence by kind, nothing recorded but the pending marker (D10, D14), no chip', async () => {
  for (const [kind, msg, want] of [['auth', 'Jira token invalid', 'Worca could not reach Jira: the API token was refused.'],
    ['timeout', 'op exceeded', 'Worca could not reach Jira: it did not answer within a minute.'],
    ['network', 'Jira unreachable: fetch failed.', 'Worca could not reach Jira: Jira unreachable: fetch failed.'],
    ['unimplemented', 'connector does not implement op "createTicket"', 'Jira cannot export any more.']]) {   // a downgraded connector
    reset();
    setMockSourceResponses({ createTicket: () => { throw new PluginOpError(kind, msg); } });
    const f = readyFeature();
    await assert.rejects(exportNow(f.seq), (e) => e.code === 'TRACKER' && e.data.kind === kind && e.message === want, kind);
    const l = getExportLink(f.seq);
    assert.deepEqual([l.key, /^rexp_[0-9a-f]{12}$/.test(l.pendingMarker)], [null, true], `${kind}: only the pending marker`);
    assert.equal(exportTurns(f.seq).length, 0);
    assert.equal((await exportView(getFeature(f.seq), listTurns(f.seq), d)).link, null, 'no chip');
  }
});

test("reach failures that are not product copy (a crash, garbage, the shim's own words): a fixed phrase in the 502, the raw first line in the server log", async () => {
  const STOPPED = 'Worca could not reach Jira: the Jira plugin stopped unexpectedly.';
  const UNREADABLE = 'Worca could not reach Jira: the Jira plugin gave an answer Worca could not read.';
  const cases = [
    ['protocol', 'plugin "jira-source" op "createTicket": child exited 1 — Error: boom\n    at file:///x/index.mjs:1:7', UNREADABLE],
    ['protocol', 'plugin "jira-source" op "createTicket": non-JSON on stdout (stdout is protocol-reserved; use ctx.log) — got: {"token":"s3"}', UNREADABLE],
    ['plugin', "Cannot read properties of undefined (reading 'fields')", STOPPED],
    ['plugin', 'plugin "jira-source": cannot read manifest — ENOENT: no such file, open \'C:\\x\\worca-cc-plugin.json\'', STOPPED],
    ['plugin', 'boom\n    at createTicket (/home/x/index.mjs:9:3)', STOPPED],
    ['plugin', 'EACCES: permission denied, open C:\\x\\jira.json', STOPPED],
    ['network', 'connect ECONNREFUSED via /x/proxy/sock', STOPPED],
    ['weird', 'Error: odd at file:///x/y.mjs', STOPPED],   // a kind the host does not know (an injected callSource)
    ['plugin', `stderr: ${'x'.repeat(400)}`, STOPPED],       // a long dump: only its first 200 characters reach the log
  ];
  const logged = [];
  const prevError = console.error;
  console.error = (...a) => { logged.push(a.join(' ')); };
  try {
    for (const [kind, msg, want] of cases) {
      reset();
      const f = readyFeature(`Garbage ${kind}`);
      const p = await previewExport(f.seq, { mode: 'create' }, { target: TARGET }, d);
      const dd = { callSource: (o) => (o.op === 'createTicket' ? Promise.reject(Object.assign(new Error(msg), { kind })) : d.callSource(o)) };
      await assert.rejects(runExport(f.seq, { mode: 'create', previewHash: p.previewHash }, { by: 'po', target: TARGET }, dd), (e) => {
        assert.equal(e.code, 'TRACKER');
        assert.equal(e.message, want, msg);
        assert.doesNotMatch(e.message, /file:|exited|stdout|manifest|\bat\s|[\\/]x[\\/]|Cannot read|odd/);
        return true;
      });
      const [head, ...rest] = msg.split(/\r?\n/);
      const line = logged.at(-1);
      assert.ok(line.includes(`(${kind})`) && line.includes(head.slice(0, 200)), `the kind and the raw first line are logged: ${msg}`);
      assert.doesNotMatch(line, /[\r\n]/, 'one log line');
      assert.ok(!line.includes(head.slice(0, 201)) || head.length <= 200, 'capped at 200 characters');
      for (const r of rest) assert.ok(!line.includes(r.trim()), 'the rest of the dump is not logged');
    }
  } finally { console.error = prevError; }
  reset();
  setMockSourceResponses({ createTicket: () => { throw new PluginOpError('plugin', 'Jira refused the request: Project SHOP is archived'); } });
  await assert.rejects(exportNow(readyFeature('Plain plugin').seq),
    (e) => e.message === 'Worca could not reach Jira: Jira refused the request: Project SHOP is archived.', "a connector's plain sentence stays");
});

test("a ticket URL is a link only when it is http(s): a connector's javascript: or data: URL is stored, answered and shown as none", async () => {
  reset();
  const f = readyFeature('Odd URL');
  setMockSourceResponses({ createTicket: () => ({ key: 'SHOP-50', url: 'javascript:alert(1)', fingerprint: 'f50' }),
    ticketState: () => ({ exists: true, url: 'data:text/html,x', fingerprint: 'f50' }),
    updateTicket: () => ({ key: 'SHOP-50', url: ' JavaScript:alert(2)', fingerprint: 'f51' }) });
  const c = await exportNow(f.seq);
  assert.deepEqual([c.action, c.key, c.url], ['created', 'SHOP-50', null]);
  assert.equal(getExportLink(f.seq).url, null);
  assert.equal(exportTurns(f.seq).at(-1).payload.url, null);
  updateFeature(f.seq, { spec: { ...readySpec(), rules: ['A rule'] } });
  const u = await exportNow(f.seq, { mode: 'update' });
  assert.deepEqual([u.action, u.url, getExportLink(f.seq).url], ['updated', null, null]);
  setMockSourceResponses({ updateTicket: () => ({ key: 'SHOP-50', url: 'HTTPS://acme.test/browse/SHOP-50', fingerprint: 'f52' }),
    ticketState: () => ({ exists: true, fingerprint: 'f51' }) });
  updateFeature(f.seq, { spec: { ...readySpec(), rules: ['Another rule'] } });
  assert.equal((await exportNow(f.seq, { mode: 'update' })).url, 'HTTPS://acme.test/browse/SHOP-50', 'an http(s) URL in any case stays');
  const v = await exportView(getFeature(f.seq), listTurns(f.seq), d);
  assert.equal(v.link.url, 'HTTPS://acme.test/browse/SHOP-50');
  assert.deepEqual(v.history.map((h) => h.url), ['HTTPS://acme.test/browse/SHOP-50', null, null]);
  reset();
});

test('a lost answer (D10): the next export finds the ticket by label, marker and footer, links it and updates it; no duplicate', async () => {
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
  assert.deepEqual(writes().map((c) => c.op), ['findTicket', 'updateTicket'], 'no create, no state check');
  assert.deepEqual(exportTurns(f.seq).map((t) => [t.payload.action, t.payload.key]), [['linked', 'SHOP-777'], ['updated', 'SHOP-777']]);
  assert.deepEqual([getExportLink(f.seq).key, getExportLink(f.seq).pendingMarker], ['SHOP-777', null]);
});

test("findTicket's checks (D10): another install's marker, a wrong footer or a missing label is no match: the marker goes, a ticket is made", async () => {
  for (const wrong of [{ marker: 'rexp_ffffffffffff' }, { lastLine: 'From Worca FEAT-0 · exported 26 Oct 2026' }, { labels: ['worca'] }]) {
    reset();
    const f = readyFeature();
    setPendingExport(f.seq, { plugin: 'jira-source', sourceId: 'jira', profile: 'acme', trackerProject: 'SHOP', marker: 'rexp_000000000001' });
    setMockSourceResponses({ findTicket: () => ({ key: 'SHOP-777', url: 'u', fingerprint: 'f', lastLine: `From Worca ${f.id} · exported 26 Oct 2026`,
      marker: 'rexp_000000000001', labels: ['worca', `worca-${f.id}`], ...wrong }) });
    const r = await exportNow(f.seq);
    assert.deepEqual([r.action, r.key], ['created', 'SHOP-123'], JSON.stringify(wrong));
    assert.equal(exportTurns(f.seq).filter((t) => t.payload.action === 'linked').length, 0);
  }
  reset();
  const g = readyFeature();
  await exportNow(g.seq);
  seen.length = 0;
  updateFeature(g.seq, { spec: { ...readySpec(), rules: ['Another rule'] } });
  await exportNow(g.seq, { mode: 'update' });
  assert.equal(seen.some((c) => c.op === 'findTicket'), false, 'no pending marker: no search');
});

test('one export at a time (D13); a start in flight, a round running and an archived feature are refused; a preview takes no lock', async () => {
  reset();
  const f = readyFeature();
  let release = null;
  setMockSourceResponses({ createTicket: () => new Promise((r) => { release = () => r({ key: 'SHOP-123', url: 'https://mock.test/browse/SHOP-123', fingerprint: 'x' }); }) });
  const p = await previewExport(f.seq, { mode: 'create' }, { target: TARGET }, d);
  const first = runExport(f.seq, { mode: 'create', previewHash: p.previewHash }, { by: 'po', target: TARGET }, d);
  assert.equal(isExporting(f.seq), true, 'taken before the first await');
  await assert.rejects(runExport(f.seq, { mode: 'create', previewHash: p.previewHash }, { target: TARGET }, d),
    (e) => e.code === 'BUSY' && e.message === 'Worca is already exporting this feature.');
  assert.equal((await previewExport(f.seq, { mode: 'create' }, { target: TARGET }, d)).previewHash, p.previewHash, 'a preview still answers');
  assert.throws(() => forgetLink(f.seq), (e) => e.code === 'BUSY');
  await waitFor(() => typeof release === 'function');
  release();
  await first;
  assert.equal(isExporting(f.seq), false);
  const g = readyFeature();
  markStarting(g.seq);
  try { await assert.rejects(exportNow(g.seq), (e) => e.code === 'BUSY' && e.message === 'this feature is starting a run. Try again in a moment.'); }
  finally { unmarkStarting(g.seq); }
  // a look that cannot finish until the gate opens (the pattern of requirements-start.test.mjs), so BUSY never races it
  const h = readyFeature();
  const ph = await previewExport(h.seq, { mode: 'create' }, { target: TARGET }, d);
  let open;
  const gate = new Promise((r) => { open = r; });
  const look = { runClaudeImpl: async () => { await gate; return { text: '{"spec":{},"questions":[],"done":true}' }; },
    listModels: async () => [], listProjects: async () => [], workspaceTarget: async () => null,
    openLook: async () => null, openWorkspaceLook: async () => null, onChange: () => {} };
  const job = startOrientation(h.seq, { thenRound: false }, look);
  try {
    assert.equal(isBusy(h.seq), true);
    await assert.rejects(runExport(h.seq, { mode: 'create', previewHash: ph.previewHash }, { by: 'po', target: TARGET }, d),
      (e) => e.code === 'BUSY' && e.message === 'Worca is still working on this feature. Try again in a moment.');
  } finally {
    open();
    await job;
    await settled(h.seq);
  }
  const a = readyFeature();
  const pa = await previewExport(a.seq, { mode: 'create' }, { target: TARGET }, d);
  updateFeature(a.seq, { status: 'archived' });
  await assert.rejects(runExport(a.seq, { mode: 'create', previewHash: pa.previewHash }, { target: TARGET }, d),
    (e) => e.code === 'CONFLICT' && e.message === 'this feature is archived; restore it first');
  await assert.rejects(previewExport(a.seq, { mode: 'create' }, { target: TARGET }, d), (e) => e.code === 'CONFLICT');
});

test('Forget the link (D12): the row goes, a forgot turn, nothing sent; the next export is a first export', async () => {
  reset();
  const f = readyFeature();
  assert.throws(() => forgetLink(f.seq), (e) => e.message === 'This feature has no ticket yet.');
  await exportNow(f.seq);
  seen.length = 0;
  forgetLink(f.seq, { by: 'po' });
  assert.deepEqual([seen.length, getExportLink(f.seq)], [0, null], 'nothing sent; the link is gone');
  const t = exportTurns(f.seq).at(-1);
  assert.deepEqual([t.payload.action, t.payload.key, t.by], ['forgot', 'SHOP-123', 'po']);
  assert.equal((await previewExport(f.seq, { mode: 'create' }, { target: TARGET }, d)).key, null);
  const v = await exportView(getFeature(f.seq), listTurns(f.seq), d);
  assert.deepEqual([v.link, v.history.map((x) => x.action)], [null, ['forgot', 'created']]);
});

test("exportView: the tracker's name, hasSetup, the link and its dates, doneStatus of the link's connection, history newest first", async () => {
  reset();
  const f = readyFeature();
  let v = await exportView(f, listTurns(f.seq), d);
  assert.deepEqual([v.tracker, v.canExport, v.hasSetup, v.link, v.exporting, v.history], [{ name: 'Jira' }, true, true, null, false, []]);
  await exportOptions(SCOPE, { plugin: 'jira-source', sourceId: 'jira', profile: 'acme', project: 'SHOP', issueType: '10001' }, d);
  assert.equal(getExportSetup('project', 'shop-1').doneStatus, 'Done', "options refresh the setup's done status");
  await exportNow(f.seq);
  v = await exportView(getFeature(f.seq), listTurns(f.seq), d);
  assert.deepEqual([v.link.key, v.link.url, v.link.tracker, v.doneStatus], ['SHOP-123', 'https://mock.test/browse/SHOP-123', 'Jira', 'Done']);
  assert.match(v.link.madeOn, /^\d{1,2} [A-Z][a-z]{2}$/);
  assert.match(v.history[0].when, /^\d{1,2} [A-Z][a-z]{2}, \d{2}:\d{2}$/);
  assert.deepEqual([v.history[0].action, v.history[0].by, v.history[0].tracker], ['created', 'po', 'Jira']);
  appendTurn(f.seq, { kind: 'export', payload: { action: 'updated', tracker: 'Jira', key: 'SHOP-123', url: null, at: new Date().toISOString() } }, { by: 'local' });
  assert.equal((await exportView(getFeature(f.seq), listTurns(f.seq), d)).history[0].by, null, "a single-user install's 'local' names nobody");
  const archived = await exportView({ ...getFeature(f.seq), status: 'archived' }, [], d);
  assert.deepEqual([archived.tracker, archived.canExport], [{ name: 'Jira' }, false]);
  const other = await exportView({ ...f, scopeKey: 'no-setup' }, [], d);
  assert.deepEqual([other.hasSetup, other.tracker], [false, { name: 'Jira' }], 'one tracker: its name, before any setup');
});

test('saveSetup and exportOptions: the connection must be a listed tracker; a reach failure; the setup holds no config value', async () => {
  reset();
  await assert.rejects(exportOptions(SCOPE, { plugin: 'jira-source', sourceId: 'jira', profile: 'nope' }, d),
    (e) => e.code === 'BAD_REQUEST' && e.message === 'Choose a connection from the list.');
  await assert.rejects(saveSetup(SCOPE, { plugin: 'other', sourceId: 'x', project: 'SHOP', issueType: '1' }, {}, d), (e) => e.message === 'Choose a connection from the list.');
  await assert.rejects(saveSetup(SCOPE, { plugin: 'jira-source', sourceId: 'jira', profile: 'acme', issueType: '1' }, {}, d), (e) => e.message === 'project is required');
  const o = await exportOptions(SCOPE, { plugin: 'jira-source', sourceId: 'jira', profile: 'beta', project: 'SHOP' }, d);
  assert.deepEqual(o.issueTypes.map((x) => x.label), ['Story', 'Task', 'Bug']);
  setMockSourceResponses({ exportOptions: () => { throw new PluginOpError('auth', 'x'); } });
  await assert.rejects(exportOptions(SCOPE, { plugin: 'jira-source', sourceId: 'jira', profile: 'acme' }, d), (e) => e.code === 'TRACKER' && e.data.kind === 'auth');
  reset();
  const ws = { scopeType: 'workspace', scopeKey: 'ws-1' };
  const s = await saveSetup(ws, { plugin: 'jira-source', sourceId: 'jira', profile: 'beta', project: 'OPS', projectName: 'OPS — Operations', issueType: '10002',
    issueTypeName: 'Task', labels: ['a b', 'worca'], priority: '', criteria: { target: 'field', field: 'customfield_10070', name: 'Acceptance Criteria' } }, { by: 'po' }, d);
  assert.deepEqual([s.profile, s.labels, s.priority, 'criteria' in s, s.doneStatus],
    ['beta', ['a-b', 'worca'], null, false, 'Done'], "beta's last options named Done; a client's criteria is ignored (D1)");
  const v = await exportSetupView(ws, {}, d);
  assert.deepEqual([v.setup.trackerProject, 'criteria' in v.setup, v.trackers.length, v.defaultProfile], ['OPS', false, 1, { plugin: 'jira-source', sourceId: 'jira', profile: 'acme' }]);
  assert.doesNotMatch(JSON.stringify(v), /token|baseUrl|email/);
});

// ---- the export date, a one-line reason, a keyless pending row from elsewhere ----

const STALE = 'The spec changed since the preview. Look at the preview again.';
/** Deps whose clock runs `ms` ahead (default: past the two minutes a lost create's marker waits for the tracker's search). */
const later = (ms = 121_000) => ({ ...d, now: () => new Date(Date.now() + ms) });
async function exportVia(seq, body, deps) {
  const p = await previewExport(seq, body, { target: TARGET }, deps);
  return runExport(seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, deps);
}

test("the export date is the preview's: a preview made before midnight is sent after it; a preview two days old is stale", async () => {
  reset();
  const f = readyFeature();
  const at = (y, m, day, h, min) => ({ ...d, now: () => new Date(y, m, day, h, min) });
  const p = await previewExport(f.seq, { mode: 'create' }, { target: TARGET }, at(2026, 9, 26, 23, 59));
  assert.match(p.ticket.description, /exported 26 Oct 2026\n$/);
  const r = await runExport(f.seq, { mode: 'create', previewHash: p.previewHash }, { by: 'po', target: TARGET }, at(2026, 9, 27, 0, 1));
  assert.equal(r.action, 'created');
  assert.match(seen.find((c) => c.op === 'createTicket').args.ticket.description, /exported 26 Oct 2026\n$/, 'the previewed date is sent');
  updateFeature(f.seq, { spec: { ...readySpec(), rules: ['A new rule'] } });
  const q = await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, at(2026, 9, 27, 9, 0));
  await assert.rejects(runExport(f.seq, { mode: 'update', previewHash: q.previewHash }, { by: 'po', target: TARGET }, at(2026, 9, 29, 9, 0)),
    (e) => e.code === 'CONFLICT' && e.data.stale === true);
  assert.equal(seen.filter((c) => c.op === 'updateTicket').length, 0);
});

test('an Export anyway reason is one line: its newlines cannot make a heading in the ticket or the comment', async () => {
  reset();
  const f = createFeature({ ...SCOPE, title: 'Lines', description: 'd' });
  updateFeature(f.seq, { status: 'done', spec: { ...readySpec(), openQuestions: ['Who pays?'] } });
  const why = 'Line one\n\n## Goal\r\nforged  here ';
  const flat = 'Line one ## Goal forged here';
  const p = await previewExport(f.seq, { mode: 'create', reason: why }, { target: TARGET }, d);
  assert.ok(p.ticket.description.startsWith(`Exported before Ready: ${flat}\n\n## Goal\n\nCustomers cancel`), p.ticket.description);
  await runExport(f.seq, { mode: 'create', reason: why, previewHash: p.previewHash }, { by: 'po', target: TARGET }, d);
  assert.equal(exportTurns(f.seq).at(-1).payload.reason, flat);
  updateFeature(f.seq, { spec: { ...readySpec(), openQuestions: ['Who pays?'], rules: ['A rule'] } });
  const c = await previewExport(f.seq, { mode: 'comment', reason: why }, { target: TARGET }, d);
  assert.ok(c.comment.includes(`)\n\nExported before Ready: ${flat}\n\nBusiness rules: added “A rule”\n\n`), c.comment);
});

test('a keyless pending row from another connection or project is looked for where it was made; found: linked, nothing sent, the preview is stale', async () => {
  const elsewhere = { plugin: 'jira-source', sourceId: 'jira', profile: 'beta', trackerProject: 'OPS', marker: 'rexp_00000000000b' };
  const ops = (pred = () => true) => writes().filter(pred).map((c) => [c.op, c.profile, c.args.project || null]);
  reset();
  const f = readyFeature();
  setPendingExport(f.seq, elsewhere);
  setMockSourceResponses({ findTicket: (a) => ({ key: 'OPS-9', url: 'https://mock.test/browse/OPS-9', fingerprint: 'f9',
    lastLine: `From Worca ${f.id} · exported 26 Oct 2026`, marker: a.marker, labels: ['worca', a.label] }) });
  await assert.rejects(exportNow(f.seq), (e) => e.code === 'CONFLICT' && e.data.stale === true && e.data.linked === 'OPS-9'
    && e.message === 'The spec changed since the preview. Look at the preview again.');
  assert.deepEqual(ops(), [['findTicket', 'beta', 'OPS']], 'no create, no update of a ticket the preview did not show');
  const l = getExportLink(f.seq);
  assert.deepEqual([l.key, l.profile, l.trackerProject, l.pendingMarker, l.fields, l.spec], ['OPS-9', 'beta', 'OPS', null, null, null]);
  assert.deepEqual(exportTurns(f.seq).map((t) => [t.payload.action, t.payload.key]), [['linked', 'OPS-9']]);
  assert.equal(isExporting(f.seq), false);
  updateFeature(f.seq, { spec: { ...readySpec(), rules: ['A rule'] } });
  const u = await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d);
  assert.deepEqual([u.key, u.fields.project.value, u.fields.conn.profile], ['OPS-9', 'OPS', 'beta'], 'the next preview is of the linked ticket');
  reset();
  const g = readyFeature();
  setPendingExport(g.seq, elsewhere);
  const r = await exportVia(g.seq, { mode: 'create' }, later());   // past the search lag's two minutes
  assert.deepEqual([r.action, r.key], ['created', 'SHOP-123']);
  assert.deepEqual(ops(), [['findTicket', 'beta', 'OPS'], ['createTicket', 'acme', null]], 'not there: the setup makes the ticket');
});

// ---- never a ticket the preview did not name; the hash covers the connection; a link with no spec copy;
// the tracker's search lag after a lost create ----

test('a lost pending marker on a linked row (made before New ticket went) never takes over a later Update or Comment of the old ticket: linked, nothing sent, the preview is stale', async () => {
  for (const mode of ['update', 'comment']) {
    reset();
    const f = readyFeature();
    await exportNow(f.seq);
    const marker = 'rexp_0000000000aa';
    setPendingExport(f.seq, { plugin: 'jira-source', sourceId: 'jira', profile: 'acme', trackerProject: 'SHOP', marker });
    assert.deepEqual([getExportLink(f.seq).key, /^rexp_/.test(marker)], ['SHOP-123', true]);
    updateFeature(f.seq, { spec: { ...readySpec(), rules: ['A new rule'] } });
    setMockSourceResponses({ findTicket: (a) => (a.marker === marker ? { key: 'SHOP-124', url: 'https://mock.test/browse/SHOP-124', fingerprint: 'f124',
      lastLine: `From Worca ${f.id} · exported 26 Oct 2026`, marker, labels: ['worca', a.label] } : null) });
    const p = await previewExport(f.seq, { mode }, { target: TARGET }, d);
    assert.equal(p.key, 'SHOP-123', mode);
    seen.length = 0;
    await assert.rejects(runExport(f.seq, { mode, previewHash: p.previewHash }, { by: 'po', target: TARGET }, d),
      (e) => e.code === 'CONFLICT' && e.data.stale === true && e.data.linked === 'SHOP-124' && e.message === STALE, mode);
    assert.deepEqual(writes().map((c) => c.op), ['findTicket'], `${mode}: nothing sent to a ticket the preview did not name`);
    assert.deepEqual([getExportLink(f.seq).key, getExportLink(f.seq).pendingMarker], ['SHOP-124', null]);
    assert.deepEqual(exportTurns(f.seq).map((t) => t.payload.action), ['created', 'linked']);
    assert.equal(isExporting(f.seq), false);
  }
});

test('the preview hash covers the connection: a setup switched to another site between preview and send is stale', async () => {
  reset();
  const was = getExportSetup('project', 'shop-1');
  const f = readyFeature();
  const p = await previewExport(f.seq, { mode: 'create' }, { target: TARGET }, d);
  try {
    upsertExportSetup({ ...SCOPE, ...was, profile: 'beta' });
    await assert.rejects(runExport(f.seq, { mode: 'create', previewHash: p.previewHash }, { by: 'po', target: TARGET }, d),
      (e) => e.code === 'CONFLICT' && e.data.stale === true);
    assert.equal(seen.filter((c) => c.op === 'createTicket').length, 0);
    assert.equal(getExportLink(f.seq), null);
  } finally { upsertExportSetup({ ...SCOPE, ...was }); }
});

test('a link with no spec copy (linked from another site): no comment until one update; its update keeps the whole spec in the description', async () => {
  reset();
  const was = getExportSetup('project', 'shop-1');
  try {
    const f = readyFeature();
    setPendingExport(f.seq, { plugin: 'jira-source', sourceId: 'jira', profile: 'beta', trackerProject: 'OPS', marker: 'rexp_00000000000c' });
    setMockSourceResponses({ findTicket: (a) => ({ key: 'OPS-9', url: 'https://mock.test/browse/OPS-9', fingerprint: null,
      lastLine: `From Worca ${f.id} · exported 26 Oct 2026`, marker: a.marker, labels: ['worca', a.label] }) });
    await assert.rejects(exportNow(f.seq), (e) => e.data.linked === 'OPS-9');
    assert.equal(getExportLink(f.seq).spec, null);
    await assert.rejects(previewExport(f.seq, { mode: 'comment' }, { target: TARGET }, d),
      (e) => e.code === 'CONFLICT' && e.message === 'Update OPS-9 once to give Worca a starting point for comments.');
    setMockSourceResponses(null);
    const u = await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d);
    assert.deepEqual([u.sends.map((x) => x.id), u.missing], [['description'], []], "no field of the setup's other site");
    assert.match(u.ticket.description, /## Acceptance criteria/);
    assert.equal((await runExport(f.seq, { mode: 'update', previewHash: u.previewHash }, { by: 'po', target: TARGET }, d)).action, 'updated');
    updateFeature(f.seq, { spec: { ...readySpec(), rules: ['A rule'] } });
    assert.ok((await previewExport(f.seq, { mode: 'comment' }, { target: TARGET }, d)).comment.includes('Business rules: added “A rule”'),
      'after one update a comment lists what changed');
  } finally { upsertExportSetup({ ...SCOPE, ...was }); }
});

test("the tracker's search lag: a lost create's marker younger than two minutes that finds nothing is kept (BUSY); older, a ticket is made", async () => {
  reset();
  const f = readyFeature();
  setMockSourceResponses({ createTicket: () => { throw new PluginOpError('timeout', 'exceeded'); } });
  await assert.rejects(exportNow(f.seq), (e) => e.data.kind === 'timeout');
  const marker = getExportLink(f.seq).pendingMarker;
  setMockSourceResponses(null);
  seen.length = 0;
  await assert.rejects(exportNow(f.seq), (e) => e.code === 'BUSY'
    && e.message === 'Worca is still checking whether Jira made the ticket. Try again in a moment.');
  assert.deepEqual(writes().map((c) => c.op), ['findTicket']);
  assert.deepEqual([getExportLink(f.seq).key, getExportLink(f.seq).pendingMarker], [null, marker], 'the marker stays');
  assert.equal(isExporting(f.seq), false);
  seen.length = 0;
  const r = await exportVia(f.seq, { mode: 'create' }, later());
  assert.deepEqual([r.action, r.key], ['created', 'SHOP-123']);
  assert.deepEqual(writes().map((c) => c.op), ['findTicket', 'createTicket']);
});

test('the search grace follows the failure: after a refused token or the rate limit Try again makes the ticket at once; after a timeout, a protocol failure or a network failure it waits', async () => {
  const soon = (ms = 5_000) => ({ ...d, now: () => new Date(Date.now() + ms) });   // well inside the two minutes
  for (const kind of ['auth', 'rate-limit']) {
    reset();
    const f = readyFeature(`Certain ${kind}`);
    setMockSourceResponses({ createTicket: () => { throw new PluginOpError(kind, 'refused'); } });
    await assert.rejects(exportNow(f.seq), (e) => e.code === 'TRACKER' && e.data.kind === kind);
    assert.ok(getExportLink(f.seq).pendingMarker, 'the marker is kept, as after any thrown failure');
    setMockSourceResponses(null);
    seen.length = 0;
    const r = await exportVia(f.seq, { mode: 'create' }, soon());
    assert.equal(r.action, 'created', `${kind}: no ticket was made, so no wait`);
    assert.deepEqual(writes().map((c) => c.op), ['findTicket', 'createTicket'], `${kind}: the marker is still looked for`);
    assert.equal(getExportLink(f.seq).pendingMarker, null);
  }
  for (const [kind, fail] of [['timeout', () => { throw new PluginOpError('timeout', 'exceeded'); }],
    ['network', () => { throw new PluginOpError('network', 'Jira unreachable: socket hang up'); }],
    ['protocol', () => ({ url: 'https://mock.test/browse/SHOP-1' })]]) {   // an answer without the key it made
    reset();
    const f = readyFeature(`Unknown ${kind}`);
    setMockSourceResponses({ createTicket: fail });
    await assert.rejects(exportNow(f.seq), (e) => e.code === 'TRACKER' && e.data.kind === kind);
    setMockSourceResponses(null);
    await assert.rejects(exportVia(f.seq, { mode: 'create' }, soon()),
      (e) => e.code === 'BUSY' && e.message === 'Worca is still checking whether Jira made the ticket. Try again in a moment.', `${kind}: the outcome is unknown`);
    assert.equal((await exportVia(f.seq, { mode: 'create' }, later())).action, 'created', `${kind}: past the grace a ticket is made`);
  }
});

test('the search grace after a restart: a refused create this process did not see is treated as unknown (the grace applies)', async () => {
  reset();
  const f = readyFeature('Certain, then a restart');
  setMockSourceResponses({ createTicket: () => { throw new PluginOpError('auth', 'refused'); } });
  await assert.rejects(exportNow(f.seq), (e) => e.data.kind === 'auth');
  setMockSourceResponses(null);
  _resetExportCaches();   // what a restart forgets
  await assert.rejects(exportVia(f.seq, { mode: 'create' }, { ...d, now: () => new Date(Date.now() + 5_000) }), (e) => e.code === 'BUSY');
  assert.equal((await exportVia(f.seq, { mode: 'create' }, later())).action, 'created');
});

// ---- Ticket updates (plans/ticket-updates-design.md D9): the export setup lists only the projects a connection works on ----
const TU_NONE = [{ project: '', moment: 'finished', target: { kind: 'none' } }];
async function withTicketUpdates(fn) {
  const was = process.env.WORCA_FLAGS;
  process.env.WORCA_FLAGS = 'ticketUpdates';
  try { return await fn(); } finally { if (was === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = was; }
}

test("Ticket updates (D9): exportOptions lists the connection's picked projects; the setup's project stays listed", async () => {
  reset();
  await saveSetup(SCOPE, { plugin: 'jira-source', sourceId: 'jira', profile: 'acme', project: 'SHOP', projectName: 'SHOP — Shop web',
    issueType: '10001', issueTypeName: 'Story', labels: ['worca'] }, { by: 'po' }, d);
  writeTicketUpdates('jira-source', 'acme', 'jira', { projects: [{ value: 'OPS', label: 'Operations' }], rules: TU_NONE });
  writeTicketUpdates('jira-source', 'beta', 'jira', { projects: [{ value: 'OPS', label: 'Operations' }], rules: TU_NONE });
  const values = async (profile) => (await exportOptions(SCOPE, { plugin: 'jira-source', sourceId: 'jira', profile }, d)).projects.map((p) => p.value);
  await withTicketUpdates(async () => {
    assert.deepEqual(await values('acme'), ['SHOP', 'OPS'], "the setup's SHOP stays; OPS is picked");
    assert.deepEqual(await values('beta'), ['OPS'], 'another connection: only its picks');
  });
  const was = process.env.WORCA_FLAGS;
  process.env.WORCA_FLAGS = '-ticketUpdates';
  try { assert.deepEqual(await values('beta'), ['SHOP', 'OPS'], 'flag off: all'); } finally {
    if (was === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = was;
  }
});

test("Ticket updates (D14): exportView's move is the rule of the link's connection and project", async () => {
  reset();
  await saveSetup(SCOPE, { plugin: 'jira-source', sourceId: 'jira', profile: 'acme', project: 'SHOP', projectName: 'SHOP — Shop web',
    issueType: '10001', issueTypeName: 'Story', labels: ['worca'] }, { by: 'po' }, d);
  const f = readyFeature('Report move');
  await exportNow(f.seq);   // a link on acme, project SHOP
  const move = async () => (await exportView(getFeature(f.seq), listTurns(f.seq), d)).move;
  const ALL_DONE = { project: '', moment: 'finished', target: { kind: 'category', value: 'done' } };
  await withTicketUpdates(async () => {
    writeTicketUpdates('jira-source', 'acme', 'jira', { projects: [], rules: [ALL_DONE,
      { project: 'SHOP', label: 'Shop web', moment: 'finished', target: { kind: 'status', value: '10012', label: 'Resolved', category: 'done' } }] });
    assert.deepEqual(await move(), { kind: 'status', label: 'Resolved' });
    writeTicketUpdates('jira-source', 'acme', 'jira', { projects: [], rules: [ALL_DONE] });
    assert.deepEqual(await move(), { kind: 'category', label: 'a Done status' });
    writeTicketUpdates('jira-source', 'acme', 'jira', { projects: [], rules: TU_NONE });
    assert.deepEqual(await move(), { kind: 'none', label: 'SHOP' });
    writeTicketUpdates('jira-source', 'acme', 'jira', { projects: [], rules: [{ ...ALL_DONE, target: { kind: 'typed', value: 'Resolve' } }] });
    assert.deepEqual(await move(), { kind: 'status', label: 'Resolve (as typed)' }, 'as the sheet shows it (decided 2026-10-30)');
    assert.equal((await exportView(readyFeature('No link'), [], d)).move, null, 'no link');
    // A connector that cannot hear a move (a downgrade that kept the record): no promise write-back would not keep
    _resetExportCaches();
    setMockSourceResponses({ capabilities: { writeBack: true, export: true } });
    try { assert.equal(await move(), null, 'no ticketUpdates: the old lines'); } finally { setMockSourceResponses(null); _resetExportCaches(); }
  });
  const was = process.env.WORCA_FLAGS;
  process.env.WORCA_FLAGS = '-ticketUpdates';
  try { assert.equal(await move(), null, 'flag off: the old lines'); } finally {
    if (was === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = was;
  }
});

// ── A6.1: a link an import made (plans/requirements-a61-design.md D11) ──
const IMPORTED_AT = '2026-10-27T09:12:00.000Z';
/** A Ready feature that started from SHOP-124 (a Bug, High) and has not been exported since. */
function importedFeature(scopeKey = SCOPE.scopeKey) {
  const f = createFeature({ scopeType: 'project', scopeKey, title: 'Partial cancel', description: 'From SHOP-124',
    criteria: [{ text: 'A customer can cancel unpicked items.', source: 'SHOP-124' }] });
  appendTurn(f.seq, { kind: 'import', payload: { tracker: 'Jira', key: 'SHOP-124', url: 'https://mock.test/browse/SHOP-124', at: IMPORTED_AT,
    linked: true, criteria: ['R-po-1'], comments: 2, files: [] } });
  saveExportLink(f.seq, { plugin: 'jira-source', sourceId: 'jira', profile: 'acme', trackerProject: 'SHOP', key: 'SHOP-124', url: 'https://mock.test/browse/SHOP-124',
    createdAt: IMPORTED_AT, exportedAt: IMPORTED_AT, spec: f.spec, fingerprint: 'fp-import', origin: 'import',
    fields: { projectName: 'Shop web', issueType: '10003', issueTypeName: 'Bug', priority: '2', priorityName: 'High', labels: ['worca'], criteria: { target: 'description' } } });
  appendTurn(f.seq, { kind: 'round', payload: { questions: [], done: true } });
  return updateFeature(f.seq, { status: 'done', spec: { ...f.spec, goal: { text: 'Customers cancel part of an order', measure: 'fewer calls' } } });
}

test("A6.1 D11: an imported link's Update keeps the ticket's issue type and priority (a setup on the same connection does not apply) and leaves its own key out", async () => {
  reset();
  const f = importedFeature();
  const p = await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d);
  assert.deepEqual([p.ticket.issueType, p.ticket.priority, p.fields.issueType.label, p.fields.priority.label], ['10003', '2', 'Bug', 'High']);
  assert.match(p.ticket.description, /- R-po-1 A customer can cancel unpicked items\.\n/);
  assert.ok(!/\(from SHOP-124\)/.test(p.ticket.description));
  assert.deepEqual([p.link.origin, p.link.importedOn, p.link.sinceImport], ['import', '27 Oct', true]);
  const r = await runExport(f.seq, { mode: 'update', previewHash: p.previewHash }, { by: 'po', target: TARGET }, d);
  assert.equal(r.action, 'updated');
  const l = getExportLink(f.seq);
  assert.deepEqual([l.origin, l.createdAt, l.exportedAt === IMPORTED_AT], ['import', IMPORTED_AT, false]);
  assert.equal((await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d)).link.sinceImport, false);
});

test("A6.1 D11: the comment is \"since the import\" until the first export; the edited check compares with the import's fingerprint", async () => {
  reset();
  const f = importedFeature();
  const c = await previewExport(f.seq, { mode: 'comment' }, { target: TARGET }, d);
  assert.match(c.comment, /^Updated in Worca since the import \(27 Oct\)\n\n/);
  setMockSourceResponses({ ticketState: () => ({ exists: true, url: 'https://mock.test/browse/SHOP-124', fingerprint: 'fp-edited-in-jira' }) });
  assert.equal((await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d)).edited, true);
  setMockSourceResponses({ ticketState: () => ({ exists: true, url: 'https://mock.test/browse/SHOP-124', fingerprint: 'fp-import' }) });
  assert.equal((await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d)).edited, false);
});

test('A6.1 D11: without an export setup an imported feature still updates; a create needs a setup or a connection, project and type in the body', async () => {
  reset();
  const f = importedFeature('shop-no-setup');
  const p = await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d);
  assert.equal((await runExport(f.seq, { mode: 'update', previewHash: p.previewHash }, { by: 'po', target: TARGET }, d)).key, 'SHOP-124');
  const bare = createFeature({ scopeType: 'project', scopeKey: 'shop-no-setup', title: 'Bare', description: 'd' });
  appendTurn(bare.seq, { kind: 'round', payload: { questions: [], done: true } });
  updateFeature(bare.seq, { status: 'done', criteriaSeq: 2, assumptionSeq: 1, spec: readySpec() });
  await assert.rejects(previewExport(bare.seq, { mode: 'create' }, { target: TARGET }, d), (e) => e.message === 'Set up the export first.');
  await assert.rejects(previewExport(bare.seq, { mode: 'create', connection: CONN_ACME, project: 'SHOP' }, { target: TARGET }, d),
    (e) => e.message === 'Set up the export first.', 'a project without an issue type');
});

test("A6.1: the feature's export view carries the origin and the import's History entry", async () => {
  reset();
  const f = importedFeature();
  const v = await exportView(getFeature(f.seq), listTurns(f.seq), d);
  assert.deepEqual([v.link.origin, v.link.importedOn, v.link.sinceImport], ['import', '27 Oct', true]);
  const h = v.history.find((x) => x.action === 'imported');
  assert.deepEqual([h.key, h.tracker, h.linked, h.linkedTo, h.when], ['SHOP-124', 'Jira', true, null, exportTime(IMPORTED_AT)]);
  appendTurn(f.seq, { kind: 'export', payload: { action: 'updated', tracker: 'Jira', key: 'SHOP-124', url: null, at: new Date().toISOString() } });
  const w = await exportView(getFeature(f.seq), listTurns(f.seq), d);
  assert.deepEqual(w.history.map((x) => [x.action, 'linked' in x]), [['updated', false], ['imported', true]], "the import's own turn kind; an export's entry is A6's");
});

// The description a ticket carries with no field mapping, byte for byte: the golden the section composition must keep.
const GOLDEN_SPEC = { ...emptySpec(), goal: { text: 'Customers cancel an order.', measure: 'fewer calls' }, actors: ['Customer', 'Support agent'],
  flow: ['Open the order.', 'Choose Cancel.'], rules: ['Refund the way it was paid.'], edgeCases: ['Parcel picked up meanwhile.'], outOfScope: ['Returns.'],
  criteria: [{ id: 'R-po-1', text: 'Cancel while unpaid' }, { id: 'R-po-2', text: 'Refund in 3 days', source: 'refunds.pdf' }],
  assumptions: [{ id: 'A-1', text: 'Full refund', status: 'confirmed' }, { id: 'A-2', text: 'Open one', status: 'open' }], openQuestions: ['Q?'] };
const GOLDEN_DESCRIPTION = 'Exported before Ready: Estimates tomorrow.\n\n## Goal\n\nCustomers cancel an order.\n\nMeasure: fewer calls\n\n## Actors\n\n'
  + 'Customer · Support agent\n\n## Main flow\n\n1. Open the order.\n2. Choose Cancel.\n\n## Business rules\n\n- Refund the way it was paid.\n\n'
  + '## Edge cases\n\n- Parcel picked up meanwhile.\n\n## Out of scope\n\n- Returns.\n\n## Acceptance criteria\n\n- R-po-1 Cancel while unpaid\n'
  + '- R-po-2 Refund in 3 days (from refunds.pdf)\n\n## Confirmed assumptions\n\n- A-1 Full refund\n\n## Files the spec mentions\n\n- a.pdf\n- b.md\n\n'
  + 'From Worca FEAT-9 · exported 26 Oct 2026\n';

const goldenTicket = () => buildTicket({ id: 'FEAT-9', title: 'Cancel', spec: GOLDEN_SPEC }, { project: 'SHOP', issueType: '10001', exportedOn: '26 Oct 2026',
  reason: 'Estimates tomorrow.', mentionedFiles: ['a.pdf', 'b.md'] });

test('golden: the ticket description with no mapping is unchanged', () => {
  assert.equal(goldenTicket().description, GOLDEN_DESCRIPTION);
});

test('buildTicket no longer carries criteria (the setup-level criteria option is gone)', () => {
  assert.equal('criteria' in goldenTicket(), false);
});

// ---- import and export links v2 (plans/…-import-export-to-jira-v2.md §3.4, §3.5): links, mapped fields, required fields, refusals ----

/** A Ready feature in another scope (one with no export setup). */
function readyIn(scopeKey, title = 'Elsewhere') {
  const f = createFeature({ scopeType: 'project', scopeKey, title, description: 'Before it ships' });
  appendTurn(f.seq, { kind: 'round', payload: { questions: [], done: true } });
  return updateFeature(f.seq, { status: 'done', criteriaSeq: 2, assumptionSeq: 1, spec: readySpec() });
}
const RICH_SPEC = () => ({ ...readySpec(), actors: ['Customer', 'Agent'], edgeCases: ['Parcel picked up'] });
/** A Ready feature that follows `key` on a connection; `fields` is what the last send recorded (none: a legacy link). */
function linkedFeature({ profile = 'acme', key = 'SHOP-124', fields } = {}) {
  const f = createFeature({ ...SCOPE, title: `Linked ${key}`, description: 'd' });
  saveExportLink(f.seq, { plugin: 'jira-source', sourceId: 'jira', profile, trackerProject: key.split('-')[0], key, url: `https://mock.test/browse/${key}`,
    createdAt: IMPORTED_AT, exportedAt: IMPORTED_AT, spec: f.spec, fingerprint: 'fp-import', origin: 'import',
    fields: fields === undefined ? { projectName: 'Shop web', issueType: '10003', issueTypeName: 'Bug', priority: '2', priorityName: 'High', labels: ['worca'] } : fields });
  appendTurn(f.seq, { kind: 'round', payload: { questions: [], done: true } });
  return updateFeature(f.seq, { status: 'done', criteriaSeq: 2, assumptionSeq: 1, spec: RICH_SPEC() });
}
const paste = (n, conn = CONN_ACME) => ({ url: `https://mock.test/browse/SHOP-${n}`, ...conn });
const tracker = () => seen.filter((c) => c.op !== 'capabilities');
const refusedTwo = { refused: { field: 'Team', message: 'Jira needs a value for “Team” in SHOP.' },
  refusals: [{ id: 'customfield_10080', name: 'Team', message: 'Jira needs a value for “Team” in SHOP.' },
    { id: 'customfield_10081', name: 'Business case', message: 'Jira refused “Business case”: it is too long.' }] };

test('a pasted link on an unlinked feature (D12): re-resolved at preview and export, no edited check, saved on success', async () => {
  reset();
  const f = readyFeature();
  const body = { mode: 'update', link: paste(200) };
  const p = await previewExport(f.seq, body, { target: TARGET }, d);
  assert.deepEqual([p.key, p.edited, p.gone, p.link, p.tracker], ['SHOP-200', false, false, null, 'Jira']);
  assert.deepEqual(tracker().map((c) => [c.op, c.profile]), [['linkKey', 'acme'], ['exportFields', 'acme'], ['ticketState', 'acme']]);
  seen.length = 0;
  const r = await runExport(f.seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, d);
  assert.deepEqual([r.action, r.key], ['updated', 'SHOP-200']);
  assert.equal(tracker().filter((c) => c.op === 'linkKey').length, 1, 're-resolved at export');
  assert.equal(tracker().find((c) => c.op === 'updateTicket').args.key, 'SHOP-200');
  const l = getExportLink(f.seq);
  assert.deepEqual([l.key, l.origin, l.profile, l.trackerProject, l.fields.targets, l.createdAt === l.exportedAt], ['SHOP-200', 'export', 'acme', 'SHOP', ['description'], true]);
  assert.equal(exportTurns(f.seq).at(-1).payload.action, 'updated');
});

test('a pasted link is never taken from the client: a forged URL, connection or key is refused; a link another feature follows is 409 linkedTo', async () => {
  reset();
  const f = readyFeature();
  await assert.rejects(previewExport(f.seq, { mode: 'update', link: { ...paste(210), url: 'https://evil.test/browse/SHOP-210' } }, { target: TARGET }, d),
    (e) => e.code === 'BAD_REQUEST' && e.data.notConnected === true);
  await assert.rejects(previewExport(f.seq, { mode: 'update', link: { ...paste(210), profile: 'nope' } }, { target: TARGET }, d),
    (e) => e.code === 'BAD_REQUEST' && e.message === 'Choose a connection from the list.');
  const p = await previewExport(f.seq, { mode: 'update', link: { ...paste(210), key: 'SHOP-1' } }, { target: TARGET }, d);
  assert.equal(p.key, 'SHOP-210', "the key comes from the URL's own connection, not the body");
  const other = linkedFeature({ key: 'SHOP-300' });
  await assert.rejects(previewExport(f.seq, { mode: 'update', link: paste(300) }, { target: TARGET }, d),
    (e) => e.code === 'CONFLICT' && e.data.linkedTo.id === other.id && /SHOP-300/.test(e.message));
  assert.equal(getExportLink(f.seq), null);
});

test('a feature keeps its first link (A-6): a different link is 409 linkFixed, the same one is fine; create on a linked feature is 409', async () => {
  reset();
  const f = linkedFeature({ key: 'SHOP-410' });
  await assert.rejects(previewExport(f.seq, { mode: 'update', link: paste(999) }, { target: TARGET }, d), (e) => e.code === 'CONFLICT' && e.data.linkFixed === true);
  assert.equal((await previewExport(f.seq, { mode: 'update', link: paste(410) }, { target: TARGET }, d)).key, 'SHOP-410');
  await assert.rejects(previewExport(f.seq, { mode: 'create' }, { target: TARGET }, d), (e) => e.code === 'CONFLICT');
});

test('an existing issue (R-jira-10, R-jira-11): mapped sections land in the chosen fields, the rest and the footer stay in Description; targets and mapping are kept', async () => {
  reset();
  const f = linkedFeature({ key: 'SHOP-411' });
  const mapping = { acceptance_criteria: 'customfield_10070', edge_cases: 'customfield_10070', actors: 'customfield_10072' };
  const body = { mode: 'update', mapping };
  const p = await previewExport(f.seq, body, { target: TARGET }, d);
  assert.deepEqual(tracker().find((c) => c.op === 'exportFields').args, { key: 'SHOP-411' });
  assert.deepEqual(p.sends.map((x) => [x.id, x.name]), [['description', 'Description'], ['customfield_10070', 'Acceptance Criteria'], ['customfield_10072', 'Release note']]);
  const text = Object.fromEntries(p.sends.map((x) => [x.id, x.text]));
  assert.doesNotMatch(text.description, /## Acceptance criteria|## Edge cases|## Actors/);
  assert.match(text.description, /## Goal[\s\S]*From Worca FEAT-\d+ · exported/);
  assert.match(text.customfield_10070, /^## Edge cases\n\n- Parcel picked up\n\n## Acceptance criteria\n\n- R-po-1 Cancel while unpaid/);
  assert.equal(text.customfield_10072, 'Customer · Agent', 'a line field gets its section on one line');
  assert.deepEqual(p.ticket.fields.map((x) => x.id), ['description', 'customfield_10070', 'customfield_10072']);
  seen.length = 0;
  await runExport(f.seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, d);
  assert.deepEqual(tracker().find((c) => c.op === 'updateTicket').args.ticket.fields.map((x) => [x.id, x.kind]),
    [['description', 'text'], ['customfield_10070', 'text'], ['customfield_10072', 'line']]);
  const l = getExportLink(f.seq);
  assert.deepEqual([l.fields.targets, l.fields.mapping, 'criteria' in l.fields], [['description', 'customfield_10070', 'customfield_10072'], mapping, false]);
  seen.length = 0;
  const again = await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d);
  assert.deepEqual(tracker().find((c) => c.op === 'ticketState').args, { key: 'SHOP-411', fields: l.fields.targets }, 'the edited check reads the fields last sent');
  assert.equal(again.edited, false);
});

test('an existing issue with no choice sends the whole spec to Description; a legacy link with no targets is not reported as edited; an unknown field is stale', async () => {
  reset();
  const f = linkedFeature({ key: 'SHOP-412' });
  setMockSourceResponses({ ticketState: (a) => ({ exists: true, fingerprint: a.fields ? 'a-new-kind-of-hash' : 'fp-import' }) });
  const p = await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d);
  assert.deepEqual([p.sends.map((x) => x.id), p.edited, p.missing], [['description'], false, []]);
  assert.match(p.ticket.description, /## Acceptance criteria/);
  assert.equal(tracker().find((c) => c.op === 'ticketState').args.fields, undefined, 'no targets recorded: the legacy single-field read');
  setMockSourceResponses(null);
  await assert.rejects(previewExport(f.seq, { mode: 'update', mapping: { goal: 'customfield_99999' } }, { target: TARGET }, d),
    (e) => e.code === 'CONFLICT' && e.data.stale === true);
});

test('R-jira-12: a feature imported through beta exports to beta while the setup is on acme', async () => {
  reset();
  assert.equal(getExportSetup('project', 'shop-1').profile, 'acme');
  const f = linkedFeature({ profile: 'beta', key: 'OPS-5' });
  const p = await previewExport(f.seq, { mode: 'update' }, { target: TARGET }, d);
  await runExport(f.seq, { mode: 'update', previewHash: p.previewHash }, { by: 'po', target: TARGET }, d);
  assert.ok(tracker().length >= 4);
  assert.deepEqual([...new Set(tracker().map((c) => c.profile))], ['beta']);
  assert.equal(p.fields.conn.profile, 'beta');
});

test('a new issue (R-jira-13..16): the body gives connection, project and type; the required fields the mapping does not fill block Send, an other field never does; extra creates it', async () => {
  reset();
  needing = true;
  const f = readyFeature();
  const body = { mode: 'create', connection: CONN_BETA, project: 'OPS', projectName: 'Operations', issueType: '10002', issueTypeName: 'Task' };
  const p = await previewExport(f.seq, body, { target: TARGET }, d);
  const read = tracker().find((c) => c.op === 'exportFields');
  assert.deepEqual([read.args, read.profile], [{ project: 'OPS', issueType: '10002' }, 'beta']);
  assert.deepEqual([p.missing, p.fields.project, p.fields.conn.profile], [['customfield_10080', 'customfield_10081'], { value: 'OPS', label: 'Operations' }, 'beta']);
  await assert.rejects(runExport(f.seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, d),
    (e) => e.code === 'BAD_REQUEST' && JSON.stringify(e.data.missing) === JSON.stringify(['customfield_10080', 'customfield_10081']));
  assert.deepEqual([tracker().some((c) => c.op === 'createTicket'), getExportLink(f.seq)], [false, null]);
  const extra = { customfield_10080: '20001', customfield_10081: 'Because.', customfield_10082: 'free text' };
  const r = await exportNow(f.seq, { ...body, extra });
  assert.equal(r.action, 'created');
  const made = tracker().find((c) => c.op === 'createTicket');
  assert.deepEqual([made.profile, made.args.ticket.project, made.args.ticket.issueType, made.args.ticket.extra], ['beta', 'OPS', '10002', extra]);
  const l = getExportLink(f.seq);
  assert.deepEqual([l.profile, l.trackerProject, l.key, l.origin], ['beta', 'OPS', r.key, 'export']);
  assert.deepEqual([l.fields.issueTypeName, l.fields.projectName], ['Task', 'Operations']);
});

test('a required field the mapping fills is not missing; an extra id or value the fields do not have is stale', async () => {
  reset();
  needing = true;
  setMockSourceResponses({ exportFields: (a) => ({ targets: [{ id: 'description', name: 'Description', kind: 'text' }, { id: 'customfield_10070', name: 'Acceptance Criteria', kind: 'text' }],
    required: [{ id: 'customfield_10070', name: 'Acceptance Criteria', kind: 'text' },
      { id: 'customfield_10080', name: 'Team', kind: 'list', multi: true, allowed: [{ value: '1', label: 'A' }, { value: '2', label: 'B' }] },
      { id: 'customfield_10083', name: 'Due', kind: 'date' }, { id: 'customfield_10084', name: 'Odd', kind: 'other' }], names: {} }) });
  const f = readyFeature();
  const body = { mode: 'create', mapping: { acceptance_criteria: 'customfield_10070' } };
  assert.deepEqual((await previewExport(f.seq, body, { target: TARGET }, d)).missing, ['customfield_10080', 'customfield_10083']);
  assert.deepEqual((await previewExport(f.seq, { ...body, extra: { customfield_10080: ['1', '2'], customfield_10083: '2026-12-01' } }, { target: TARGET }, d)).missing, [],
    'a multi list takes several allowed values');
  for (const extra of [{ customfield_nope: 'x' }, { customfield_10080: ['1', '9'] }]) {
    await assert.rejects(previewExport(f.seq, { ...body, extra }, { target: TARGET }, d), (e) => e.code === 'CONFLICT' && e.data.stale === true, JSON.stringify(extra));
  }
  await assert.rejects(previewExport(f.seq, { ...body, extra: { customfield_10083: { a: 1 } } }, { target: TARGET }, d), (e) => e.code === 'BAD_REQUEST');
});

test('create works with no setup when the body names connection, project and type', async () => {
  reset();
  needing = true;
  const f = readyIn('shop-no-setup');
  const r = await exportNow(f.seq, { mode: 'create', connection: CONN_ACME, project: 'SHOP', issueType: '10001', extra: { customfield_10080: '20002', customfield_10081: 'x' } });
  assert.equal(r.action, 'created');
  assert.deepEqual([getExportLink(f.seq).trackerProject, getExportLink(f.seq).fields.issueType], ['SHOP', '10001']);
});

test('R-jira-17: Jira refuses two fields: 409 with both and what the read knows; nothing linked, no marker; the same export with extra filled succeeds', async () => {
  reset();
  needing = true;
  const f = readyFeature();
  setMockSourceResponses({ createTicket: refusedTwo });
  const body = { mode: 'create', extra: { customfield_10080: '20001', customfield_10081: 'x' } };
  await assert.rejects(exportNow(f.seq, body), (e) => {
    assert.deepEqual([e.code, e.data.refused, e.data.field, e.message], ['CONFLICT', true, 'Team', 'Jira needs a value for “Team” in SHOP.']);
    assert.deepEqual(e.data.fields.map((x) => [x.id, x.name, x.kind]), [['customfield_10080', 'Team', 'list'], ['customfield_10081', 'Business case', 'text']]);
    assert.deepEqual(e.data.fields[0].allowed, [{ value: '20001', label: 'Checkout' }, { value: '20002', label: 'Fulfilment' }]);
    assert.equal(e.data.fields[1].message, 'Jira refused “Business case”: it is too long.');
    return true;
  });
  assert.equal(getExportLink(f.seq), null, 'no link and no pending marker');
  assert.equal(exportTurns(f.seq).length, 0);
  setMockSourceResponses(null);
  assert.equal((await exportNow(f.seq, body)).action, 'created');
});

test('a refused update lists every refused field and changes nothing stored', async () => {
  reset();
  const f = linkedFeature({ key: 'SHOP-413' });
  setMockSourceResponses({ updateTicket: { refused: { field: 'Release note', message: 'm1' }, refusals: [{ id: 'customfield_10072', name: 'Release note', message: 'm1' }, { id: 'zzz', name: 'zzz', message: 'm2' }] } });
  const was = getExportLink(f.seq);
  await assert.rejects(exportNow(f.seq, { mode: 'update', mapping: { actors: 'customfield_10072' } }), (e) => e.data.refused === true
    && JSON.stringify(e.data.fields.map((x) => [x.id, x.kind, x.message])) === JSON.stringify([['customfield_10072', 'line', 'm1'], ['zzz', undefined, 'm2']]));
  assert.deepEqual(getExportLink(f.seq), was);
});

test('R-jira-18: a read that throws or answers unimplemented sends the whole spec to Description, on a create and on an update', async () => {
  for (const [kind, fail] of [['plugin', () => { throw new PluginOpError('plugin', 'boom'); }], ['unimplemented', () => { throw new PluginOpError('unimplemented', 'no op'); }],
    ['gone', () => ({ gone: true })]]) {
    reset();
    setMockSourceResponses({ exportFields: fail });
    const f = readyFeature(`Fallback ${kind}`);
    const body = { mode: 'create', mapping: { acceptance_criteria: 'customfield_10070' }, extra: { customfield_10080: '20001' } };
    const p = await previewExport(f.seq, body, { target: TARGET }, d);
    assert.deepEqual([p.sends.map((x) => x.id), p.missing], [['description'], []], kind);
    assert.match(p.ticket.description, /## Acceptance criteria/);
    assert.equal(p.ticket.extra, undefined, 'nothing to validate it against: not sent');
    assert.equal((await exportNow(f.seq, body)).action, 'created');
    assert.deepEqual(getExportLink(f.seq).fields.targets, ['description']);
    const g = linkedFeature({ key: 'SHOP-414' });
    const q = await previewExport(g.seq, { mode: 'update', mapping: { goal: 'customfield_10070' } }, { target: TARGET }, d);
    assert.deepEqual(q.sends.map((x) => x.id), ['description'], `${kind}: update`);
    assert.equal((await exportNow(g.seq, { mode: 'update', mapping: { goal: 'customfield_10070' } })).action, 'updated');
  }
  reset();
});

test('a stale preview (I3): a mapping, extra or link changed after the preview, or a read that fails only at send time, is 409 stale and nothing is sent', async () => {
  reset();
  needing = true;
  const f = readyFeature();
  const body = { mode: 'create', mapping: { acceptance_criteria: 'customfield_10070' }, extra: { customfield_10080: '20001', customfield_10081: 'x' } };
  const p = await previewExport(f.seq, body, { target: TARGET }, d);
  const send = (b) => runExport(f.seq, { ...b, previewHash: p.previewHash }, { by: 'po', target: TARGET }, d);
  for (const changed of [{ ...body, mapping: { acceptance_criteria: 'customfield_10071' } }, { ...body, mapping: {} }, { ...body, extra: { ...body.extra, customfield_10081: 'y' } },
    { ...body, extra: { customfield_10080: '20001' } }]) {
    await assert.rejects(send(changed), (e) => e.code === 'CONFLICT' && e.data.stale === true, JSON.stringify(changed));
  }
  setMockSourceResponses({ exportFields: () => { throw new PluginOpError('timeout', 'late'); } });
  await assert.rejects(send(body), (e) => e.data.stale === true, 'a read that fails at send time: the mapping would be dropped');
  setMockSourceResponses(null);
  assert.equal(tracker().some((c) => c.op === 'createTicket'), false);
  const u = readyFeature('Pasted');
  const q = await previewExport(u.seq, { mode: 'update', link: paste(220) }, { target: TARGET }, d);
  await assert.rejects(runExport(u.seq, { mode: 'update', link: paste(221), previewHash: q.previewHash }, { by: 'po', target: TARGET }, d), (e) => e.data.stale === true);
});

test('Remember (I7): only after success, per kind and issue type, for the connection and project used; a failed write never fails the export', async () => {
  reset();
  needing = true;
  const key = (extra) => ({ scopeType: 'project', scopeKey: 'shop-1', ...CONN_ACME, trackerProject: 'SHOP', ...extra });
  const mapping = { acceptance_criteria: 'customfield_10070' };
  const f = readyFeature();
  setMockSourceResponses({ createTicket: refusedTwo });
  await assert.rejects(exportNow(f.seq, { mode: 'create', mapping, remember: true, extra: { customfield_10080: '20001', customfield_10081: 'x' } }), (e) => e.data.refused === true);
  assert.equal(getJiraChoice(key({ kind: 'new', issueType: '10001' })), null, 'a refusal remembers nothing');
  setMockSourceResponses(null);
  await exportNow(f.seq, { mode: 'create', mapping, remember: true, extra: { customfield_10080: '20001', customfield_10081: 'x' } });
  assert.deepEqual(getJiraChoice(key({ kind: 'new', issueType: '10001' })), { map: mapping });
  assert.equal(getJiraChoice(key({ kind: 'new', issueType: '10002' })), null, 'its own issue type');
  assert.equal(getJiraChoice(key({ kind: 'existing' })), null);
  assert.equal(getJiraChoice(key({ kind: 'new', issueType: '10001', profile: 'beta' })), null, 'its own connection');
  await exportNow(f.seq, { mode: 'update', mapping: { goal: 'customfield_10071' } });
  assert.equal(getJiraChoice(key({ kind: 'existing' })), null, 'Remember unticked: nothing saved');
  await exportNow(f.seq, { mode: 'update', mapping: { goal: 'customfield_10071' }, remember: true });
  assert.deepEqual(getJiraChoice(key({ kind: 'existing' })), { map: { goal: 'customfield_10071' } });
  const g = linkedFeature({ key: 'SHOP-415' });
  const dd = { ...d, putJiraChoice: () => { throw new Error('disk full'); } };
  const prevErr = console.error;
  const logged = [];
  console.error = (...a) => { logged.push(a.join(' ')); };
  try { assert.equal((await exportVia(g.seq, { mode: 'update', mapping, remember: true }, dd)).action, 'updated'); } finally { console.error = prevErr; }
  assert.ok(logged.some((l) => /could not remember/.test(l)));
});

test('exportFieldsView: the fields, the sections, the remembered map pruned against them; a failed read prunes nothing', async () => {
  reset();
  needing = true;
  const f = linkedFeature({ key: 'SHOP-416' });
  const k = { scopeType: 'project', scopeKey: 'shop-1', ...CONN_ACME, trackerProject: 'SHOP' };
  putJiraChoice({ ...k, kind: 'existing', issueType: '' }, { map: { actors: 'customfield_10072', goal: 'customfield_gone' } });
  const v = await exportFieldsView(f.seq, { mode: 'existing', ...CONN_ACME, key: 'SHOP-416' }, d);
  assert.deepEqual(v.sections.map((s) => s.key), ['goal', 'actors', 'edge_cases', 'acceptance_criteria', 'assumptions']);
  assert.deepEqual([v.readFailed, v.targets.map((t) => t.id), v.remembered], [false, ['description', 'customfield_10070', 'customfield_10071', 'customfield_10072'],
    { map: { actors: 'customfield_10072' } }]);
  assert.deepEqual(getJiraChoice({ ...k, kind: 'existing', issueType: '' }), { map: { actors: 'customfield_10072', goal: 'customfield_gone' } }, 'what is stored is left as the person made it');
  putJiraChoice({ ...k, kind: 'existing', issueType: '' }, { map: { goal: 'customfield_gone' } });
  setMockSourceResponses({ exportFields: () => { throw new PluginOpError('plugin', 'boom'); } });
  const bad = await exportFieldsView(f.seq, { mode: 'existing', ...CONN_ACME, key: 'SHOP-416' }, d);
  assert.deepEqual([bad.readFailed, bad.targets, bad.required, bad.remembered], [true, [], [], { map: { goal: 'customfield_gone' } }]);
  setMockSourceResponses(null);
  putJiraChoice({ ...k, trackerProject: 'OPS', kind: 'existing', issueType: '' }, { map: { goal: 'customfield_gone', actors: 'customfield_10072' } });
  const made = await exportFieldsView(f.seq, { mode: 'new', ...CONN_ACME, project: 'OPS', issueType: '10001' }, d);
  assert.deepEqual([made.required.map((x) => x.kind), made.projectUrl], [['list', 'text', 'other'], 'https://mock.test/browse/OPS']);
  assert.deepEqual(made.remembered, { map: { actors: 'customfield_10072' } }, 'a new ticket starts from the existing choice, pruned against the live fields (read only)');
  assert.deepEqual(getJiraChoice({ ...k, trackerProject: 'OPS', kind: 'new', issueType: '10001' }), null);
  assert.equal((await exportFieldsView(f.seq, { mode: 'new', ...CONN_ACME, project: 'CRM', issueType: '10001' }, d)).remembered, null, 'another Jira project: nothing');
});

// ---- review fixes: M1 (one ticket, one feature), M2 (extra never replaces what Worca fills), M3 (refused fields outside the read), M4 (a failed read is not "not found") ----

test('M1: two features sending the same pasted link at once: one follows the ticket, the other is refused 409 linkedTo and saves nothing', async () => {
  reset();
  const a = readyFeature('Race A');
  const b = readyFeature('Race B');
  const body = { mode: 'update', link: paste(710) };
  const [pa, pb] = [await previewExport(a.seq, body, { target: TARGET }, d), await previewExport(b.seq, body, { target: TARGET }, d)];
  seen.length = 0;
  const sends = await Promise.allSettled([
    runExport(a.seq, { ...body, previewHash: pa.previewHash }, { by: 'po', target: TARGET }, d),
    runExport(b.seq, { ...body, previewHash: pb.previewHash }, { by: 'po', target: TARGET }, d)]);
  assert.deepEqual(sends.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  const lost = sends.find((x) => x.status === 'rejected').reason;
  assert.deepEqual([lost.code, Boolean(lost.data.linkedTo)], ['CONFLICT', true]);
  assert.equal([a, b].filter((f) => getExportLink(f.seq) && getExportLink(f.seq).key === 'SHOP-710').length, 1, 'one link');
  assert.equal(seen.filter((c) => c.op === 'updateTicket').length, 1, 'Jira was written once');
  assert.equal(isExporting(a.seq) || isExporting(b.seq), false);
});

test('M1: a ticket linked by another feature between the check and the save is refused inside the save, and the claim is let go after a failure', async () => {
  reset();
  const a = readyFeature('Late link');
  const other = createFeature({ ...SCOPE, title: 'Got there first', description: 'd' });
  const body = { mode: 'update', link: paste(711) };
  const p = await previewExport(a.seq, body, { target: TARGET }, d);
  const late = { callSource: async (o) => { const r = await d.callSource(o); if (o.op === 'updateTicket') saveExportLink(other.seq, { ...CONN_ACME, trackerProject: 'SHOP', key: 'SHOP-711', url: 'https://mock.test/browse/SHOP-711' }); return r; } };
  await assert.rejects(runExport(a.seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, late), (e) => e.code === 'CONFLICT' && e.data.linkedTo && /updated in Jira|was updated in/.test(e.message));
  assert.equal(getExportLink(a.seq), null);
  assert.equal(ticketClaimedBy(CONN_ACME, 'SHOP-711'), null, 'the claim is released');
});

test('M2: extra can never fill a field Worca fills itself (description, labels, summary…) nor the priority once one is chosen', async () => {
  reset();
  const f = readyFeature();
  for (const id of ['description', 'labels', 'summary', 'project', 'issuetype']) {
    await assert.rejects(previewExport(f.seq, { mode: 'create', extra: { [id]: 'x' } }, { target: TARGET }, d), (e) => e.code === 'BAD_REQUEST' && e.data.filled === id, id);
  }
  await assert.rejects(previewExport(f.seq, { mode: 'create', priority: '3', extra: { priority: '1' } }, { target: TARGET }, d), (e) => e.data.filled === 'priority');
  await assert.rejects(previewExport(f.seq, { mode: 'create', extra: { priority: '1' } }, { target: TARGET }, d), (e) => e.data.stale === true && !e.data.filled,
    'no priority chosen: it is an ordinary field, here one this read does not list');
});

test('M2: the preview lists the person\'s own values beside the mapped fields', async () => {
  reset();
  needing = true;
  const f = readyFeature();
  const p = await previewExport(f.seq, { mode: 'create', extra: { customfield_10080: '20001', customfield_10081: 'Why' } }, { target: TARGET }, d);
  assert.deepEqual(p.sends.filter((x) => x.id !== 'description').map((x) => [x.id, x.name, x.text]), [['customfield_10080', 'Team', 'Checkout'], ['customfield_10081', 'Business case', 'Why']]);
});

test('M3: a refused field the read does not list can be filled and sent; a field nobody named is still stale', async () => {
  reset();
  const f = readyFeature();
  const refusedComponent = { refused: { field: 'Components', message: 'Jira needs a value for “Components” in SHOP.' },
    refusals: [{ id: 'components', name: 'Components', message: 'Jira needs a value for “Components” in SHOP.' }] };
  const body = { mode: 'create' };
  setMockSourceResponses({ createTicket: refusedComponent });
  const first = await assert.rejects(exportNow(f.seq, body), (e) => e.data.refused === true && e.data.fields[0].id === 'components');
  assert.equal(first, undefined);
  setMockSourceResponses(null);
  await assert.rejects(previewExport(f.seq, { ...body, extra: { nope: 'x' } }, { target: TARGET }, d), (e) => e.data.stale === true && e.data.fields[0] === 'nope');
  const r = await exportNow(f.seq, { ...body, extra: { components: '10000' } });
  assert.equal(r.action, 'created');
  assert.deepEqual(seen.filter((c) => c.op === 'createTicket').at(-1).args.ticket.extra, { components: '10000' });
});

test('M3: a refused field the read lists as one of the screen\'s other fields is checked against its kind and allowed values', async () => {
  reset();
  const f = readyFeature();
  const screen = (o) => { const r = callSource(o); return o.op === 'exportFields' ? Promise.resolve(r).then((x) => ({ ...x, required: [], fields: [{ id: 'customfield_9', name: 'Points', kind: 'number' },
    { id: 'components', name: 'Components', kind: 'list', multi: true, allowed: [{ value: '1', label: 'Web' }] }] })) : r; };
  const dd = { callSource: async (o) => screen(o) };
  const ok = await previewExport(f.seq, { mode: 'create', extra: { customfield_9: 3, components: ['1'] } }, { target: TARGET }, dd);
  assert.deepEqual(ok.sends.filter((x) => x.id !== 'description').map((x) => [x.name, x.text]), [['Points', '3'], ['Components', 'Web']]);
  for (const extra of [{ customfield_9: '3' }, { components: ['2'] }]) {
    await assert.rejects(previewExport(f.seq, { mode: 'create', extra }, { target: TARGET }, dd), (e) => e.data.stale === true, JSON.stringify(extra));
  }
});

test('M4: a pasted link whose fields read fails (a throw, unimplemented) is still updated, whole spec in Description, issue type left alone; a gone issue is "not found"', async () => {
  for (const [kind, fail] of [['plugin', () => { throw new PluginOpError('plugin', 'boom'); }], ['unimplemented', () => { throw new PluginOpError('unimplemented', 'no op'); }],
    ['timeout', () => { throw new PluginOpError('timeout', 'late'); }]]) {
    reset();
    setMockSourceResponses({ exportFields: fail });
    const f = readyFeature(`Pasted ${kind}`);
    const n = 720 + ['plugin', 'unimplemented', 'timeout'].indexOf(kind);
    const body = { mode: 'update', link: paste(n) };
    const p = await previewExport(f.seq, body, { target: TARGET }, d);
    assert.deepEqual([p.key, p.sends.map((x) => x.id), p.fields.issueType.value], [`SHOP-${n}`, ['description'], ''], kind);
    assert.equal((await runExport(f.seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, d)).action, 'updated', kind);
    assert.equal(getExportLink(f.seq).key, `SHOP-${n}`);
    assert.equal(seen.find((c) => c.op === 'updateTicket').args.ticket.issueType, '', 'the issue type is left to Jira');
  }
  reset();
  const g = readyFeature('Pasted gone');
  await assert.rejects(previewExport(g.seq, { mode: 'update', link: paste(999) }, { target: TARGET }, d), (e) => e.code === 'CONFLICT' && e.data.gone === true && /not found/.test(e.message));
});

test('M1 (cycle 2): a value for a field a section is mapped to is refused 400 filled, so the preview never lists two rows for one field', async () => {
  reset();
  const f = readyFeature();
  const mapping = { acceptance_criteria: 'customfield_10070' };
  const ok = await previewExport(f.seq, { mode: 'create', mapping }, { target: TARGET }, d);
  assert.equal(ok.sends.filter((x) => x.id === 'customfield_10070').length, 1);
  await assert.rejects(previewExport(f.seq, { mode: 'create', mapping, extra: { customfield_10070: 'OVERRIDE' } }, { target: TARGET }, d),
    (e) => e.code === 'BAD_REQUEST' && e.data.filled === 'customfield_10070');
});

// ---- GitHub-shaped export (plans/…-githu-v5.md §3.5): a stand-in connector answers GitHub's shapes; Jira's tests above stay as they were ----

const GH_CONN = { plugin: 'github-source', sourceId: 'github', profile: null };
const GH_SCOPE = { scopeType: 'project', scopeKey: 'gh-1' };
const GH_FORMAT = { keyPattern: '^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}#[1-9]\\d{0,9}$', keyExample: 'octo/shop#12', upperCase: false, oneProject: true };
const GH_CAPS = { writeBack: true, export: true, import: true, importFormat: GH_FORMAT, repoScoped: true, projectWord: 'repository', ticketWord: 'issue', shortName: 'GitHub',
  exportRules: { sectionTargets: ['comment', 'skip'], worcaLabel: false, priority: false, issueTypeOptional: true, editableTitle: true, maxText: 65536 } };
const GH_RULES = rulesOf(GH_CAPS);
const GH_URL = 'https://github.com/Octo/Shop/issues';
const DENIED = { denied: { permission: 'Issues: Read and write', message: 'forbidden' } };
const LONG_PROJECT = `${'o'.repeat(39)}/${'r'.repeat(100)}`;
let gh;
let covered;
const settable = () => [
  { id: 'gh-labels', name: 'Labels', kind: 'list', multi: true, allowed: [{ value: 'bug', label: 'bug' }, { value: 'a', label: 'a' }] },
  { id: 'gh-milestone', name: 'Milestone', kind: 'list', allowed: [{ value: '3', label: 'v3' }] }];
const ghReset = () => {
  // the GitHub scope starts clean in every test: no setup, no remembered choice, no ticket link
  const db = getDb();
  db.prepare("DELETE FROM req_export_links WHERE feature_seq IN (SELECT seq FROM req_features WHERE scope_key = 'gh-1')").run();
  db.prepare("DELETE FROM req_jira_choices WHERE scope_key = 'gh-1'").run();
  db.prepare("DELETE FROM req_export_setups WHERE scope_key = 'gh-1'").run();
  covered = ['Octo/Shop', LONG_PROJECT];
  gh = { calls: [], answers: {}, read: { targets: [{ id: 'description', name: 'Description', kind: 'text' }], required: [], fields: [], settable: settable(), names: {},
    projectKey: 'Octo/Shop' } };
};
const ghDefaults = {
  createTicket: () => ({ key: 'Octo/Shop#7', url: `${GH_URL}/7`, fingerprint: 'fp-create' }),
  updateTicket: () => ({ key: 'Octo/Shop#5', url: `${GH_URL}/5`, fingerprint: 'fp-update' }),
  commentTicket: () => ({ ok: true }),
  ticketState: () => ({ exists: true, url: `${GH_URL}/5`, fingerprint: 'fp-1' }),
  findTicket: () => null,
  exportOptions: () => ({ projects: [{ value: 'Octo/Shop', label: 'Octo/Shop' }, { value: 'other/x', label: 'other/x' }] }),
  linkKey: (o) => {
    const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(issues|pull)\/(\d+)$/.exec(o.args.url);
    return m ? (m[2] === 'pull' ? { notIssue: true } : { key: `${m[1]}#${m[3]}` }) : null;
  },
};
const ghCall = async (o) => {
  if (o.plugin !== GH_CONN.plugin) return d.callSource(o);
  gh.calls.push(o);
  if (o.op === 'capabilities') return GH_CAPS;
  if (o.op === 'exportFields') return typeof gh.answers.exportFields === 'function' ? gh.answers.exportFields(o) : structuredClone(gh.read);
  const a = Object.hasOwn(gh.answers, o.op) ? gh.answers[o.op] : ghDefaults[o.op];
  const r = typeof a === 'function' ? await a(o) : a;
  if (r instanceof Error) throw r;
  return r;
};
const dg = { callSource: ghCall, coveredRepos: async () => ({ repos: covered, checkouts: 1 }) };
const ghWrites = () => gh.calls.filter((c) => ['createTicket', 'updateTicket', 'commentTicket'].includes(c.op));
const ghOps = (op) => gh.calls.filter((c) => c.op === op);
/** Runs `fn` with github-source linked (a scope of its own, no Jira export setup disturbed) and removed again. */
async function withGithub(fn) {
  await linkPlugin('github-source', fileURLToPath(new URL('../plugins/github-source', import.meta.url)));
  _resetExportCaches();
  ghReset();
  try { await fn(); } finally { await uninstallPlugin('github-source', { purge: true }); _resetExportCaches(); }
}
function ghFeature(title = 'Cancel order', spec = RICH_SPEC()) {
  const f = createFeature({ ...GH_SCOPE, title, description: 'Before it ships' });
  appendTurn(f.seq, { kind: 'round', payload: { questions: [], done: true } });
  return updateFeature(f.seq, { status: 'done', criteriaSeq: 2, assumptionSeq: 1, spec });
}
/** A GitHub feature that follows Octo/Shop#5; the link's spec is `before` (the spec as last exported). */
function ghLinked({ before = readySpec(), spec = RICH_SPEC(), key = 'Octo/Shop#5', fields = { issueType: '', issueTypeName: '' } } = {}) {
  const f = ghFeature('Linked issue', spec);
  saveExportLink(f.seq, { ...GH_CONN, trackerProject: 'Octo/Shop', key, url: `${GH_URL}/5`, createdAt: IMPORTED_AT, exportedAt: IMPORTED_AT, spec: before,
    fields, fingerprint: 'fp-1', origin: 'export' });
  return f;
}
const ghSetup = (over = {}) => saveSetup(GH_SCOPE, { ...GH_CONN, project: 'Octo/Shop', issueType: '', ...over }, { by: 'po' }, dg);
const ghPreview = (seq, body) => previewExport(seq, body, { target: TARGET }, dg);
async function ghExport(seq, body, deps = dg) {
  const p = await previewExport(seq, body, { target: TARGET }, deps);
  return runExport(seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, deps);
}
const rejects = (promise, check, msg) => assert.rejects(promise, (e) => { assert.ok(check(e) !== false, msg || 'the refusal does not match'); return true; }, msg);

test('T1.7: a GitHub key keeps its case and is read through the source\'s own format; Jira refuses it', () => withGithub(async () => {
  const f = ghFeature();
  const v = await exportFieldsView(f.seq, { mode: 'existing', ...GH_CONN, key: 'Octo/Shop#12' }, dg);
  assert.equal(v.readFailed, false);
  assert.deepEqual(ghOps('exportFields').map((c) => c.args), [{ key: 'Octo/Shop#12' }], 'not upper-cased');
  await rejects(exportFieldsView(f.seq, { mode: 'existing', ...GH_CONN, key: 'SHOP-12' }, dg), (e) => e.code === 'BAD_REQUEST' && /such as octo\/shop#12/.test(e.message));
  await rejects(exportFieldsView(f.seq, { mode: 'existing', ...CONN_ACME, key: 'Octo/Shop#12' }, dg), (e) => e.code === 'BAD_REQUEST' && e.message === 'key must be a ticket key such as SHOP-124');
}));

test('T1.9: a 140-character repository and key survive uncut, in the preview and the fields view', () => withGithub(async () => {
  const f = ghFeature();
  const p = await ghPreview(f.seq, { mode: 'create', ...{ connection: GH_CONN }, project: LONG_PROJECT, issueType: '' });
  assert.equal(p.fields.project.value, LONG_PROJECT);
  assert.equal(ghOps('exportFields')[0].args.project, LONG_PROJECT);
  await exportFieldsView(f.seq, { mode: 'existing', ...GH_CONN, key: `${LONG_PROJECT}#12` }, dg);
  assert.equal(ghOps('exportFields')[1].args.key, `${LONG_PROJECT}#12`);
  await ghSetup({ project: LONG_PROJECT });
  assert.equal(getExportSetup(GH_SCOPE.scopeType, GH_SCOPE.scopeKey).trackerProject, LONG_PROJECT);
}));

test('T2.13: a repository the scope does not cover is 400 notCovered on a create, a setup and a pasted link, with no connector write', () => withGithub(async () => {
  const f = ghFeature();
  const notCovered = (e) => e.code === 'BAD_REQUEST' && e.data.notCovered === true && e.data.repo === 'other/x';
  await rejects(ghPreview(f.seq, { mode: 'create', connection: GH_CONN, project: 'other/x', issueType: '' }), notCovered);
  await rejects(ghSetup({ project: 'other/x' }), notCovered);
  await rejects(ghPreview(f.seq, { mode: 'update', link: { url: 'https://github.com/other/x/issues/1', ...GH_CONN } }), notCovered);
  await rejects(linkExport(f.seq, { url: 'https://github.com/other/x/issues/1', connection: GH_CONN }, dg), notCovered);
  await rejects(exportFieldsView(f.seq, { mode: 'existing', ...GH_CONN, key: 'other/x#1' }, dg), notCovered);
  assert.deepEqual(ghWrites(), []);
  assert.equal(getExportSetup(GH_SCOPE.scopeType, GH_SCOPE.scopeKey), null, 'nothing was saved');
  await ghSetup();
  assert.equal((await linkExport(f.seq, { url: `${GH_URL}/4`, connection: GH_CONN }, dg)).key, 'Octo/Shop#4', 'a covered repository is let through');
  await rejects(linkExport(f.seq, { url: 'https://github.com/Octo/Shop/pull/4', connection: GH_CONN }, dg), (e) => e.data.notIssue === true);
}));

test('exportOptions: a repository-scoped tracker is asked only for the covered repositories and shows no other', () => withGithub(async () => {
  const r = await exportOptions(GH_SCOPE, GH_CONN, dg);
  assert.deepEqual(ghOps('exportOptions')[0].args, { only: ['Octo/Shop', LONG_PROJECT] });
  assert.deepEqual(r.projects, [{ value: 'Octo/Shop', label: 'Octo/Shop' }]);
  await rejects(exportOptions(GH_SCOPE, { ...GH_CONN, project: 'other/x' }, dg), (e) => e.data && e.data.notCovered === true);
}));

test('saveSetup: GitHub takes no issue type, no labels and no priority; Jira still needs a type', () => withGithub(async () => {
  const s = await ghSetup({ labels: ['x'], priority: '2', priorityName: 'High' });
  assert.deepEqual([s.issueType, s.labels, s.priority, s.priorityName], ['', [], null, null]);
  await rejects(saveSetup({ scopeType: 'project', scopeKey: 'gh-2' }, { ...CONN_ACME, project: 'SHOP' }, {}, dg), (e) => e.code === 'BAD_REQUEST' && e.message === 'issueType is required');
}));

test('T6.1: an update sends one comment: the sections mapped to it, then what changed; the description loses its sections', () => withGithub(async () => {
  const f = ghLinked();
  const body = { mode: 'update', mapping: { goal: '@comment', edge_cases: '@skip' } };
  const p = await ghPreview(f.seq, body);
  assert.match(p.comment, /^## Goal\n\nCustomers cancel\n\nMeasure: fewer calls\n\nUpdated in Worca since the last export \(/);
  assert.deepEqual(p.sends.map((x) => [x.id, x.name]), [['description', 'Description'], ['@comment', 'New comment']]);
  assert.equal(p.sends[1].text, p.comment);
  assert.equal(p.rules.maxText, 65536);
  assert.deepEqual(p.tooLong, []);
  const r = await runExport(f.seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, dg);
  assert.deepEqual(r, { action: 'updated', key: 'Octo/Shop#5', url: `${GH_URL}/5` });
  const upd = ghOps('updateTicket');
  assert.equal(upd.length, 1);
  const text = upd[0].args.ticket.fields[0].text;
  assert.ok(!text.includes('## Goal') && !text.includes('## Edge cases') && text.includes('## Actors'));
  assert.match(text, /From Worca FEAT-\d+ · exported \d{1,2} [A-Z][a-z]{2} \d{4}\n$/);
  const com = ghOps('commentTicket');
  assert.equal(com.length, 1);
  assert.equal(com[0].args.body, p.comment);
  assert.ok(gh.calls.indexOf(upd[0]) < gh.calls.indexOf(com[0]), 'the issue first, then the comment');
  const turns = exportTurns(f.seq);
  assert.deepEqual([turns.length, turns[0].payload.action, turns[0].payload.comment], [1, 'updated', 'posted']);
  assert.equal(getExportLink(f.seq).fingerprint, 'fp-update');
}));

test('T6.2: nothing mapped to the comment and an unchanged spec: no comment is sent', () => withGithub(async () => {
  const f = ghLinked({ before: RICH_SPEC() });
  const body = { mode: 'update', mapping: { edge_cases: '@skip' } };
  const p = await ghPreview(f.seq, body);
  assert.deepEqual([p.comment, p.sends.map((x) => x.id)], [null, ['description']]);
  await runExport(f.seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, dg);
  assert.equal(ghOps('commentTicket').length, 0);
  assert.equal(ghOps('updateTicket').length, 1);
  assert.equal(exportTurns(f.seq)[0].payload.comment, undefined);
}));

test('T6.3: @comment is stale for Jira (409) and refused on a new issue (400)', () => withGithub(async () => {
  reset();
  const j = readyFeature('Jira comment');
  await exportNow(j.seq);
  await rejects(previewExport(j.seq, { mode: 'update', mapping: { goal: '@comment' } }, { target: TARGET }, d), (e) => e.code === 'CONFLICT' && e.data.stale === true);
  const g = ghFeature();
  await ghSetup();
  await rejects(ghPreview(g.seq, { mode: 'create', mapping: { goal: '@comment' } }), (e) => e.code === 'BAD_REQUEST' && e.message === 'On a new issue every section goes to the description.');
  assert.equal((await ghPreview(g.seq, { mode: 'create', mapping: { goal: '@skip' } })).ticket.fields[0].text.includes('## Goal'), false);
}));

test('T6.4: a comment that fails after the update still commits the link and one updated turn, flagged failed', () => withGithub(async () => {
  const f = ghLinked();
  gh.answers.commentTicket = new PluginOpError('network', 'down');
  const r = await ghExport(f.seq, { mode: 'update', mapping: { goal: '@comment' } });
  assert.equal(r.action, 'updated');
  assert.equal(typeof r.commentFailed.message, 'string');
  assert.equal(getExportLink(f.seq).fingerprint, 'fp-update');
  const turns = exportTurns(f.seq);
  assert.deepEqual([turns.length, turns[0].payload.action, turns[0].payload.comment], [1, 'updated', 'failed']);
  for (const answer of [{ gone: true }, DENIED, { tooLong: true }, { refused: { field: 'data', message: 'odd' } }]) {   // M2: a refused comment is a failed one
    gh.answers.commentTicket = answer;
    const q = await ghExport(f.seq, { mode: 'update', mapping: { goal: '@comment' }, force: true });
    assert.equal(typeof q.commentFailed.message, 'string', JSON.stringify(answer));
    assert.equal(exportTurns(f.seq)[0].payload.comment, 'failed', JSON.stringify(answer));
  }
}));

test('T6.5: a new issue needs a title (400 missing, nothing sent); an edited title reaches the connector; an update cannot change it', () => withGithub(async () => {
  const f = ghFeature('Cancel order');
  await ghSetup();
  const p = await ghPreview(f.seq, { mode: 'create', title: '  ' });
  assert.deepEqual(p.missing, ['title']);
  await rejects(runExport(f.seq, { mode: 'create', title: '  ', previewHash: p.previewHash }, { by: 'po', target: TARGET }, dg),
    (e) => e.code === 'BAD_REQUEST' && e.message === 'GitHub needs a value for “Title”.' && e.data.missing[0] === 'title');
  assert.deepEqual([ghWrites().length, getExportLink(f.seq)], [0, null]);
  assert.deepEqual([(await ghPreview(f.seq, { mode: 'create' })).fields.title, (await ghPreview(f.seq, { mode: 'create' })).ticket.title], ['Cancel order', 'Cancel order']);
  await ghExport(f.seq, { mode: 'create', title: 'Customers cancel orders' });
  assert.equal(ghOps('createTicket')[0].args.ticket.title, 'Customers cancel orders');
  await rejects(ghPreview(f.seq, { mode: 'update', title: 'New' }), (e) => e.code === 'BAD_REQUEST' && e.message === 'title cannot be changed for this tracker');
  reset();
  const j = readyFeature('Jira title');
  await rejects(previewExport(j.seq, { mode: 'create', title: 'x' }, { target: TARGET }, d), (e) => e.code === 'BAD_REQUEST' && e.message === 'title cannot be changed for this tracker');
}));

test('T6.6: a create with no issue type goes through for GitHub; for Jira it is "Set up the export first."', () => withGithub(async () => {
  const f = ghFeature();
  const r = await ghExport(f.seq, { mode: 'create', connection: GH_CONN, project: 'Octo/Shop', issueType: '' });
  assert.equal(r.action, 'created');
  assert.equal(ghOps('createTicket')[0].args.ticket.issueType, '');
  reset();
  const j = readyIn('no-setup-shop');
  await rejects(previewExport(j.seq, { mode: 'create', connection: CONN_ACME, project: 'SHOP' }, { target: TARGET }, d), (e) => e.code === 'CONFLICT' && e.message === 'Set up the export first.');
}));

test('T6.6b: the fields view of a new GitHub issue needs no issue type and offers the settable fields and the title; Jira still needs one', () => withGithub(async () => {
  const f = ghFeature('Cancel order');
  const v = await exportFieldsView(f.seq, { mode: 'new', ...GH_CONN, project: 'octo/shop' }, dg);
  assert.deepEqual(v.settable.map((x) => x.id), ['gh-labels', 'gh-milestone']);
  assert.deepEqual([v.title, v.sectionTargets, { ...v.rules }], ['Cancel order', ['skip'], { ...GH_RULES }]);
  assert.deepEqual(ghOps('exportFields')[0].args, { project: 'octo/shop', issueType: '' });
  const e = await exportFieldsView(f.seq, { mode: 'existing', ...GH_CONN, key: 'Octo/Shop#5' }, dg);
  assert.deepEqual([e.sectionTargets, 'title' in e && e.title], [['comment', 'skip'], false]);
  await rejects(exportFieldsView(f.seq, { mode: 'new', ...CONN_ACME, project: 'SHOP' }, dg), (x) => x.code === 'BAD_REQUEST' && x.message === 'issueType is required');
}));

test('T6.6c: the setup\'s issue type is used unless the body says "no type"', () => withGithub(async () => {
  await ghSetup({ issueType: 'Bug', issueTypeName: 'Bug' });
  const f = ghFeature();
  assert.equal((await ghPreview(f.seq, { mode: 'create' })).ticket.issueType, 'Bug');
  assert.equal((await ghPreview(f.seq, { mode: 'create', issueType: '' })).ticket.issueType, '');
  await ghExport(f.seq, { mode: 'create', issueType: '' });
  assert.equal(ghOps('createTicket')[0].args.ticket.issueType, '');
  const g = ghFeature('Second');
  await ghExport(g.seq, { mode: 'create' });
  assert.equal(ghOps('createTicket')[1].args.ticket.issueType, 'Bug');
}));

test('T6.7: GitHub has no fixed label and no priority; Jira keeps both', () => withGithub(async () => {
  await ghSetup();
  const f = ghFeature();
  const p = await ghPreview(f.seq, { mode: 'create', labels: ['x'], priority: '3', priorityName: 'Medium' });
  assert.deepEqual([p.ticket.labels, p.ticket.priority, p.fields.fixedLabel, p.fields.priority, p.fields.labels], [[], null, null, null, []]);
  await ghExport(f.seq, { mode: 'create', labels: ['x'], priority: '3' });
  const sent = ghOps('createTicket')[0].args.ticket;
  assert.deepEqual([sent.labels, sent.priority], [[], null]);
  assert.deepEqual(getExportLink(f.seq).fields.labels, []);
  reset();
  const j = await previewExport(readyFeature().seq, { mode: 'create', priority: '3', priorityName: 'Medium' }, { target: TARGET }, d);
  assert.deepEqual([j.ticket.labels.at(-1).startsWith('worca-FEAT-'), j.ticket.priority, j.fields.fixedLabel.startsWith('worca-FEAT-')], [true, '3', true]);
}));

test('T6.8: values for the settable fields are checked against the fresh lists and forwarded; a stale one is 409', () => withGithub(async () => {
  await ghSetup();
  const f = ghFeature();
  const extra = { 'gh-labels': ['bug'], 'gh-milestone': '3' };
  const p = await ghPreview(f.seq, { mode: 'create', extra });
  assert.deepEqual(p.sends.filter((x) => x.id !== 'description').map((x) => [x.id, x.name, x.text]), [['gh-labels', 'Labels', 'bug'], ['gh-milestone', 'Milestone', 'v3']]);
  await ghExport(f.seq, { mode: 'create', extra });
  assert.deepEqual(ghOps('createTicket')[0].args.ticket.extra, extra);
  const g = ghFeature('Second');
  await rejects(ghPreview(g.seq, { mode: 'create', extra: { 'gh-labels': ['nope'] } }),
    (e) => e.code === 'CONFLICT' && e.data.stale === true && e.data.fields[0] === 'gh-labels' && e.message === 'A field of the ticket changed in GitHub. Look at the preview again.');
  await rejects(ghPreview(g.seq, { mode: 'create', extra: { 'gh-milestone': ['3'] } }), (e) => e.data.stale === true, 'a list for a single field');
}));

test('T6.9: an emptied picker is a clear: shown as None, sent as null / []; only for a field that has a value', () => withGithub(async () => {
  gh.read.settable[0].current = ['a'];
  gh.read.settable[1].current = '3';
  const f = ghLinked();
  const body = { mode: 'update', extra: { 'gh-milestone': null, 'gh-labels': [] } };
  const p = await ghPreview(f.seq, body);
  assert.deepEqual(p.sends.filter((x) => x.id.startsWith('gh-')).map((x) => [x.id, x.text, x.cleared]), [['gh-milestone', 'None', true], ['gh-labels', 'None', true]]);
  await runExport(f.seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, dg);
  assert.deepEqual(ghOps('updateTicket')[0].args.ticket.extra, { 'gh-milestone': null, 'gh-labels': [] });
  await rejects(ghPreview(f.seq, { mode: 'update', extra: { 'gh-milestone': '3', 'gh-labels': [''] } }), (e) => e.data.stale === true && e.data.fields[0] === 'gh-labels', 'an empty value in a list is stale');
  gh.read.settable[0].multi = false;
  await rejects(ghPreview(f.seq, { mode: 'update', extra: { 'gh-labels': [] } }), (e) => e.data.stale === true, 'a [] for a single field is the wrong shape');
  gh.read.settable[0].multi = true;
  gh.read.settable[1].current = undefined;
  gh.read.settable[0].current = undefined;
  await rejects(ghPreview(f.seq, { mode: 'update', extra: { 'gh-milestone': null } }), (e) => e.code === 'BAD_REQUEST', 'a null for a field with no value is refused');
  assert.deepEqual((await ghPreview(f.seq, { mode: 'update', extra: { 'gh-milestone': '', 'gh-labels': [] } })).sends.map((x) => x.id), ['description'],
    'an empty value and an empty list for a field with no value are dropped');
  await ghSetup();
  const g = ghFeature('New one');
  await rejects(ghPreview(g.seq, { mode: 'create', extra: { 'gh-milestone': null } }), (e) => e.code === 'BAD_REQUEST', 'no clear on a create');
  assert.deepEqual(Object.keys((await ghPreview(g.seq, { mode: 'create', extra: { 'gh-labels': [] } })).ticket), ['project', 'issueType', 'title', 'description', 'labels', 'priority', 'fields'], 'an empty list is dropped');
}));

test('T6.10: a refusal names every field with its kind and allowed values and changes nothing; the corrected send goes through', () => withGithub(async () => {
  await ghSetup();
  const f = ghFeature();
  gh.answers.createTicket = { refused: { field: 'gh-milestone', message: 'GitHub does not accept this milestone.' },
    refusals: [{ id: 'gh-milestone', name: 'Milestone', message: 'GitHub does not accept this milestone.' }, { id: 'gh-labels', name: 'Labels', message: 'bug is not a label of Octo/Shop.' }] };
  const body = { mode: 'create', extra: { 'gh-labels': ['bug'], 'gh-milestone': '3' } };
  await rejects(ghExport(f.seq, body), (e) => {
    assert.deepEqual([e.code, e.data.refused, e.data.fields.map((x) => [x.id, x.kind, x.multi === true])], ['CONFLICT', true, [['gh-milestone', 'list', false], ['gh-labels', 'list', true]]]);
    assert.deepEqual(e.data.fields[0].allowed, [{ value: '3', label: 'v3' }]);
  });
  assert.deepEqual([getExportLink(f.seq), exportTurns(f.seq).length], [null, 0]);
  delete gh.answers.createTicket;
  assert.equal((await ghExport(f.seq, { mode: 'create', extra: { 'gh-labels': ['a'] } })).action, 'created');
}));

test('T6.11: no permission is 403 naming it; nothing is saved, in every mode, and a create forgets its marker', () => withGithub(async () => {
  const f = ghLinked();
  const before = getExportLink(f.seq);
  gh.answers.updateTicket = DENIED;
  await rejects(ghExport(f.seq, { mode: 'update' }), (e) => {
    assert.deepEqual([e.code, e.data, e.message], ['FORBIDDEN', { denied: true, permission: 'Issues: Read and write' },
      'GitHub refused the export: the token needs the “Issues: Read and write” permission.']);
  });
  assert.deepEqual([getExportLink(f.seq), exportTurns(f.seq).length], [before, 0]);
  await ghSetup();
  const g = ghFeature('New');
  gh.answers.createTicket = DENIED;
  await rejects(ghExport(g.seq, { mode: 'create' }), (e) => e.code === 'FORBIDDEN');
  assert.deepEqual([getExportLink(g.seq), exportTurns(g.seq).length], [null, 0], 'the pending marker is gone');
  gh.answers.createTicket = { tooLong: true };
  await rejects(ghExport(g.seq, { mode: 'create' }), (e) => e.code === 'BAD_REQUEST' && e.data.tooLong.length === 1);
  assert.deepEqual([getExportLink(g.seq), exportTurns(g.seq).length], [null, 0]);
}));

const bigSpec = () => ({ ...readySpec(), flow: Array.from({ length: 8 }, (_, i) => `${i}${'x'.repeat(9000)}`) });

test('T6.12: a description over the limit is flagged in the preview and refused at the send before any write', () => withGithub(async () => {
  await ghSetup();
  const f = ghFeature('Huge', bigSpec());
  const p = await ghPreview(f.seq, { mode: 'create' });
  assert.deepEqual(p.tooLong.map((x) => [x.id, x.name, x.limit, x.chars > 65536]), [['description', 'Description', 65536, true]]);
  await rejects(runExport(f.seq, { mode: 'create', previewHash: p.previewHash }, { by: 'po', target: TARGET }, dg),
    (e) => e.code === 'BAD_REQUEST' && e.data.tooLong.length === 1 && /^The description is [\d,]+ characters; GitHub takes at most 65,536\. Send fewer sections, or send some to a new comment\.$/.test(e.message));
  assert.deepEqual([ghWrites().length, getExportLink(f.seq)], [0, null]);
  const small = await ghPreview(f.seq, { mode: 'create', mapping: { main_flow: '@skip' } });
  assert.deepEqual(small.tooLong, []);
  assert.notEqual(small.previewHash, p.previewHash, 'the hash covers tooLong');
  const u = ghLinked({ spec: bigSpec() });
  const q = await ghPreview(u.seq, { mode: 'update', mapping: { main_flow: '@comment' } });
  assert.deepEqual(q.tooLong.map((x) => x.id), ['@comment'], 'the section moved to the comment is too long there');
  await rejects(runExport(u.seq, { mode: 'update', mapping: { main_flow: '@comment' }, previewHash: q.previewHash }, { by: 'po', target: TARGET }, dg),
    (e) => e.code === 'BAD_REQUEST' && /^The comment is [\d,]+ characters; GitHub takes at most 65,536\.$/.test(e.message));
  assert.deepEqual([ghWrites().length, exportTurns(u.seq).length], [0, 0]);
}));

test('T6.13 and T6.13b: a failed fields read never blocks the send: the whole spec in the description, no value but a refused one, no clear', () => withGithub(async () => {
  await ghSetup();
  const f = ghFeature();
  gh.answers.exportFields = () => { throw new PluginOpError('plugin', 'boom'); };
  const body = { mode: 'create', mapping: { goal: '@skip' }, extra: { 'gh-labels': ['bug'] } };
  const p = await ghPreview(f.seq, body);
  assert.deepEqual([p.sends.map((x) => x.id), p.ticket.fields[0].text.includes('## Goal'), 'extra' in p.ticket], [['description'], true, false]);
  assert.equal((await runExport(f.seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, dg)).action, 'created');
  assert.equal('extra' in ghOps('createTicket')[0].args.ticket, false);
  const g = ghLinked();
  const clear = { mode: 'update', extra: { 'gh-milestone': null } };
  const q = await ghPreview(g.seq, clear);
  assert.equal((await runExport(g.seq, { ...clear, previewHash: q.previewHash }, { by: 'po', target: TARGET }, dg)).action, 'updated');
  assert.equal('extra' in ghOps('updateTicket')[0].args.ticket, false, 'no clear is sent');
  // a field the tracker refused stays fillable while the read fails
  const h = ghFeature('Refused');
  gh.answers.createTicket = { refused: { field: 'gh-milestone', message: 'no' }, refusals: [{ id: 'gh-milestone', name: 'Milestone', message: 'no' }] };
  await rejects(ghExport(h.seq, { mode: 'create' }), (e) => e.data.refused === true);
  const r = await ghPreview(h.seq, { mode: 'create', extra: { 'gh-milestone': '3' } });
  assert.deepEqual(r.ticket.extra, { 'gh-milestone': '3' });
}));

test('T6.21: a comment the token may not post is 403 and writes nothing', () => withGithub(async () => {
  const f = ghLinked();
  const before = getExportLink(f.seq);
  gh.answers.commentTicket = DENIED;
  await rejects(ghExport(f.seq, { mode: 'comment' }), (e) => e.code === 'FORBIDDEN' && e.data.permission === 'Issues: Read and write' && /GitHub refused the export/.test(e.message));
  assert.deepEqual(getExportLink(f.seq), before);
  assert.equal(exportTurns(f.seq).length, 0);
  gh.answers.commentTicket = { gone: true };
  await rejects(ghExport(f.seq, { mode: 'comment' }), (e) => e.data.gone === true);
  assert.deepEqual([getExportLink(f.seq), exportTurns(f.seq).length], [before, 0]);
}));

test('T6.22: a comment over the limit is flagged and refused before any call; the connector saying so changes nothing either', () => withGithub(async () => {
  const f = ghLinked({ spec: bigSpec() });
  const before = getExportLink(f.seq);
  const p = await ghPreview(f.seq, { mode: 'comment' });
  assert.deepEqual(p.tooLong.map((x) => [x.id, x.name, x.limit]), [['@comment', 'Comment', 65536]]);
  await rejects(runExport(f.seq, { mode: 'comment', previewHash: p.previewHash }, { by: 'po', target: TARGET }, dg), (e) => e.code === 'BAD_REQUEST' && e.data.tooLong.length === 1);
  assert.equal(ghOps('commentTicket').length, 0);
  const g = ghLinked();
  const small = getExportLink(g.seq);
  gh.answers.commentTicket = { tooLong: true };
  await rejects(ghExport(g.seq, { mode: 'comment' }), (e) => e.code === 'BAD_REQUEST' && Array.isArray(e.data.tooLong));
  assert.deepEqual([getExportLink(f.seq), getExportLink(g.seq), exportTurns(g.seq).length], [before, small, 0]);
  gh.answers.commentTicket = { ok: true };
  assert.equal((await ghExport(g.seq, { mode: 'comment' })).action, 'commented');
}));

test('a lost create is found again by its marker and footer alone: GitHub has no fixed label', () => withGithub(async () => {
  await ghSetup();
  const f = ghFeature();
  gh.answers.createTicket = new PluginOpError('network', 'reset');
  await rejects(ghExport(f.seq, { mode: 'create' }), (e) => e.code === 'TRACKER');
  const marker = getExportLink(f.seq).pendingMarker;
  assert.match(marker, /^rexp_/);
  gh.answers.findTicket = () => ({ key: 'Octo/Shop#9', url: `${GH_URL}/9`, marker, labels: [], lastLine: `From Worca ${f.id} · exported 1 Jan 2026`, fingerprint: 'fp-found' });
  gh.answers.updateTicket = () => ({ key: 'Octo/Shop#9', url: `${GH_URL}/9`, fingerprint: 'fp-after' });
  const r = await ghExport(f.seq, { mode: 'create' }, { ...dg, now: () => new Date(Date.now() + 121_000) });
  assert.deepEqual([r.action, r.key], ['updated', 'Octo/Shop#9']);
  assert.equal(ghOps('createTicket').length, 1, 'no second issue');
  assert.equal(getExportLink(f.seq).key, 'Octo/Shop#9');
}));

test('a pasted link is saved under the key GitHub writes when the cases agree, else as pasted; the repository follows the canonical key', () => withGithub(async () => {
  await ghSetup();
  const f = ghFeature();
  gh.answers.linkKey = (o) => ({ key: o.args.url.endsWith('/5') ? 'octo/shop#5' : 'octo/shop#6' });
  gh.answers.updateTicket = (o) => ({ key: o.args.key === 'octo/shop#5' ? 'Octo/Shop#5' : 'Other#6', url: `${GH_URL}/5`, fingerprint: 'fp-x' });
  await ghExport(f.seq, { mode: 'update', link: { url: `${GH_URL}/5`, ...GH_CONN } });
  assert.deepEqual([getExportLink(f.seq).key, getExportLink(f.seq).trackerProject], ['Octo/Shop#5', 'Octo/Shop']);
  const g = ghFeature('Other');
  await ghExport(g.seq, { mode: 'update', link: { url: `${GH_URL}/6`, ...GH_CONN } });
  assert.equal(getExportLink(g.seq).key, 'octo/shop#6');
}));

const storedChoice = (kind, project, issueType = '') => getJiraChoice({ ...GH_SCOPE, ...GH_CONN, trackerProject: project, kind, issueType });
const remember = (kind, project, choice) => rememberChoice(kind, choiceKeyFor(kind, { scope: GH_SCOPE, conn: GH_CONN, project, issueType: 'ignored' }, GH_RULES), choice);

test('T6.15: a remembered value the fresh lists no longer have is dropped from the view and from the stored row', () => withGithub(async () => {
  const f = ghFeature();
  remember('existing', 'Octo/Shop', { map: { goal: '@comment' }, values: { 'gh-labels': ['gone', 'bug'], 'gh-milestone': '3' } });
  const v = await exportFieldsView(f.seq, { mode: 'existing', ...GH_CONN, key: 'Octo/Shop#5' }, dg);
  assert.deepEqual(v.remembered, { map: { goal: '@comment' }, values: { 'gh-labels': ['bug'], 'gh-milestone': '3' } });
  assert.deepEqual(storedChoice('existing', 'octo/shop'), { map: { goal: '@comment' }, values: { 'gh-labels': ['bug'], 'gh-milestone': '3' } }, 'rewritten, the map as it was');
}));

test('T6.15b: a failed read prunes nothing and leaves the stored row alone', () => withGithub(async () => {
  const f = ghFeature();
  remember('existing', 'Octo/Shop', { map: {}, values: { 'gh-labels': ['gone', 'bug'] } });
  const was = JSON.stringify(storedChoice('existing', 'octo/shop'));
  gh.answers.exportFields = () => { throw new PluginOpError('plugin', 'boom'); };
  const v = await exportFieldsView(f.seq, { mode: 'existing', ...GH_CONN, key: 'Octo/Shop#5' }, dg);
  assert.deepEqual([v.readFailed, v.remembered.values], [true, {}]);
  assert.equal(JSON.stringify(storedChoice('existing', 'octo/shop')), was);
}));

test('T6.15c: a value of a partial list (allowedCut) is kept and nothing is written back', () => withGithub(async () => {
  const f = ghFeature();
  gh.read.settable.push({ id: 'gh-assignees', name: 'Assignees', kind: 'list', multi: true, allowed: [{ value: 'ann', label: 'ann' }], allowedCut: true });
  remember('existing', 'Octo/Shop', { map: {}, values: { 'gh-assignees': ['zed'] } });
  const was = JSON.stringify(storedChoice('existing', 'octo/shop'));
  const v = await exportFieldsView(f.seq, { mode: 'existing', ...GH_CONN, key: 'Octo/Shop#5' }, dg);
  assert.deepEqual(v.remembered.values, { 'gh-assignees': ['zed'] });
  assert.equal(JSON.stringify(storedChoice('existing', 'octo/shop')), was);
}));

test('T6.15d: a choice remembered through Octo/Shop is found for octo/shop, directly and through the latest-mapping fallback', () => withGithub(async () => {
  const f = ghFeature();
  remember('new', 'Octo/Shop', { map: { goal: '@skip' }, values: { 'gh-labels': ['bug'] } });
  assert.ok(storedChoice('new', 'octo/shop'), 'stored under the lower-cased repository, no issue type');
  const direct = await exportFieldsView(f.seq, { mode: 'new', ...GH_CONN, project: 'octo/shop' }, dg);
  assert.deepEqual(direct.remembered, { map: { goal: '@skip' }, values: { 'gh-labels': ['bug'] } });
  const other = ghFeature('Other');
  remember('existing', 'Octo/Shop', { map: { actors: '@skip' } });
  const through = await exportFieldsView(other.seq, { mode: 'existing', ...GH_CONN, key: 'octo/shop#1' }, dg);
  assert.deepEqual(through.remembered.map, { actors: '@skip' });
}));

test('T6.15e: remembered values belong to their own kind: an existing choice\'s values never fill a new issue, nor the reverse', () => withGithub(async () => {
  const f = ghFeature();
  remember('existing', 'Octo/Shop', { map: { goal: '@skip' }, values: { 'gh-labels': ['bug'] } });
  const made = await exportFieldsView(f.seq, { mode: 'new', ...GH_CONN, project: 'octo/shop' }, dg);
  assert.deepEqual(made.remembered, { map: { goal: '@skip' }, values: {} }, 'the map falls back, the values do not');
  const ex = await exportFieldsView(f.seq, { mode: 'existing', ...GH_CONN, key: 'Octo/Shop#5' }, dg);
  assert.deepEqual(ex.remembered.values, { 'gh-labels': ['bug'] });
  remember('new', 'Octo/Shop', { map: {}, values: { 'gh-milestone': '3' } });
  assert.deepEqual((await exportFieldsView(f.seq, { mode: 'existing', ...GH_CONN, key: 'Octo/Shop#5' }, dg)).remembered.values, { 'gh-labels': ['bug'] });
  assert.deepEqual((await exportFieldsView(f.seq, { mode: 'new', ...GH_CONN, project: 'octo/shop' }, dg)).remembered.values, { 'gh-milestone': '3' });
}));

test('remember: a send stores the mapping and the settable values, never a clear; a read that failed stores nothing', () => withGithub(async () => {
  await ghSetup();
  const f = ghFeature();
  await ghExport(f.seq, { mode: 'create', remember: true, mapping: { goal: '@skip' }, extra: { 'gh-labels': ['bug'], 'gh-milestone': '3' } });
  assert.deepEqual(storedChoice('new', 'octo/shop'), { map: { goal: '@skip' }, values: { 'gh-labels': ['bug'], 'gh-milestone': '3' } });
  gh.read.settable[1].current = '3';
  await ghExport(f.seq, { mode: 'update', remember: true, force: true, extra: { 'gh-milestone': null, 'gh-labels': ['a'] } });
  assert.deepEqual(storedChoice('existing', 'octo/shop'), { map: {}, values: { 'gh-labels': ['a'] } });
  const g = ghFeature('Failing');
  gh.answers.exportFields = () => { throw new PluginOpError('plugin', 'boom'); };
  const before = JSON.stringify(storedChoice('new', 'octo/shop'));
  await ghExport(g.seq, { mode: 'create', remember: true, extra: { 'gh-labels': ['a'] } });
  assert.equal(JSON.stringify(storedChoice('new', 'octo/shop')), before);
}));

// The runner force-exits a file as soon as its last test ends. With this many tests the last events were still queued on its pipe and
// were lost (a summary that counted fewer tests than ran), so the file ends with a beat that lets them drain.
after(() => new Promise((r) => setTimeout(r, 500)));
