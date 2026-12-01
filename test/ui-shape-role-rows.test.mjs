// test/ui-shape-role-rows.test.mjs — the ONE role-rows component (ui/public/shape/role-rows.mjs, #990 slice 3): the
// plan card's per-role fold (fixed / disputed / open counts, once each) and one conflict decision card per pair of
// contradicting findings, in the Clarify card grammar. jsdom, in-process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { buildRoleFold, buildConflictCards } from '../ui/public/shape/role-rows.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { readFileSync } from 'node:fs';
import { cssRules } from './helpers/css-rules.mjs';

const doc = new JSDOM('<!doctype html><body></body>').window.document;

const f = (id, status, extra = {}) => ({ id, severity: 'major', title: id, section: 'Rollout', fix: `fix ${id}`, status, ...extra });
const role = (key, label, findings) => ({ key, label, skipped: false, checklist: [], findings });
const REVIEWS = { rounds: [{ pass: 1, round: 1, plan: 'p', roles: [
  role('security', 'Security', [f('security-1-1', 'fixed', { fixedIn: 2 }), f('security-1-2', 'fixed', { fixedIn: 2 }),
    f('security-1-3', 'disputed', { reason: 'The plan already gates it behind a flag.' }), f('security-1-4', 'open')]),
  role('ux', 'UX', [f('ux-1-1', 'disputed', { reason: 'conflict, left to the person' })]),
  role('qa', 'QA', []),
] }] };
const CONFLICT = { id: 'conflict-1', findings: ['security-1-3', 'ux-1-1'], roles: ['security', 'ux'], section: 'Rollout',
  question: 'Roll out behind a flag, or to everyone?', options: ['Behind a flag', 'To everyone'] };
const withConflicts = (conflicts) => ({ rounds: [{ ...REVIEWS.rounds[0], conflicts }] });
const LABELS = { security: 'Security', ux: 'UX', qa: 'QA' };
const labelOf = (k) => LABELS[k] || k;

test('buildRoleFold returns null without a review', () => {
  assert.equal(buildRoleFold(doc, null), null);
  assert.equal(buildRoleFold(doc, { rounds: [] }), null);
});

test('one row per role, each count once', () => {
  const { line, rows } = buildRoleFold(doc, REVIEWS);
  assert.ok(line.classList.contains('plan-role-line'));
  assert.ok(rows.classList.contains('plan-roles'));
  assert.equal(line.querySelector('.plan-fold-text').textContent, 'Reviewed by 3 roles · 1 open');
  const list = [...rows.querySelectorAll('.plan-check-row')];
  assert.equal(list.length, 3);
  const labels = list.map((r) => r.querySelector('.plan-check-label').textContent);
  assert.deepEqual(labels, ['Security · 2 fixed · 1 disputed · 1 open', 'UX · 1 disputed', 'QA · no findings']);
  for (const word of ['fixed', 'disputed', 'open']) assert.equal(labels[0].split(word).length - 1, 1, word);
  assert.equal(list[0].querySelector('.plan-check-mark').textContent, '!', 'an open major');
  assert.equal(list[1].querySelector('.plan-check-mark').textContent, '', 'a disputed finding is not open');
  assert.equal(rows.querySelectorAll('.plan-check-show').length, 2, 'no Show without findings');
});

test('a disputed finding shows its reason and a disputed status chip; fixed says its version', () => {
  const { rows } = buildRoleFold(doc, REVIEWS);
  const show = rows.querySelector('.plan-check-show');
  const list = rows.querySelector('.plan-findings');
  assert.equal(list.hidden, true);
  show.click();
  assert.equal(list.hidden, false);
  assert.equal(show.textContent, 'Hide');
  const items = [...list.querySelectorAll('.plan-finding')];
  assert.deepEqual(items.map((li) => li.querySelector('.plan-finding-status').textContent), ['fixed in v2', 'fixed in v2', 'disputed', 'open']);
  const disputed = items[2];
  assert.ok(disputed.querySelector('.plan-finding-status').classList.contains('disputed'));
  assert.equal(disputed.querySelector('.plan-finding-reason').textContent, 'The plan already gates it behind a flag.');
  assert.equal(items[3].querySelector('.plan-finding-reason'), null);
  assert.ok(items[0].querySelector('.plan-finding-status').classList.contains('fixed'));
});

