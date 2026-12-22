// test/ui-team-branch-ui.test.mjs — the parts Team policy and Team metrics share (ui/public/team-branch-ui.mjs): what each
// builder draws, and that the two pages' dialogs and empty states are drawn with them (jsdom, no app).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { code, dot, emptyState, radioCard, ref, repoField, withRef } from '../ui/public/team-branch-ui.mjs';
import { renderPolicyEmptyState, renderPolicyEnableDialogBody } from '../ui/public/team-policy-view.mjs';
import { renderEnableDialogBody } from '../ui/public/team-metrics-surfaces.mjs';
import { renderTmEmptyState } from '../ui/public/team-metrics-view.mjs';

const doc = new JSDOM('<!doctype html><body></body>').window.document;

/** The markup `node` holds, a fragment included. */
const html = (node) => { const box = doc.createElement('div'); box.append(node); return box.innerHTML; };

test('dot, code and ref: the tone is a class, the name and the branch are text', () => {
  assert.equal(html(dot(doc, 'amber')), '<span class="dot tm-dot amber" aria-hidden="true"></span>');
  assert.equal(html(code(doc, '<worca>')), '<code class="mono">&lt;worca&gt;</code>');
  assert.equal(html(ref(doc, 'acme/gateway')), '<b class="ref mono">acme/gateway</b>');
});

test('withRef: every occurrence of the name is marked, and a text without it stays plain', () => {
  const name = '<b class="ref mono">acme/x</b>';
  assert.equal(html(withRef(doc, 'follows acme/x', 'acme/x')), `follows ${name}`);
  assert.equal(html(withRef(doc, 'acme/x, then acme/x again', 'acme/x')), `${name}, then ${name} again`);
  assert.equal(html(withRef(doc, 'home', 'acme/x')), 'home');
  for (const none of [null, undefined, '']) assert.equal(html(withRef(doc, 'off', none)), 'off');
  assert.equal(html(withRef(doc, null, 'acme/x')), 'null', 'any value is read as its text');
});

test('radioCard: the choice, its words and its two states', () => {
  const plain = radioCard(doc, { name: 'tp-where', value: 'here', checked: true, title: 'Here', body: ['Writes ', { code: 'worca-policy' }, '.'] });
  assert.equal(plain.className, 'radio-card on');
  const input = plain.querySelector('input');
  assert.deepEqual([input.type, input.name, input.value, input.checked, input.disabled], ['radio', 'tp-where', 'here', true, false]);
  assert.equal(html(plain.querySelector('.radio-card-text')),
    '<span class="radio-card-text"><b>Here</b><small class="hint">Writes <code class="mono">worca-policy</code>.</small></span>');
  const off = radioCard(doc, { name: 'tm-where', value: 'delegate', checked: undefined, disabled: true, title: 'There', body: [] });
  assert.equal(off.className, 'radio-card disabled');
  assert.deepEqual([off.querySelector('input').checked, off.querySelector('input').disabled], [false, true]);
});

test('repoField: the prefix names the field and its hook, and the label points at it', () => {
  const field = repoField(doc, 'tp', 'acme/billing');
  const input = field.querySelector('input');
  assert.equal(field.querySelector('label').htmlFor, 'tp-repo-input');
  assert.deepEqual([input.id, input.className, input.type, input.value, input.placeholder], ['tp-repo-input', 'input mono tp-repo', 'text', 'acme/billing', 'owner/name']);
  assert.deepEqual([input.getAttribute('spellcheck'), input.getAttribute('autocomplete')], ['false', 'off']);
  assert.equal(repoField(doc, 'tm', null).querySelector('#tm-repo-input.tm-repo').value, '');
});

test('each dialog asks for the repository under its own name', () => {
  const ask = { project: { name: 'billing' }, origin: null, repoInput: true, repo: 'acme/billing' };
  const policy = renderPolicyEnableDialogBody(ask, { doc });
  const metrics = renderEnableDialogBody(ask, { doc });
  assert.equal(policy.querySelector('label[for="tp-repo-input"] + input#tp-repo-input.tp-repo').value, 'acme/billing');
  assert.equal(metrics.querySelector('label[for="tm-repo-input"] + input#tm-repo-input.tm-repo').value, 'acme/billing');
});

test('emptyState: two steps, the first one leads, and Check now after the foot line', () => {
  const root = emptyState(doc, {
    project: { title: 'Turn it on', body: ['Creates a ', { code: 'worca-x' }, ' branch.'] },
    workspace: { title: 'Pick a home', body: ['One member.'] },
    foot: 'Already on? ', checkCls: 'x-check',
  });
  const cards = [...root.querySelectorAll('.empty.tm-empty > section.card')];
  assert.deepEqual(cards.map((c) => [c.querySelector('.tm-step').textContent, c.querySelector('h3').textContent, c.querySelector('p.hint').innerHTML]), [
    ['01 · PROJECT', 'Turn it on', 'Creates a <code class="mono">worca-x</code> branch.'],
    ['02 · WORKSPACE', 'Pick a home', 'One member.'],
  ]);
  assert.deepEqual(cards.map((c) => { const a = c.querySelector('a'); return [a.getAttribute('href'), a.className, a.textContent]; }), [
    ['#projects', 'btn btn-primary btn-sm', 'Go to Projects'],
    ['#workspaces', 'btn btn-sm', 'Go to Workspaces'],
  ]);
  assert.equal(root.querySelector('small.tm-empty-foot').innerHTML, 'Already on? <button class="x-check" type="button">Check now</button>');
});

test('the two pages keep their own words and their own Check now in the empty state', () => {
  const policy = renderPolicyEmptyState({ doc });
  const metrics = renderTmEmptyState({ doc });
  const branch = (root) => root.querySelector('section code').textContent;
  assert.deepEqual([branch(policy), branch(metrics)], ['worca-policy', 'worca-metrics']);
  assert.equal(policy.querySelector('.tm-empty-foot button').className, 'btn btn-sm btn-quiet tp-check-now');
  assert.equal(metrics.querySelector('.tm-empty-foot button').className, 'linkish tm-check-now');
});
