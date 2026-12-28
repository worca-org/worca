import { makeSwitch } from '../switch.mjs';
import { ROLE_LABELS } from '../../../src/shared/model-roles.mjs';
import { diffRows, buildApplyBody, NO_CHANGES_LINE, TEAM_MATCHES_LINE, TEAM_GONE_LINE } from './answers.mjs';
import { el as make, button as makeButton, badge } from './ui.mjs';

const TEST_LABEL = 'Test models after applying';
const TEST_HINT = 'One short call per role, once everything is saved.';
const UNMAPPED_LINE = 'None of your sources offer it.';

function emptyLine(entry, answers) {
  if (entry === 'team') return answers.found?.teamGone ? TEAM_GONE_LINE : TEAM_MATCHES_LINE;
  return NO_CHANGES_LINE;
}

export function paintReview(ctx) {
  const { doc, S, entry } = ctx;
  const el = (tag, cls, text) => make(doc, tag, cls, text);
  const out = doc.createDocumentFragment();
  const ahead = ctx.savedAhead();

  const table = el('table', 'sg-review'); const tbody = el('tbody'); table.append(tbody);
  const rows = diffRows(S.saved, S.answers, { detect: S.detect, catalog: S.saved.catalog, copilotModels: S.copilotModels, openaiModels: S.openaiKnown });
  for (const r of rows) {
    const saved = !r.changed && !!ahead[r.step];
    if (entry !== 'first' && !r.changed && !saved) continue;
    const tr = el('tr'); tr.dataset.step = r.step; tr.dataset.group = r.group;
    const name = el('th', 'sg-review-name', r.label); name.scope = 'row';
    const what = el('td', 'sg-review-what');
    what.append(el('div', 'sg-review-value', r.value));
    if (r.line) what.append(el('div', 'sg-review-line', r.line));
    const marks = el('td', 'sg-review-marks');
    if (r.changed) marks.append(badge(doc, 'amber', 'Changed'));
    if (saved) marks.append(badge(doc, 'green', 'Saved'));
    if (r.team) marks.append(badge(doc, 'team', 'Team'));
    const act = el('td', 'sg-review-act');
    const change = makeButton(doc, 'Change', 'btn btn-sm sg-change', () => ctx.goTo(r.step));
    change.setAttribute('aria-label', `Change ${r.label}`);
    change.dataset.value = r.step;
    act.append(change);
    tr.append(name, what, marks, act); tbody.append(tr);
  }
  if (tbody.children.length) out.append(table);

  if (buildApplyBody(S.saved, S.answers).models?.modelRoles) {
    const box = el('div', 'sg-review-test');
    const { row, input } = makeSwitch(doc, { label: TEST_LABEL, checked: S.answers.models.testRoles !== false, inputClass: 'sg-test-roles', rowClass: 'sg-review-switch' });
    input.addEventListener('change', () => ctx.edit((a) => { a.models.testRoles = input.checked; }, { repaint: false }));
    box.append(row, el('p', 'hint sg-review-test-hint', TEST_HINT));
    out.append(box);
  }

  if (!tbody.children.length) out.append(el('p', 'hint sg-review-empty', emptyLine(entry, S.answers)));

  for (const u of S.answers.found?.unmapped || []) {
    const own = S.answers.models.modelRoles?.[u.harness || 'claude']?.[u.role]?.model;
    const p = el('p', 'hint sg-review-unmapped');
    p.append(el('strong', 'sg-review-unmapped-name', `${ROLE_LABELS[u.role] || u.role} · ${u.upstream}.`),
      doc.createTextNode(` ${u.line || UNMAPPED_LINE}${own ? ' Your pick is kept.' : ''}`));
    out.append(p);
  }
  return out;
}
