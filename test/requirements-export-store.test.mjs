// test/requirements-export-store.test.mjs — the export setup per scope, the ticket link per feature and the `export` turn
// (plans/requirements-a6-design.md §3, D2, D7, D10, D12).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { getDb, migrate, SCHEMA_VERSION } from '../src/core/db.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import {
  createFeature, appendTurn, listTurns, getExportSetup, upsertExportSetup, setExportSetupDoneStatus, getExportLink, setPendingExport,
  saveExportLink, clearPendingExport, deleteExportLink, getJiraChoice, putJiraChoice, latestMappingFor,
} from '../src/core/requirements/store.mjs';
import { TURN_KINDS } from '../src/core/requirements/spec.mjs';
import { buildRoundPrompt } from '../src/core/requirements/round.mjs';
import { rememberChoice, choiceKeyFor, choiceProject } from '../src/core/requirements/ticket-choices.mjs';

useTempHome(after, 'worca-req-export-store-');
const CONN = { plugin: 'jira-source', sourceId: 'jira', profile: 'acme' };
const SETUP = { ...CONN, trackerProject: 'SHOP', trackerProjectName: 'SHOP — Shop web', issueType: '10001', issueTypeName: 'Story',
  labels: ['worca'], priority: null, priorityName: null, criteria: { target: 'description' }, doneStatus: 'Done' };
const feature = () => createFeature({ scopeType: 'project', scopeKey: 'shop-1', title: 'Cancel order', description: 'Before it ships' });

test('setup: one per project and one per workspace; saving again updates it and keeps who made it; the done status alone', () => {
  assert.equal(getExportSetup('project', 'shop-1'), null);
  const p = upsertExportSetup({ scopeType: 'project', scopeKey: 'shop-1', ...SETUP }, { by: 'po' });
  assert.deepEqual([p.plugin, p.sourceId, p.profile, p.trackerProject, p.trackerProjectName, p.issueType, p.issueTypeName, p.labels, p.priority,
    p.criteria, p.doneStatus, p.createdBy], ['jira-source', 'jira', 'acme', 'SHOP', 'SHOP — Shop web', '10001', 'Story', ['worca'], null,
    { target: 'description' }, 'Done', 'po']);
  const w = upsertExportSetup({ scopeType: 'workspace', scopeKey: 'shop-1', ...SETUP, trackerProject: 'OPS', trackerProjectName: 'OPS — Operations' });
  assert.equal(w.trackerProject, 'OPS');
  assert.equal(getExportSetup('project', 'shop-1').trackerProject, 'SHOP', 'a workspace with the same key is another scope');
  const again = upsertExportSetup({ scopeType: 'project', scopeKey: 'shop-1', ...SETUP, labels: ['worca', 'web'], priority: '3', priorityName: 'Medium',
    criteria: { target: 'field', field: 'customfield_10070', name: 'Acceptance Criteria' } }, { by: 'ann' });
  assert.deepEqual([again.labels, again.priority, again.priorityName, again.criteria, again.createdBy, again.updatedBy],
    [['worca', 'web'], '3', 'Medium', { target: 'description' }, 'po', 'ann'], 'criteria_json is no longer written (D1)');
  setExportSetupDoneStatus('project', 'shop-1', null);
  assert.equal(getExportSetup('project', 'shop-1').doneStatus, null);
  assert.throws(() => getExportSetup('team', 'x'), /scopeType/);
});

test('link: a pending create has no key yet; clearing it removes the row', () => {
  const f = feature();
  assert.equal(getExportLink(f.seq), null);
  const p = setPendingExport(f.seq, { ...CONN, trackerProject: 'SHOP', marker: 'rexp_000000000001' }, { by: 'po' });
  assert.deepEqual([p.key, p.url, p.pendingMarker, p.plugin, p.profile, p.trackerProject], [null, null, 'rexp_000000000001', 'jira-source', 'acme', 'SHOP']);
  assert.ok(p.pendingAt);
  clearPendingExport(f.seq);
  assert.equal(getExportLink(f.seq), null);
});

