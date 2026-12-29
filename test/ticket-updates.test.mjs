import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { writeTicketUpdates } from '../src/core/plugin-config.mjs';
import { moveFor } from '../src/core/ticket-updates.mjs';

useTempHome(after, 'worca-tu-rules-');
const prevFlags = process.env.WORCA_FLAGS;
after(() => { if (prevFlags === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = prevFlags; });
const flag = (on) => { process.env.WORCA_FLAGS = on ? 'ticketUpdates' : '-ticketUpdates'; };

const ALL = (target) => ({ project: '', moment: 'finished', target });
const RULE = (project, label, target) => ({ project, label, moment: 'finished', target });
const RESOLVED = { kind: 'status', value: '10012', label: 'Resolved', category: 'done' };
const SAVED = {
  projects: [{ value: 'SHOP', label: 'Shop' }, { value: 'CRM', label: 'Customer portal' }],
  rules: [ALL({ kind: 'category', value: 'done' }), RULE('SHOP', 'Shop', RESOLVED), RULE('CRM', 'Customer portal', { kind: 'none' })],
  savedAt: '2026-10-29T10:42:00.000Z', savedBy: 'local',
};
writeTicketUpdates('jira-source', 'acme', 'jira', SAVED);
writeTicketUpdates('jira-source', 'norule', 'jira', { projects: [], rules: [RULE('SHOP', 'Shop', RESOLVED)] });
writeTicketUpdates('jira-source', 'typed', 'jira', { projects: [], rules: [ALL({ kind: 'typed', value: 'Resolve' })] });
const AT = { plugin: 'jira-source', sourceId: 'jira', profile: 'acme' };

test('a finished run moves its ticket by the project\'s own rule, else by the rule for all projects, and a failed run never', async () => {
  flag(true);
  await checkRows([
    { name: "the ticket's project rule wins", run: () => assert.deepEqual(moveFor({ ...AT, project: 'SHOP', status: 'completed' }), { status: '10012', name: 'Resolved' }) },
    { name: "a project rule of Don't move", run: () => assert.deepEqual(moveFor({ ...AT, project: 'CRM', status: 'completed' }), { none: true }) },
    { name: 'a project without a rule: All projects', run: () => assert.deepEqual(moveFor({ ...AT, project: 'OPS', status: 'completed' }), { category: 'done' }) },
    { name: 'no project (a row from before this change): All projects', run: () => {
      assert.deepEqual(moveFor({ ...AT, project: '', status: 'completed' }), { category: 'done' });
      assert.deepEqual(moveFor({ ...AT, status: 'completed' }), { category: 'done' });
    } },
    { name: 'no record: undefined (legacy)', run: () => assert.equal(moveFor({ ...AT, profile: 'beta', project: 'SHOP', status: 'completed' }), undefined) },
    { name: 'a run that did not finish successfully: none, once rules exist', run: () => {
      assert.deepEqual(moveFor({ ...AT, project: 'SHOP', status: 'failed' }), { none: true });
      assert.deepEqual(moveFor({ ...AT, project: 'SHOP', status: 'needs-human' }), { none: true });
    } },
    { name: 'typed carried over: status without a name', run: () => assert.deepEqual(moveFor({ ...AT, profile: 'typed', status: 'completed' }), { status: 'Resolve' }) },
    { name: 'a hand-edited record without an All projects rule: none, for any project (fails closed)', run: () => {
      assert.deepEqual(moveFor({ ...AT, profile: 'norule', project: 'OPS', status: 'completed' }), { none: true });
      assert.deepEqual(moveFor({ ...AT, profile: 'norule', status: 'completed' }), { none: true });
    } },
    { name: 'no profile reads the default bucket (empty here)', run: () => assert.equal(moveFor({ plugin: 'jira-source', sourceId: 'jira', status: 'completed' }), undefined) },
  ]);
  flag(false);
  assert.equal(moveFor({ ...AT, project: 'SHOP', status: 'completed' }), undefined, 'flag off: saved rules are ignored');
});