test('a finding without a section reads the fallback', () => {
  const rr = { rounds: [{ pass: 1, round: 1, plan: 'p', roles: [role('qa', 'QA', [f('qa-1-1', 'open', { section: '' })])] }] };
  const { rows } = buildRoleFold(doc, rr, { sectionFallback: 'Plan' });
  assert.equal(rows.querySelector('.plan-finding-section').textContent, 'Plan');
});

test('buildConflictCards: null without conflicts', () => {
  assert.equal(buildConflictCards(doc, REVIEWS, { labelOf }), null);
  assert.equal(buildConflictCards(doc, null, { labelOf }), null);
});

test('one conflict renders one decision card, in the Clarify grammar; picks() returns the chosen option', () => {
  const cards = buildConflictCards(doc, withConflicts([CONFLICT]), { labelOf });
  const { el } = cards;
  assert.ok(el.classList.contains('plan-decisions'));
  assert.equal(el.getAttribute('role'), 'group');
  assert.equal(el.getAttribute('aria-label'), 'Decisions needed');
  const card = el.querySelectorAll('.plan-decision');
  assert.equal(card.length, 1);
  assert.equal(card[0].querySelector('.plan-decision-src').textContent, 'Security and UX disagree on Rollout');
  assert.equal(card[0].querySelectorAll('.qblock').length, 1);
  assert.match(card[0].querySelector('.qtext').textContent, /Roll out behind a flag, or to everyone\?/);
  const opts = [...card[0].querySelectorAll('.qopt')];
  assert.deepEqual(opts.map((o) => [o.textContent, o.dataset.key, o.getAttribute('aria-pressed'), o.type]),
    [['Behind a flag', 'A', 'false', 'button'], ['To everyone', 'B', 'false', 'button']]);
  assert.deepEqual(cards.picks(), []);
  assert.equal(cards.firstUnanswered(), card[0]);
  opts[1].click();
  assert.deepEqual(cards.picks(), [{ id: 'conflict-1', choice: 'To everyone' }]);
  assert.deepEqual(opts.map((o) => [o.getAttribute('aria-pressed'), o.classList.contains('sel')]), [['false', false], ['true', true]]);
  assert.equal(cards.firstUnanswered(), null);
  opts[0].click();
  assert.deepEqual(cards.picks(), [{ id: 'conflict-1', choice: 'Behind a flag' }], 'a second click changes the pick');
});

test('two conflicts: two cards; firstUnanswered is the first without a pick, and it can take focus', () => {
  const second = { ...CONFLICT, id: 'conflict-2', findings: ['security-1-4', 'ux-1-1'], question: 'Which log level?', options: ['Info', 'Debug'] };
  const cards = buildConflictCards(doc, withConflicts([CONFLICT, second]), { labelOf });
  const all = [...cards.el.querySelectorAll('.plan-decision')];
  assert.equal(all.length, 2);
  all[0].querySelector('.qopt').click();
  assert.equal(cards.firstUnanswered(), all[1]);
  doc.body.appendChild(cards.el);
  cards.firstUnanswered().focus();
  assert.equal(doc.activeElement, all[1]);
  cards.el.remove();
});