test('link: saved; a pending new ticket keeps the current key and connection; clearing keeps the link; delete removes it', () => {
  const f = feature();
  setPendingExport(f.seq, { ...CONN, trackerProject: 'SHOP', marker: 'rexp_000000000002' });
  const spec = { ...f.spec, goal: { text: 'Cancel', measure: 'fewer calls' } };
  const s = saveExportLink(f.seq, { ...CONN, trackerProject: 'SHOP', key: 'SHOP-123', url: 'https://acme.test/browse/SHOP-123',
    createdAt: '2026-10-26T10:42:00.000Z', exportedAt: '2026-10-26T10:42:00.000Z', spec,
    fields: { projectName: 'SHOP — Shop web', issueType: '10001', issueTypeName: 'Story', labels: ['worca'], priority: null, priorityName: null,
      criteria: { target: 'description' } }, fingerprint: 'fp1', junk: 'ignored' }, { by: 'po' });
  assert.deepEqual([s.key, s.url, s.pendingMarker, s.pendingAt, s.fingerprint, s.spec.goal.text, s.fields.issueTypeName, s.updatedBy],
    ['SHOP-123', 'https://acme.test/browse/SHOP-123', null, null, 'fp1', 'Cancel', 'Story', 'po']);
  const pend = setPendingExport(f.seq, { plugin: 'other', sourceId: 'x', profile: null, trackerProject: 'OPS', marker: 'rexp_000000000003' });
  assert.deepEqual([pend.key, pend.plugin, pend.trackerProject, pend.pendingMarker], ['SHOP-123', 'jira-source', 'SHOP', 'rexp_000000000003']);
  clearPendingExport(f.seq);
  assert.deepEqual([getExportLink(f.seq).key, getExportLink(f.seq).pendingMarker], ['SHOP-123', null]);
  const upd = saveExportLink(f.seq, { ...getExportLink(f.seq), exportedAt: '2026-10-27T09:00:00.000Z', fingerprint: 'fp2' });
  assert.deepEqual([upd.createdAt, upd.exportedAt, upd.fingerprint], ['2026-10-26T10:42:00.000Z', '2026-10-27T09:00:00.000Z', 'fp2']);
  assert.equal(deleteExportLink(f.seq), 1);
  assert.equal(getExportLink(f.seq), null);
  assert.equal(deleteExportLink(f.seq), 0);
});

test('turn kind export: stored and listed; a round prompt is byte-identical with or without it', () => {
  assert.ok(TURN_KINDS.includes('export'));
  const f = feature();
  appendTurn(f.seq, { kind: 'round', payload: { questions: [], done: true } });
  const before = buildRoundPrompt({ feature: f, turns: listTurns(f.seq) });
  appendTurn(f.seq, { kind: 'export', payload: { action: 'created', tracker: 'Jira', key: 'SHOP-123', url: 'https://acme.test/browse/SHOP-123',
    at: '2026-10-26T10:42:00.000Z' } }, { by: 'po' });
  const turns = listTurns(f.seq);
  assert.deepEqual([turns.at(-1).kind, turns.at(-1).payload.key, turns.at(-1).by], ['export', 'SHOP-123', 'po']);
  assert.equal(buildRoundPrompt({ feature: f, turns }), before, 'threadText writes no line for an export');
});

// ---- remembered choices (D13, D1a): req_jira_choices ----
const SC = { scopeType: 'project', scopeKey: 'shop-1' };
const KEY = { ...SC, ...CONN, trackerProject: 'SHOP', kind: 'existing', issueType: '' };

test('choices: one row per scope, connection, Jira project, kind and (new only) issue type — nothing crosses (I6)', () => {
  assert.equal(getJiraChoice(KEY), null);
  putJiraChoice(KEY, { map: { acceptance_criteria: 'customfield_1' } }, 'po');
  const others = [
    { ...KEY, scopeType: 'workspace' }, { ...KEY, scopeKey: 'shop-2' }, { ...KEY, profile: 'beta' }, { ...KEY, profile: null },
    { ...KEY, plugin: 'other' }, { ...KEY, sourceId: 'jira2' }, { ...KEY, trackerProject: 'OPS' }, { ...KEY, kind: 'import' },
    { ...KEY, kind: 'new', issueType: '10001' },
  ];
  assert.deepEqual(getJiraChoice(KEY), { map: { acceptance_criteria: 'customfield_1' } });
  for (const k of others) assert.equal(getJiraChoice(k), null, JSON.stringify(k));
  putJiraChoice({ ...KEY, kind: 'new', issueType: '10001' }, { map: { notes: 'f2' } });
  putJiraChoice({ ...KEY, kind: 'new', issueType: '10002' }, { map: { notes: 'f3' } });
  assert.deepEqual(getJiraChoice({ ...KEY, kind: 'new', issueType: '10001' }), { map: { notes: 'f2' } });
  assert.deepEqual(getJiraChoice({ ...KEY, kind: 'new', issueType: '10002' }), { map: { notes: 'f3' } });
  putJiraChoice({ ...KEY, kind: 'import' }, { fields: ['a', 'b'] });
  assert.deepEqual(getJiraChoice({ ...KEY, kind: 'import' }), { fields: ['a', 'b'] });
  putJiraChoice(KEY, { map: { acceptance_criteria: 'customfield_2' } }, 'ann');
  assert.deepEqual(getJiraChoice(KEY), { map: { acceptance_criteria: 'customfield_2' } }, 'an upsert replaces');
  assert.deepEqual(getJiraChoice({ ...KEY, profile: '' }), getJiraChoice({ ...KEY, profile: null }), 'a missing profile is the empty profile');
  assert.throws(() => putJiraChoice({ ...KEY, kind: 'bogus' }, {}), /kind/);
  assert.throws(() => putJiraChoice({ ...KEY, scopeType: 'team' }, {}), /scopeType/);
});

