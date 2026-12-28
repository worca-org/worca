import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import createTaskSource from '../plugins/jira-source/connector/index.mjs';
import { startFakeJira } from './helpers/fake-jira.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const open = [];
const dirs = [];
after(async () => { for (const j of open) await j.close(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);
const ISSUE = (attachments) => ({ key: 'SHOP-124', project: 'SHOP', projectName: 'Shop web', summary: 'Partial cancel', description: '', rendered: '',
  type: { id: '10001', name: 'Story' }, status: 'In progress', priority: null, updated: '2026-10-25T12:00:00.000+0000', comments: [], custom: {}, attachments });
const SLIP = (over = {}) => ({ id: '10041', filename: 'packing-slip.png', mimeType: 'image/png', size: PNG.length, created: '2026-10-21T09:00:00.000+0000', body: PNG, ...over });
async function site(o = {}, deps = { allowHttpRedirect: true }) {
  const jira = await startFakeJira({ seed: [ISSUE(o.attachments || [SLIP()])], ...o });
  open.push(jira);
  const cloud = (o.deployment || 'cloud') === 'cloud';
  const map = new Map();
  const ctx = { apiVersion: 5, profile: 'acme', log: () => {}, config: { baseUrl: jira.base, email: cloud ? 'ann@acme.test' : '', token: 'tok' },
    state: { map, get: async (k) => map.get(k) ?? null, set: async (k, v) => { map.set(k, v); } } };
  return { jira, src: createTaskSource(ctx, deps) };
}
const dest = () => { const d = tmpDir('worca-jira-dl-'); dirs.push(d); return join(d, 'body.part'); };
const MAX = 25 * 1024 * 1024;

test('a second redirect, a plain-http redirect without the test switch and a content address on another origin are refused; nothing is left at dest', async () => {
  const twice = await site({ redirectTwice: true });
  const a = dest();
  await assert.rejects(twice.src.downloadAttachment({ key: 'SHOP-124', id: '10041', maxBytes: MAX, dest: a }), (e) => e.kind === 'plugin');
  assert.equal(existsSync(a), false);
  const strict = await site({}, {});
  const b = dest();
  await assert.rejects(strict.src.downloadAttachment({ key: 'SHOP-124', id: '10041', maxBytes: MAX, dest: b }), (e) => e.kind === 'plugin');
  assert.equal(strict.jira.media.requests.length, 0, 'an http address off the site is never asked');
  assert.equal(existsSync(b), false);
  const elsewhere = await site({ contentElsewhere: true });
  const c = dest();
  await assert.rejects(elsewhere.src.downloadAttachment({ key: 'SHOP-124', id: '10041', maxBytes: MAX, dest: c }), (e) => e.kind === 'plugin');
  assert.equal(elsewhere.jira.media.requests.length, 0, 'a content address on another origin is refused before any request');
  assert.equal(existsSync(c), false);
});