test('CSS: the disputed chip and the reason use light-dark tokens; .qopt is scoped to the decisions too', () => {
  const css = readStyleCss().replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (sel) => (new RegExp(`(?:^|[}\\s,])${sel.replace(/[.]/g, '\\.')}\\{([^}]*)\\}`).exec(css) || [])[1];
  const disputed = rule('.plan-finding-status.disputed');
  const reason = rule('.plan-finding-reason');
  assert.ok(disputed && reason, 'both rules exist');
  for (const body of [disputed, reason]) {
    assert.doesNotMatch(body, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    for (const v of body.matchAll(/(?:color|background)\s*:\s*var\((--[\w-]+)\)/g)) assert.match(css, new RegExp(`${v[1]}:\\s*light-dark\\(`), v[1]);
  }
  assert.match(css, /:is\(\.rd-questions,\.chat-rc-q,\.plan-decisions\) \.qopt\{/);
});

// Small runs B3 (D16, D17): one fold per role on the Requirements card.
const roleGroup = (over = {}) => ({ key: 'security', perspective: 'security', label: 'Security', lead: false, summary: 'added 2', state: 'clean', findings: [],
  rows: [{ id: 'R-sec-1', label: 'Secrets never leave', pass: true, note: 'e.g. a token is masked', tip: 'R-sec-1 · e.g. a token is masked' }], ...over });

test('buildRequirementRoleFolds: 1 fold per group; head reads mark, name, summary, chevron; clean is closed with ✓ and its words', async () => {
  const { buildRequirementRoleFolds, FOLD_MARK_WORDS } = await import('../ui/public/shape/role-rows.mjs');
  const { el, folds } = buildRequirementRoleFolds(doc, [roleGroup({ lead: true, label: 'Engineering', key: 'engineering', perspective: 'architect' }), roleGroup(), roleGroup({ key: 'qa', label: 'QA', state: 'open' })]);
  assert.equal(folds.length, 3);
  assert.equal(el.querySelectorAll('.shape-role-fold').length, 3);
  const [eng, sec, qa] = folds;
  assert.deepEqual([...sec.line.children].map((c) => c.className), ['plan-check-mark ok', 'shape-role-fold-ic', 'shape-role-fold-name', 'plan-fold-text', 'plan-chev']);
  assert.equal(sec.line.querySelector('.plan-check-mark').getAttribute('aria-hidden'), 'true');
  assert.ok(sec.line.querySelector('.plan-check-mark svg'), 'the check icon');
  assert.equal(sec.line.querySelector('.sr-only').textContent, `, ${FOLD_MARK_WORDS.clean}`);
  assert.equal(sec.line.getAttribute('aria-expanded'), 'false');
  assert.equal(sec.rows.hidden, true);
  assert.match(eng.line.querySelector('.shape-role-fold-name').textContent, /^Engineering \(you ask as\)/);
  assert.doesNotMatch(sec.line.textContent, /you ask as/);
  assert.equal(qa.line.getAttribute('aria-expanded'), 'true');
  assert.equal(qa.line.querySelector('.plan-check-mark').textContent, '?');
  assert.equal(qa.line.querySelector('.sr-only').textContent, ', open objection');
  assert.deepEqual(FOLD_MARK_WORDS, { clean: 'nothing open', asks: 'has a question', open: 'open objection', example: 'no example yet' });
});

test('owner direction (role title): the perspective\'s icon sits before the name, aria-hidden; the name is ink at weight 600', async () => {
  const { buildRequirementRoleFolds } = await import('../ui/public/shape/role-rows.mjs');
  const { perspectiveByKey } = await import('../src/shared/shape/perspectives.mjs');
  const groups = [roleGroup({ perspective: 'security' }), roleGroup({ key: 'engineering', label: 'Engineering', perspective: 'architect' }),
    roleGroup({ key: 'release', label: 'Release', perspective: 'release' }), roleGroup({ key: 'x', label: 'X', perspective: null })];
  const [sec, eng, rel, none] = buildRequirementRoleFolds(doc, groups).folds;
  for (const [f, key] of [[sec, 'security'], [eng, 'architect'], [rel, 'release']]) {
    const ic = f.line.querySelector('.shape-role-fold-ic');
    assert.equal(ic.textContent, perspectiveByKey(key).icon, key);
    assert.equal(ic.getAttribute('aria-hidden'), 'true');
    assert.equal(ic.nextElementSibling.className, 'shape-role-fold-name', 'the icon comes right before the name');
  }
  assert.equal(none.line.querySelector('.shape-role-fold-ic'), null, 'no perspective, no icon');
  const css = readStyleCss().replace(/\/\*[\s\S]*?\*\//g, '');
  const name = css.match(/\.shape-role-fold-name\{([^}]*)\}/);
  assert.ok(name, 'a .shape-role-fold-name rule');
  assert.match(name[1], /color:var\(--ink\)/);
  assert.match(name[1], /font-weight:600/);
  assert.match(css, /\.shape-role-fold-ic\{[^}]*\}/);
});

test('buildRequirementRoleFolds keyboard: a native button head with no tabindex or role; click toggles aria-expanded both ways', async () => {
  const { buildRequirementRoleFolds } = await import('../ui/public/shape/role-rows.mjs');
  const [f] = buildRequirementRoleFolds(doc, [roleGroup()]).folds;
  assert.equal(f.line.tagName, 'BUTTON');
  assert.equal(f.line.getAttribute('type'), 'button');
  assert.equal(f.line.hasAttribute('tabindex'), false);
  assert.equal(f.line.hasAttribute('role'), false);
  f.line.click();
  assert.deepEqual([f.line.getAttribute('aria-expanded'), f.rows.hidden], ['true', false]);
  f.line.click();
  assert.deepEqual([f.line.getAttribute('aria-expanded'), f.rows.hidden], ['false', true]);
});

test('buildRequirementRoleFolds lists open objections through findingList, status "open"; setLead moves the marker', async () => {
  const { buildRequirementRoleFolds, findingList } = await import('../ui/public/shape/role-rows.mjs');
  assert.equal(typeof findingList, 'function');
  const finding = { id: 'security-3-1', severity: 'major', title: 'Secrets', section: 'R-sec-1', fix: 'Mask the token', status: 'open' };
  const [f] = buildRequirementRoleFolds(doc, [roleGroup({ state: 'open', findings: [finding] })]).folds;
  const list = f.rows.querySelector('.plan-findings');
  assert.equal(list.hidden, false);
  assert.equal(list.querySelector('.plan-finding-status').textContent, 'open');
  f.setLead(true);
  assert.match(f.line.textContent, /\(you ask as\)/);
  f.setLead(false);
  assert.doesNotMatch(f.line.textContent, /you ask as/);
});

// ---- Run 13 (R-ux-3): the role's icon in place of the letter box, and the Requirements tab's rows on the Ship grid ----
const srcRoles = async () => {
  const { buildRequirementRoleFolds } = await import('../ui/public/shape/role-rows.mjs');
  const { ROLE_ICONS, NO_ROLE_ICON } = await import('../ui/public/chat/role-picker.mjs');
  const { CONFIRM_ROLES, perspectiveOfRole } = await import('../src/shared/shape/feature-record.mjs');
  const { icon } = await import('../ui/public/icons.mjs');
  return { buildRequirementRoleFolds, ROLE_ICONS, NO_ROLE_ICON, CONFIRM_ROLES, perspectiveOfRole, icon };
};
/** A head's accessible name: its text without the aria-hidden parts, an image read by its aria-label. */
const accName = (node) => {
  const read = (n) => {
    if (n.nodeType === 3) return n.textContent;
    if (n.getAttribute('aria-hidden') === 'true') return '';
    if (n.getAttribute('role') === 'img') return ` ${n.getAttribute('aria-label') || ''} `;
    const inner = [...n.childNodes].map(read).join('');
    return n.classList.contains('sr-only') ? inner : ` ${inner} `;
  };
  return [...node.childNodes].map(read).join('').replace(/\s+/g, ' ').replace(/ ,/g, ',').trim();
};

test('s13 roleIcons: each head shows the role icon named by the role and no letter box', async () => {
  const m = await srcRoles();
  const groups = m.CONFIRM_ROLES.map((r) => roleGroup({ key: r.key, label: r.label, perspective: m.perspectiveOfRole(r.key) }));
  const { el, folds } = m.buildRequirementRoleFolds(doc, groups, { roleIcons: true });
  assert.equal(el.querySelector('.shape-role-fold-ic'), null, 'no letter box');
  assert.equal(folds.length, m.CONFIRM_ROLES.length);
  folds.forEach((f, i) => {
    const { label, key } = m.CONFIRM_ROLES[i];
    assert.deepEqual([...f.line.children].map((c) => c.className),
      ['plan-check-mark ok', 'plan-check-icon', 'shape-role-fold-name', 'plan-fold-text', 'plan-chev'], label);
    const ic = f.line.querySelector('.plan-check-icon');
    assert.deepEqual([ic.getAttribute('role'), ic.getAttribute('aria-label'), ic.getAttribute('title'), ic.getAttribute('aria-hidden')],
      ['img', label, label, null], label);
    const glyph = m.ROLE_ICONS[m.perspectiveOfRole(key)];
    assert.ok(glyph, `${label}: the role picker has an icon`);
    assert.equal(ic.innerHTML, m.icon(doc, glyph, 14).outerHTML, `${label}: the role picker's icon, 14px`);
    const name = f.line.querySelector('.shape-role-fold-name');
    assert.equal(name.firstElementChild.textContent, label, 'the visible name stays');
  });
});

test('s13 roleIcons: Release gets the person icon named Release.', async () => {
  const m = await srcRoles();
  const groups = [roleGroup({ key: 'release', label: 'Release', perspective: null }), roleGroup({ key: 'release', label: 'Release', perspective: 'release' })];
  const { el, folds } = m.buildRequirementRoleFolds(doc, groups, { roleIcons: true });
  assert.equal(el.querySelector('.shape-role-fold-ic'), null);
  for (const f of folds) {
    const ic = f.line.querySelector('.plan-check-icon[role="img"]');
    assert.ok(ic, 'an icon even without a role picker key');
    assert.deepEqual([ic.getAttribute('aria-label'), ic.getAttribute('title')], ['Release', 'Release']);
    assert.equal(ic.innerHTML, m.icon(doc, m.NO_ROLE_ICON, 14).outerHTML);
  }
});

test('s13: the head\'s accessible name reads the role once, with the state words and the summary; one native button, no new tab stop', async () => {
  const m = await srcRoles();
  const group = roleGroup({ key: 'design', label: 'Design', perspective: 'ux', summary: '3 · 3 met · 0 open' });
  const [f, lead] = m.buildRequirementRoleFolds(doc, [group, { ...group, lead: true }], { roleIcons: true }).folds;
  const name = accName(f.line);
  assert.equal(name.split('Design').length - 1, 1, `the role once: ${name}`);
  assert.equal(name, 'Design, nothing open 3 · 3 met · 0 open');
  assert.equal(f.line.querySelector('.shape-role-fold-name > :first-child').getAttribute('aria-hidden'), 'true', 'the visible name is not read twice');
  const led = accName(lead.line);
  assert.equal(led.split('Design').length - 1, 1, led);
  assert.match(led, /\(you ask as\)/, '"(you ask as)" stays readable');
  assert.deepEqual([f.line.tagName, f.line.getAttribute('aria-expanded'), f.line.querySelectorAll(':is(a, button, input, [tabindex])').length], ['BUTTON', 'false', 0]);
});

test('s13 roleIcons off (the default): the head keeps the letter box and has no .plan-check-icon (R-arch-7)', async () => {
  const { buildRequirementRoleFolds } = await srcRoles();
  const groups = [roleGroup({ key: 'design', label: 'Design', perspective: 'ux' })];
  for (const built of [buildRequirementRoleFolds(doc, groups), buildRequirementRoleFolds(doc, groups, { roleIcons: false })]) {
    assert.ok(built.el.querySelector('.shape-role-fold-ic'));
    assert.equal(built.el.querySelector('.plan-check-icon'), null);
    assert.equal(built.el.querySelector('.shape-role-fold-name > :first-child').hasAttribute('aria-hidden'), false);
  }
});

// The CSS block: the tab joins the Ship grid's seven shared rules as a second selector, never inside :is().
const shapeRules = () => cssRules(readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8'));
const selectorsOf = (r) => r.sel.split(/,(?![^(]*\))/).map((x) => x.trim().replace(/\s*>\s*/g, ' > '));
const declOf = (body, prop) => [...body.matchAll(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'g'))].map((x) => x[1].trim()).at(-1) || '';
const SHIP_ROW = '.ask-shipcard.is-small-runs .ask-shipcard-grid > .plan-check-row';
const SHIP_PLAIN_ROW = '.ask-shipcard.is-small-runs .ask-shipcard-grid.is-plain > .plan-check-row';
const TAB_ROW = '.srows.shape-feature-reqs.is-grid .shape-role-fold > .plan-checks > .plan-check-row';
const TAB_PLAIN_ROW = '.srows.shape-feature-reqs.is-grid.is-plain .shape-role-fold > .plan-checks > .plan-check-row';
/** [the Ship selector, the tab's twin]: the template, the plain template, the divider, mark, icon, id, text. */
const SHARED = [
  [SHIP_ROW, TAB_ROW],
  [SHIP_PLAIN_ROW, TAB_PLAIN_ROW],
  [`${SHIP_ROW} + .plan-check-row`, `${TAB_ROW} + .plan-check-row`],
  [`${SHIP_ROW} > .plan-check-mark`, `${TAB_ROW} > .plan-check-mark`],
  [`${SHIP_ROW} > .plan-check-icon`, `${TAB_ROW} > .plan-check-icon`],
  [`${SHIP_ROW} > .plan-check-id`, `${TAB_ROW} > .plan-check-id`],
  [`${SHIP_ROW} > :is(.plan-check-text,.plan-check-label)`, `${TAB_ROW} > :is(.plan-check-text,.plan-check-label)`],
];
const NO_COLOUR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/;
const MOTION = /(?:^|;)\s*(?:animation|transition)[\w-]*\s*:/m;

test('s13 CSS: the Requirements tab rows share the Ship grid\'s rules, as a second selector and never in :is()', () => {
  const rules = shapeRules().filter((r) => !r.media);
  for (const [ship, tab] of SHARED) {
    const rule = rules.find((r) => selectorsOf(r).includes(ship));
    assert.ok(rule, `the Ship rule ${ship} is still there, its selector untouched`);
    assert.deepEqual(selectorsOf(rule), [ship, tab], `${ship} and its tab twin share one rule`);
  }
  // Exactly those seven: no other Ship rule lists a tab selector.
  const joined = shapeRules().filter((r) => /\.ask-shipcard/.test(r.sel) && /\.shape-feature-reqs/.test(r.sel));
  assert.equal(joined.length, SHARED.length, joined.map((r) => r.sel).join('\n'));
  assert.deepEqual(shapeRules().filter((r) => /:is\([^)]*\.ask-shipcard[^)]*\.shape-feature-reqs|:is\([^)]*\.shape-feature-reqs[^)]*\.ask-shipcard/.test(r.sel)).map((r) => r.sel), []);
});