test('latestMappingFor: the existing choice, else the most recent new one, else the seed; a connection or project of its own', () => {
  const scope = { scopeType: 'workspace', scopeKey: 'ws-1' };
  const conn = { ...CONN };
  const base = { ...scope, ...conn, trackerProject: 'SHOP' };
  assert.equal(latestMappingFor(scope, conn, 'SHOP'), null);
  putJiraChoice({ ...base, kind: 'new', issueType: '1' }, { map: { notes: 'old' } });
  getDb().prepare("UPDATE req_jira_choices SET updated_at = '2020-01-01T00:00:00.000Z' WHERE scope_key = 'ws-1'").run();
  putJiraChoice({ ...base, kind: 'new', issueType: '2' }, { map: { notes: 'recent' } });
  assert.deepEqual(latestMappingFor(scope, conn, 'SHOP'), { map: { notes: 'recent' } });
  putJiraChoice({ ...base, kind: 'existing', issueType: '' }, { map: { notes: 'existing' } });
  assert.deepEqual(latestMappingFor(scope, conn, 'SHOP'), { map: { notes: 'existing' } });
  assert.equal(latestMappingFor(scope, { ...conn, profile: 'beta' }, 'SHOP'), null);
  assert.equal(latestMappingFor(scope, conn, 'OPS'), null);
  assert.equal(latestMappingFor({ ...scope, scopeKey: 'ws-2' }, conn, 'SHOP'), null);
});

test('latestMappingFor: with no choice, the legacy criteria field seeds the map (D1a) — from the setup or a link — and is never written back', () => {
  const count = () => getDb().prepare('SELECT COUNT(*) AS n FROM req_jira_choices').get().n;
  const scope = { scopeType: 'project', scopeKey: 'seed-1' };
  const conn = { ...CONN };
  const before = count();
  upsertExportSetup({ ...scope, ...SETUP }, { by: 'po' });
  assert.equal(latestMappingFor(scope, conn, 'SHOP'), null, 'a description setup seeds nothing');
  getDb().prepare("UPDATE req_export_setups SET criteria_json = ? WHERE scope_key = 'seed-1'")
    .run(JSON.stringify({ target: 'field', field: 'customfield_10070', name: 'AC' }));
  assert.deepEqual(latestMappingFor(scope, conn, 'SHOP'), { map: { acceptance_criteria: 'customfield_10070' } });
  assert.equal(latestMappingFor(scope, { ...conn, profile: 'beta' }, 'SHOP'), null, 'the setup is on its own connection');
  assert.equal(latestMappingFor(scope, conn, 'OPS'), null, 'and its own Jira project');
  const f = createFeature({ ...scope, title: 'Linked', description: 'x' });
  saveExportLink(f.seq, { ...CONN, trackerProject: 'SHOP', key: 'SHOP-9', fields: { criteria: { target: 'field', field: 'customfield_20', name: 'Crit' } } });
  assert.deepEqual(latestMappingFor(scope, conn, 'SHOP'), { map: { acceptance_criteria: 'customfield_20' } }, 'a linked ticket\'s field wins');
  saveExportLink(f.seq, { ...CONN, trackerProject: 'SHOP', key: 'SHOP-9', fields: { criteria: { target: 'description' } } });
  assert.deepEqual(latestMappingFor(scope, conn, 'SHOP'), { map: { acceptance_criteria: 'customfield_10070' } }, 'a description link falls to the setup');
  putJiraChoice({ ...scope, ...conn, trackerProject: 'SHOP', kind: 'existing', issueType: '' }, { map: { notes: 'mine' } });
  assert.deepEqual(latestMappingFor(scope, conn, 'SHOP'), { map: { notes: 'mine' } }, 'a remembered choice beats the seed');
  assert.equal(count(), before + 1, 'only the put wrote a row');
});

