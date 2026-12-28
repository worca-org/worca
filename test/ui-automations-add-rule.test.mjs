import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const app = useSharedApp({ before, beforeEach, after });
const PROJECT = { key: 'site-00000001', name: 'site', path: '/w/site', exists: true };
const reply = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const fetchHandler = (url) => {
  const path = url.split('?')[0];
  if (path === '/api/projects') return reply({ projects: [PROJECT] });
  if (path === '/api/automations') return reply({ rules: [], events: [], autoHandle: {}, defaultLimits: { dailyRuns: 10, maxCostUsd: 5, maxConcurrent: 1 }, repo: 'o/r', webhook: {} });
  if (path === '/api/workflows') return reply({ workflows: [{ id: 'wf_default', name: 'Default' }, { id: 'wf_mine', name: 'Mine' }] });
  if (path === '/api/guardrails') return reply({ guardrails: [{ id: 'secure', name: 'Strict' }, { id: 'confined', name: 'Confined' }] });
  return null;
};

async function openAddRule() {
  await app.fresh({ fetchHandler, level: 'advanced' });
  app.recv({ type: 'projects', projects: [PROJECT] });
  app.go('projects/site-00000001/automations');
  await app.settle(12);
  [...app.document.querySelectorAll('button')].find((b) => b.textContent === 'Add rule').click();
  await app.settle(6);
  assert.ok(app.document.body.textContent.includes('Trigger label'), 'the dialog is open');
  return [...app.document.querySelectorAll('label')];
}

test('Add rule offers the guardrail sets with Confined chosen, the reply workflow field and the PR comments label', async () => {
  const labels = await openAddRule();
  const field = (start) => labels.find((l) => l.textContent.startsWith(start));
  assert.equal(field('Guardrail set (for "review it"').parentElement.querySelector('select').value, 'confined');
  assert.ok(field('Answer review threads with'));
  assert.ok(field('Run again on new comments (issues: run a workflow; PRs: review again and answer review threads)'));
  assert.ok(labels.every((l) => !l.textContent.includes('Labs')));
});

test('Add rule: the reply picker offers None and the reply-capable workflows, not Default; the workflow picker keeps Default', async () => {
  const labels = await openAddRule();
  const select = (start) => labels.find((l) => l.textContent.startsWith(start)).parentElement.querySelector('select');
  const reply = select('Answer review threads with');
  assert.deepEqual([...reply.options].map((o) => o.value), ['none', 'wf_mine']);
  assert.equal(reply.value, 'none');
  assert.ok([...select('Workflow (for').options].some((o) => o.value === 'wf_default'));
});