// The .is-note label (two lines, J2) and the narrow note control cell and pick (J7) changed on purpose: their new rules
// are pinned here, declaration for declaration. The control cell rule every other row shares stays byte for byte.
test('s13 CSS (R-qa-13): the Ship card\'s note rules, the .is-note label and the 520px note cells, are pinned; the shared control cell rule is byte-unchanged', () => {
  const raw = readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8').split('\n');
  for (const line of [
    '  .ask-shipcard.is-small-runs .ask-shipcard-grid > .plan-check-row > .ask-shipcard-ctl{grid-column:text / end;justify-self:start;margin-block:0;}',
  ]) assert.ok(raw.includes(line), line);
  const declsOf = (sel, narrow) => shapeRules()
    .filter((r) => (narrow ? /@container ask-shipcard \(max-width:\s*520px\)/.test(r.media || '') : !r.media) && selectorsOf(r).includes(sel))
    .flatMap((r) => r.body.split(';').map((d) => d.trim().replace(/\s*:\s*/, ':')).filter(Boolean)).sort();
  const NOTE = `${SHIP_ROW}.is-note`;
  for (const [sel, narrow, want] of [
    [`${NOTE} > .plan-check-label`, false, ['grid-column:icon / ctl', 'white-space:normal', 'overflow-wrap:anywhere', 'display:-webkit-box',
      '-webkit-box-orient:vertical', '-webkit-line-clamp:2', 'overflow:hidden']],
    [`${NOTE}.is-open > .plan-check-label`, false, ['display:block', '-webkit-line-clamp:unset', 'overflow:visible']],
    [`${NOTE} > .ask-shipcard-ctl`, true, ['grid-column:ctl', 'justify-self:end']],
  ]) assert.deepEqual(declsOf(sel, narrow), [...want].sort(), `${narrow ? '520px ' : ''}${sel}`);
  const pick = shapeRules().filter((r) => /@container ask-shipcard \(max-width:\s*520px\)/.test(r.media || '') && selectorsOf(r).some((x) => /\.ask-shipcard-pick$/.test(x)));
  assert.equal(declOf(pick.map((r) => r.body).join(';'), 'grid-column'), 'icon / end', 'the 520px pick line');
});