test('migration: a DB at schema 113 gains req_jira_choices at 114', () => {
  assert.equal(SCHEMA_VERSION, 114);
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec('DROP TABLE req_jira_choices; PRAGMA user_version = 113');
  migrate(db);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 114);
  assert.deepEqual(db.prepare('PRAGMA table_info(req_jira_choices)').all().map((c) => c.name), ['scope_type', 'scope_key', 'plugin', 'source_id',
    'profile', 'tracker_project', 'kind', 'issue_type', 'choice_json', 'updated_by', 'updated_at']);
});

test('a setup saved before D1 still loads with its criteria_json, which a later save leaves alone; a new setup round-trips without criteria', () => {
  const scope = { scopeType: 'project', scopeKey: 'legacy-1' };
  upsertExportSetup({ ...scope, ...SETUP }, { by: 'po' });
  const legacy = JSON.stringify({ target: 'field', field: 'customfield_10070', name: 'Acceptance Criteria' });
  getDb().prepare("UPDATE req_export_setups SET criteria_json = ? WHERE scope_key = 'legacy-1'").run(legacy);
  assert.deepEqual(getExportSetup('project', 'legacy-1').criteria, JSON.parse(legacy), 'an old row loads');
  const saved = upsertExportSetup({ ...scope, ...SETUP, issueType: '10002', issueTypeName: 'Task', criteria: { target: 'description' } }, { by: 'ann' });
  assert.deepEqual([saved.issueType, saved.criteria], ['10002', JSON.parse(legacy)], 'the save writes no criteria: the seed stays');
  const fresh = upsertExportSetup({ scopeType: 'project', scopeKey: 'legacy-2', ...SETUP, criteria: { target: 'field', field: 'x', name: 'x' } });
  assert.deepEqual(fresh.criteria, { target: 'description' }, 'a new row gets the default, whatever the caller passed');
});

test('T6.20: a choice with values round-trips; a repository-scoped key is lower-cased, and a new choice has no issue type', () => {
  const scope = { scopeType: 'project', scopeKey: 'gh-1' };
  const conn = { plugin: 'github-source', sourceId: 'github', profile: null };
  const rules = { repoScoped: true };
  const choice = { map: { goal: '@comment' }, values: { 'gh-labels': ['bug'], 'gh-milestone': '3' } };
  rememberChoice('existing', choiceKeyFor('existing', { scope, conn, project: 'Octo/Shop' }, rules), choice);
  rememberChoice('new', choiceKeyFor('new', { scope, conn, project: 'Octo/Shop', issueType: 'Bug' }, rules), { map: {}, values: { 'gh-labels': ['a'] } });
  assert.deepEqual(getJiraChoice({ ...scope, ...conn, trackerProject: 'octo/shop', kind: 'existing' }), choice);
  assert.equal(getJiraChoice({ ...scope, ...conn, trackerProject: 'Octo/Shop', kind: 'existing' }), null, 'only the lower-cased row exists');
  assert.deepEqual(getJiraChoice({ ...scope, ...conn, trackerProject: 'octo/shop', kind: 'new', issueType: '' }), { map: {}, values: { 'gh-labels': ['a'] } });
  assert.deepEqual(latestMappingFor(scope, conn, choiceProject(rules, 'OCTO/Shop')), { map: { goal: '@comment' } }, 'the fallback is the existing choice\'s map only');
  const rows = getDb().prepare("SELECT tracker_project, kind, issue_type FROM req_jira_choices WHERE scope_key = 'gh-1' ORDER BY kind").all();
  assert.deepEqual(rows.map((r) => [r.tracker_project, r.kind, r.issue_type]), [['octo/shop', 'existing', ''], ['octo/shop', 'new', '']]);
  const jira = { repoScoped: false };
  assert.deepEqual(choiceKeyFor('new', { scope, conn: { plugin: 'jira-source', sourceId: 'jira', profile: 'acme' }, project: 'SHOP', issueType: '10001' }, jira).trackerProject, 'SHOP', 'Jira keeps its case');
});
