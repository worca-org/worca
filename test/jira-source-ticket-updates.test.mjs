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
    config: { baseUrl: jira.base, email: cloud ? 'ann@acme.test' : '', token: 'tok', transitionOnComplete: o.done ?? '' },
    state: { map, get: async (k) => map.get(k) ?? null, set: async (k, v) => { map.set(k, v); } } };
  return { jira, logs, src: createTaskSource(ctx) };
}
const st = (id, name, key) => ({ id, name, statusCategory: { key } });
const S = { open: st('1', 'Open', 'new'), prog: st('3', 'In Progress', 'indeterminate'), review: st('4', 'In Review', 'indeterminate'),
  done: st('10001', 'Done', 'done'), closed: st('6', 'Closed', 'done'), resolved: st('10012', 'Resolved', 'done'),
  wontdo: st('10010', "Won't Do", 'done'), wontfix: st('10011', 'Won’t Fix', 'done'), dup: st('10013', 'Duplicate', 'done'),
  notplanned: st('10014', 'Not planned', 'done') };
const STATUSES = { SHOP: [[S.open, S.prog, S.done, S.wontdo], [S.open, S.resolved, S.wontfix, S.dup, S.notplanned]] };

const tr = (id, name, to, fields) => ({ id, name, to, ...(fields ? { fields } : {}) });
const RESULT = { status: 'completed', summary: 'done', links: [{ title: 'Pull request', url: 'https://github.com/acme/shop/pull/5' }], inputs: { writeBack: 'yes' } };
async function report(move, { from = S.prog, transitions = [], deployment = 'cloud', ...more } = {}) {
  const { jira, src, logs } = await site({ deployment, projectStatuses: STATUSES, transitionSeed: [{ key: 'SHOP-12', project: 'SHOP', status: from, transitions }], ...more });
  const out = await src.reportResult('SHOP-12', { ...RESULT, move });
  const i = jira.issues.get('SHOP-12');
  return { out, comment: i.comments.at(-1), posts: jira.requests.filter((r) => r.method === 'POST' && /\/transitions$/.test(r.path)),
    reads: jira.requests.filter((r) => r.method === 'GET' && /\/transitions$/.test(r.path)), status: i.fields.status, jira, logs };
}

test('Any Done status never takes a cancelled one; with none, or when it is already done, the ticket does not move', async () => {
  const only = await report({ category: 'done' }, { from: S.review, transitions: [tr('81', "Won't do", S.wontdo), tr('82', 'Duplicate', S.dup), tr('83', 'Dup again', S.dup)] });
  assert.deepEqual([only.posts.length, only.out.moved, only.out.transitioned], [0, null, false]);
  const none = await report({ category: 'done' }, { from: S.review, transitions: [tr('11', 'Start', S.prog)] });
  assert.deepEqual([none.posts.length, none.out.moved], [0, null]);
  const already = await report({ category: 'done' }, { from: S.closed, transitions: [tr('71', 'Finish', S.done)] });
  assert.deepEqual([already.reads.length, already.posts.length], [0, 0]);
  const wontdo = await report({ category: 'done' }, { from: S.wontdo });
  assert.equal(wontdo.posts.length, 0);
});

