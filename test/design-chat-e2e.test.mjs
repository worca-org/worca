import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bootDesignChat } from './helpers/design-chat-boot.mjs';

const { call, openWs, waitFrame, settled, mod } = await bootDesignChat(after, { writesSettingsInItsTempHome: true });
const { distDir } = await import('../src/core/design/paths.mjs');
const MODEL = { model: 'claude-opus-5-5', effort: 'high' };
let d; const frames = [];
after(() => mod._testing.ctx.designBuilds.settled());

test('first build: chat → engine → page, with no AI after it', async () => {
  const ws = await openWs((f) => frames.push(f));
  const made = await call('POST', '/api/design', { kind: 'web', title: 'ShipRadar' });
  d = made.body;
  const r = await call('POST', `/api/ask/threads/${d.threadId}/messages`, { text: 'A landing page for ShipRadar', ...MODEL, design: { designId: d.design.id, pins: [] } });
  assert.equal(r.status, 202);
  await waitFrame(frames, (f) => f.type === 'design-build' && f.designId === d.design.id && f.status === 'done', 60000);
  const types = frames.filter((f) => f.designId === d.design.id).map((f) => f.type);
  for (const t of ['design-plan', 'design-agent', 'design-section', 'design-file']) assert.ok(types.includes(t), t);
  assert.match(readFileSync(join(distDir(d.design.id), 'index.html'), 'utf8'), /data-section=/);
  const snap = await settled(d.threadId);
  const card = snap.messages.flatMap((m) => m.blocks || []).find((b) => b.card?.type === 'design-round');
  assert.deepEqual([card.state, card.card.baseVersion, card.card.version, card.card.round], ['done', 0, 1, 1]);
  assert.deepEqual(snap.messages.map((m) => m.role), ['user', 'assistant'], 'no AI turn after the build');
  ws.close();
});
test('change round: a pin names one section, and only its builder runs', async () => {
  frames.length = 0;
  const ws = await openWs((f) => frames.push(f));
  const version = (await call('GET', `/api/design/${d.design.id}`)).body.design.version;
  const pin = { id: 'hero', path: 'section > h1', tag: 'h1', text: 'Ship', html: '<h1>Ship</h1>' };
  const plan = (await call('GET', `/api/design/${d.design.id}`)).body.plan;
  pin.id = plan.sections[0].id;
  await call('POST', `/api/ask/threads/${d.threadId}/messages`, { text: 'Make this bolder', ...MODEL, design: { designId: d.design.id, pins: [pin] } });
  await waitFrame(frames, (f) => f.type === 'design-build' && f.designId === d.design.id && f.status === 'done', 60000);
  const agents = new Map(frames.filter((f) => f.type === 'design-agent').map((f) => [f.agentId, f]));
  assert.equal(agents.size, 1);
  assert.deepEqual([[...agents.values()][0].role, [...agents.values()][0].sectionId], ['builder', pin.id]);
  const snap = await settled(d.threadId);
  const last = snap.messages.flatMap((m) => m.blocks || []).filter((b) => b.card?.type === 'design-round').at(-1);
  assert.deepEqual([last.state, last.card.baseVersion, last.card.version], ['done', version, version + 1]);
  ws.close();
});

