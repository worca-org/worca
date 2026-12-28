import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const app = useSharedApp({ before, beforeEach, after });
const PROJECT = { key: 'site-00000001', name: 'site', path: '/w/site', exists: true };
const LIMITS = { dailyRuns: 10, maxCostUsd: 5, maxConcurrent: 1 };
const reply = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const rule = (id, action, limits) => ({ id, origin: 'rule', event: action === 'review' ? 'pr.opened' : 'issue.opened', action, enabled: true,
  workflowId: null, filter: {}, options: {}, limits });
const fetchHandler = (url, opts) => {
  const path = url.split('?')[0];
  if (path === '/api/projects') return reply({ projects: [PROJECT] });
  if (path === '/api/automations') {
    return reply({ rules: [rule('rv', 'review', { ...LIMITS, monthlyBudgetUsd: 50 }), rule('pr', 'propose', LIMITS)], events: [], autoHandle: {},
      defaultLimits: LIMITS, repo: 'o/r', webhook: {} });
  }
  if (path === '/api/workflows') return reply({ workflows: [{ id: 'wf_default', name: 'Default' }] });
  if (path === '/api/guardrails') return reply({ guardrails: [{ id: 'secure', name: 'Strict' }, { id: 'confined', name: 'Confined' }] });
  if (path.startsWith('/api/automations/rules')) return reply({ ok: true, rule: {} });
  return null;
};

const fieldOf = (start) => [...app.document.querySelectorAll('#confirm-fields label')].find((l) => l.textContent.startsWith(start));
const input = (start) => fieldOf(start).parentElement.querySelector('input');
const sent = (method) => app.calls.filter((c) => c.opts.method === method && c.url.startsWith('/api/automations/rules')).map((c) => JSON.parse(c.opts.body));

async function openAutomations() {
  await app.fresh({ fetchHandler, level: 'advanced' });
  app.recv({ type: 'projects', projects: [PROJECT] });
  app.go('projects/site-00000001/automations');
  await app.settle(12);
}
const click = async (label, scope = app.document) => {
  [...scope.querySelectorAll('button')].find((b) => b.textContent === label).click();
  await app.settle(6);
};

test('Add rule: the monthly budget field is sent in limits only for "review it"', async () => {
  await openAutomations();
  await click('Add rule');
  assert.ok(fieldOf('Monthly review budget (USD, for "review it")'));
  const when = fieldOf('When').parentElement.querySelector('select');
  when.value = 'pr.opened:review';
  input('Monthly review budget').value = '40';
  await click('Add rule', app.document.querySelector('#confirm-modal'));
  assert.equal(sent('POST')[0].limits.monthlyBudgetUsd, '40');

  await click('Add rule');
  fieldOf('When').parentElement.querySelector('select').value = 'issue.opened:propose';
  input('Monthly review budget').value = '40';
  await click('Add rule', app.document.querySelector('#confirm-modal'));
  assert.equal('monthlyBudgetUsd' in sent('POST')[1].limits, false);

  await click('Add rule');
  fieldOf('When').parentElement.querySelector('select').value = 'pr.opened:review';
  await click('Add rule', app.document.querySelector('#confirm-modal'));
  assert.equal('monthlyBudgetUsd' in sent('POST')[2].limits, false, 'empty: no budget');
});

test('Edit limits: a review rule shows the budget and an empty value clears it; a propose rule has no budget field', async () => {
  await openAutomations();
  const editFor = (id) => app.document.querySelector(`[data-rule="${id}"] .automations-limits button`);
  editFor('rv').click();
  await app.settle(6);
  assert.equal(input('Monthly review budget').value, '50');
  input('Monthly review budget').value = '';
  await click('Save limits');
  assert.equal(sent('PATCH')[0].limits.monthlyBudgetUsd, '');

  editFor('pr').click();
  await app.settle(6);
  assert.equal(fieldOf('Monthly review budget'), undefined);
  await click('Save limits');
  assert.equal('monthlyBudgetUsd' in sent('PATCH')[1].limits, false);
});
