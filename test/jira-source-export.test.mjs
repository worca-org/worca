import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import createTaskSource from '../plugins/jira-source/connector/index.mjs';
import { startFakeJira } from './helpers/fake-jira.mjs';

const open = [];
after(async () => { for (const j of open) await j.close(); });
async function site(o = {}) {
  const jira = await startFakeJira(o);
  open.push(jira);
  const cloud = (o.deployment || 'cloud') === 'cloud';
  const map = new Map();
  const logs = [];
  const ctx = { apiVersion: 5, profile: 'acme', log: (level, msg) => { logs.push(`${level} ${msg}`); },
    config: { baseUrl: jira.base, email: cloud ? 'ann@acme.test' : '', token: o.token || 'tok', transitionOnComplete: o.done ?? 'Done' },
    state: { map, get: async (k) => map.get(k) ?? null, set: async (k, v) => { map.set(k, v); } } };
  return { jira, logs, src: createTaskSource(ctx, o.afterKeyTimeoutMs ? { afterKeyTimeoutMs: o.afterKeyTimeoutMs } : {}) };
}
const DESC = '## Goal\n\nCancel before it ships.\n\nMeasure: fewer calls\n\n## Acceptance criteria\n\n- R-po-1 Cancel while unpaid\n\nFrom Worca FEAT-7 · exported 26 Oct 2026\n';
const TICKET = { project: 'SHOP', issueType: '10001', title: 'Cancel an order before it ships', description: DESC, labels: ['worca', 'worca-FEAT-7'],
  priority: '3', criteria: { target: 'description' } };
const BOTH = ['cloud', 'datacenter'];

test('once Jira made the issue or took the edit nothing throws: a refused property PUT and a failed read-back still answer the key', async () => {
  const { jira, src } = await site({ deployment: 'datacenter', refuseProperties: true, refusePropertyPut: true });
  const r = await src.createTicket({ ticket: { ...TICKET, marker: 'rexp_0123456789ab' } });
  assert.deepEqual([r.key, r.url, jira.issues.size], ['SHOP-101', `${jira.base}/browse/SHOP-101`, 1], 'one issue and its key');
  assert.match(r.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal('worca.export' in jira.issues.get('SHOP-101').properties, false, 'the marker could not be stored; the host links the key anyway');
  const other = await site({ failReadBack: true });
  const made = await other.src.createTicket({ ticket: { ...TICKET, marker: 'rexp_0123456789ab' } });
  assert.deepEqual([made.key, made.fingerprint, other.jira.issues.size], ['SHOP-101', null, 1]);
  const upd = await other.src.updateTicket({ key: 'SHOP-101', ticket: { ...TICKET, title: 'Cancel an order' } });
  assert.deepEqual([upd.key, upd.fingerprint, other.jira.issues.get('SHOP-101').fields.summary], ['SHOP-101', null, 'Cancel an order'],
    'a completed edit is not reported as a failure');
});

test('no token and no Authorization value in a log, a thrown message or an answer, on success and failure paths', async () => {
  const token = 'S3cr3t-T0ken-9f8e7d6c';
  const seen = [];
  const keep = async (p) => { try { seen.push(JSON.stringify(await p) ?? 'undefined'); } catch (e) { seen.push(`${e?.kind} ${e?.message} ${e?.stack}`); } };
  for (const deployment of BOTH) {
    const runs = [
      await site({ deployment, token }),
      await site({ deployment, token, refuseProperties: true, refusePropertyPut: true, failReadBack: true }),
      await site({ deployment, token, refuseToken: true }),
      await site({ deployment, token, requiredField: { id: 'customfield_10050', name: 'Team' } }),
      await site({ deployment, token, refuseOnUpdate: { id: 'summary', message: 'Summary is too long.' } }),
      await site({ deployment, token, fail: { method: 'POST', path: '/rest/api/2/issue/SHOP-101/comment', status: 403, body: { errorMessages: ['No.'] } } }),
      await site({ deployment, token, fail: { method: 'GET', path: '/rest/api/2/issue/createmeta/SHOP/issuetypes', status: 500, body: {} } }),
      await site({ deployment, token, refuseProperties: true, hangPropertyPut: true, afterKeyTimeoutMs: 100 }),
    ];
    for (const { src } of runs) {
      await keep(src.exportOptions({}));
      await keep(src.exportOptions({ project: 'SHOP', issueType: '10001' }));
      await keep(src.createTicket({ ticket: { ...TICKET, marker: 'rexp_0123456789ab' } }));
      await keep(src.updateTicket({ key: 'SHOP-101', ticket: { ...TICKET, title: 'Cancel an order' } }));
      await keep(src.updateTicket({ key: 'SHOP-999', ticket: TICKET }));
      await keep(src.commentTicket({ key: 'SHOP-101', body: 'x' }));
      await keep(src.ticketState({ key: 'SHOP-101' }));
      await keep(src.findTicket({ project: 'SHOP', label: 'worca-FEAT-7', marker: 'rexp_0123456789ab' }));
    }
    for (const { logs } of runs) seen.push(...logs);
    const header = runs[0].jira.requests.find((q) => q.path !== '/rest/api/2/serverInfo').auth;
    assert.ok(header && header.length > 12, `${deployment}: the requests did carry the token`);
    const text = seen.join('\n');
    for (const secret of [token, header, header.split(' ')[1]]) assert.equal(text.includes(secret), false, `${deployment}: a secret leaked`);
  }
  assert.ok(seen.some((x) => /^warn /.test(x)) && seen.some((x) => /^auth /.test(x)) && seen.some((x) => /Jira refused the request/.test(x)), 'the failure paths ran');
});