test('s13 CSS: the tab\'s note sits in the control column on one line, and drops under the text at 420px', () => {
  const rules = shapeRules();
  const box = rules.filter((r) => !r.media && /\.shape-feature-reqs\.is-grid/.test(r.sel) && /container/.test(r.body));
  assert.ok(box.length > 0, 'the box is a size container');
  const body0 = box.map((r) => r.body).join(';');
  assert.ok(/^feature-reqs\s*\/\s*inline-size$/.test(declOf(body0, 'container'))
    || (declOf(body0, 'container-name') === 'feature-reqs' && declOf(body0, 'container-type') === 'inline-size'), body0);
  const noteRules = rules.filter((r) => /\.shape-feature-reqs\.is-grid/.test(r.sel) && /\.plan-check-detail(?![-\w])/.test(r.sel));
  const wide = noteRules.filter((r) => !r.media).map((r) => r.body).join(';');
  assert.equal(declOf(wide, 'grid-column'), 'ctl');
  assert.equal(declOf(wide, 'justify-self'), 'end');
  assert.equal(declOf(wide, 'white-space'), 'nowrap');
  const narrow = noteRules.filter((r) => /@container feature-reqs \(max-width:\s*420px\)/.test(r.media)).map((r) => r.body).join(';');
  assert.ok(narrow, 'an @container feature-reqs (max-width:420px) rule for the note');
  assert.match(declOf(narrow, 'grid-column'), /^text\s*\/\s*end$/);
  assert.equal(declOf(narrow, 'justify-self'), 'start');
  assert.equal(declOf(narrow, 'white-space'), 'normal');
  assert.equal(declOf(narrow, 'overflow-wrap'), 'anywhere');
});

