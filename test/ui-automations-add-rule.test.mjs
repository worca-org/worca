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
  if (path === '/api/workflows') return reply({ workflows: [{ id: 'wf_mine', name: 'Mine' }] });
  if (path === '/api/guardrails') return reply({ guardrails: [{ id: 'secure', name: 'Strict' }, { id: 'confined', name: 'Confined' }] });
  return null;
};

async function openAddRule(prReview) {
  await app.fresh({ fetchHandler, flags: { prReview }, level: 'advanced' });
  app.recv({ type: 'projects', projects: [PROJECT] });
  app.go('projects/site-00000001/automations');
  await app.settle(12);
  [...app.document.querySelectorAll('button')].find((b) => b.textContent === 'Add rule').click();
  await app.settle(6);
  assert.ok(app.document.body.textContent.includes('Trigger label'), 'the dialog is open');
  return [...app.document.querySelectorAll('label')].find((l) => l.textContent.startsWith('Guardrail set (for "review it"'))?.parentElement.querySelector('select');
}

test('Add rule offers the guardrail sets with Confined chosen when PR review is on, and not when it is off', async () => {
  assert.equal((await openAddRule(true)).value, 'confined');
  assert.equal(await openAddRule(false), undefined);
});