test('s13 CSS: the head icon takes the mark column\'s width and the grid\'s icon look; the 480px summary indent follows it', () => {
  const rules = shapeRules();
  const head = rules.filter((r) => !r.media && selectorsOf(r).some((s) => /\.shape-role-fold-head > \.plan-check-icon$/.test(s)));
  assert.ok(head.length > 0, 'a .shape-role-fold-head > .plan-check-icon rule');
  const body = head.map((r) => r.body).join(';');
  assert.equal(declOf(body, 'width'), 'var(--row-mark)');
  assert.equal(declOf(body, 'height'), 'var(--row-line)');
  assert.equal(declOf(body, 'color'), 'var(--ink-2)');
  const narrow = rules.filter((r) => /max-width:\s*480px/.test(r.media) && /:has\([^)]*\.plan-check-icon/.test(r.sel) && /\.plan-fold-text/.test(r.sel));
  assert.ok(narrow.length > 0, 'the 480px rule for a head with an icon (:has)');
  const pad = declOf(narrow.map((r) => r.body).join(';'), 'padding-left');
  assert.match(pad, /var\(--row-mark\)/);
  assert.doesNotMatch(pad, /18px/, 'the letter box\'s width is gone for an icon head');
});

test('s13 CSS: the new rules use tokens only: no colour literal, no motion', () => {
  const mine = shapeRules().filter((r) => /feature-reqs\.is-grid|feature-reqs \(|\.shape-role-fold-head[^,]*\.plan-check-icon/.test(`${r.sel} ${r.media}`));
  assert.ok(mine.length >= SHARED.length + 2, `the tab's rules are there (${mine.length})`);
  const all = mine.map((r) => r.body).join(';');
  assert.doesNotMatch(all, NO_COLOUR, 'no raw colour');
  assert.doesNotMatch(all, MOTION, 'still');
});

// Slice 12 (H): the role folds' finding section fallback is an option; marked callers pass "Story criteria".
test('slice 12 (H): buildRequirementRoleFolds names a finding with no section by sectionFallback; the default stays "Requirements"', async () => {
  const { buildRequirementRoleFolds } = await import('../ui/public/shape/role-rows.mjs');
  const finding = { id: 'security-3-1', severity: 'major', title: 'Secrets', fix: 'Mask the token', status: 'open' };
  const sectionOf = (f, opts) => buildRequirementRoleFolds(doc, [roleGroup({ state: 'open', findings: [f] })], opts)
    .folds[0].rows.querySelector('.plan-finding-section').textContent;
  assert.equal(sectionOf(finding, { sectionFallback: 'Story criteria' }), 'Story criteria');
  assert.equal(sectionOf(finding), 'Requirements', 'default');
  assert.equal(sectionOf(finding, { roleIcons: true }), 'Requirements', 'another option keeps the default');
  assert.equal(sectionOf({ ...finding, section: 'R-sec-1' }, { sectionFallback: 'Story criteria' }), 'R-sec-1', 'a finding\'s own section wins');
});
