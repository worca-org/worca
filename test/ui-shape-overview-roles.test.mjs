// test/ui-shape-overview-roles.test.mjs — the Overview card's Requirements row (R-ux-2): one button per role with a
// status dot, the role's icon, its name, one badge and "{b} of {m}" (ui/public/shape/overview-roles.mjs), and pressing
// a role narrows the runs table to the runs that build its requirements (ui/public/group-page.mjs). The roles carry the
// Requirements tab's names, so the `ux` perspective reads "Design".
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { cssRules } from './helpers/css-rules.mjs';
import { buildGroupPage, paintGroupPage } from '../ui/public/group-page.mjs';
import { stopLinesOf } from '../ui/public/shape/stop-list.mjs';
import { icon } from '../ui/public/icons.mjs';
import { ROLE_ICONS, NO_ROLE_ICON } from '../ui/public/chat/role-picker.mjs';
import { rowOf, featureOf } from './helpers/shape-overview-card.mjs';

// Loaded per test, so a missing module fails each test by name instead of the whole file at once.
const load = () => import('../ui/public/shape/overview-roles.mjs');

const trackDom = useDomRelease(afterEach);

// ── the fixture ──────────────────────────────────────────────────────────────────────────────────────────────────────
// Runs 1 to 3 done, run 4 building, run 5 planned. Design owns R-ux-1 (built) and R-ux-2 in run 2 and R-ux-3 in run 4.
const RUNS = ['done', 'done', 'done', 'working', 'scheduled'];
const LEDGER = [
  { id: 'R-po-1', run: 1, built: true },
  { id: 'R-ux-1', run: 2, built: true },
  { id: 'R-ux-2', run: 2 },
  { id: 'R-arch-1', run: 3, built: true },
  { id: 'R-ux-3', run: 4 },
  { id: 'R-po-2', run: 5, mark: 'wait' },
  { id: 'R-comp-1', role: 'compliance' },
];
// Run 2 lists its ids out of agreed order on purpose.
const OWNS = [['R-po-1'], ['R-ux-2', 'R-ux-1'], ['R-arch-1'], ['R-ux-3'], ['R-po-2']];
const owning = (owns, more = []) => owns.map((ids, i) => ({ requirements: { ids }, ...(more[i] || {}) }));
const fixture = ({ runs = RUNS, ledger = LEDGER, owns = OWNS, more = [], ...over } = {}) => featureOf({ runs, ledger, slices: owning(owns, more), ...over });

const DESIGN_LINE = 'Design · 2 runs';
const NAMES = ['Product, supports, 1 of 2 requirements built', 'Engineering, done, 1 of 1 requirements built',
  'Design, building, 1 of 3 requirements built', 'Compliance, supports, 0 of 1 requirements built'];

async function rolesFor(feature, asking = null) {
  const { overviewRolesOf } = await load();
  return overviewRolesOf(feature, { asking });
}
const roleOf = async (key, feature, asking = null) => {
  const found = (await rolesFor(feature, asking)).find((r) => r.key === key);
  assert.ok(found, `the ${key} role is listed`);
  return found;
};

// ── the model: one badge, first match ────────────────────────────────────────────────────────────────────────────────
test('badges: the six badges in their order, frozen', async () => {
  const { ROLE_BADGES } = await load();
  assert.deepEqual([...ROLE_BADGES], ['your mark', 'asks', 'building', 'done', 'shaping', 'supports']);
  assert.ok(Object.isFrozen(ROLE_BADGES));
});

const ALL_DONE = ['done', 'done', 'done', 'done', 'done'];
const NONE_STARTED = ['scheduled', 'scheduled'];

test('badge 1: "your mark" wins over "asks": the asking role at Ship with a waiting mark', async () => {
  for (const state of ['waiting', 'needs-reason']) {
    const f = fixture({ runs: ALL_DONE, ledger: [{ id: 'R-comp-1', role: 'compliance', state }], owns: [[], [], [], [], []] });
    assert.equal((await roleOf('compliance', f, 'compliance')).badge, 'your mark', state);
    assert.equal((await roleOf('compliance', f)).badge, 'your mark', `${state}, not the asking role`);
  }
});

test('badge 1: no "your mark" before Ship, after Ship, or once the requirement is marked', async () => {
  const waiting = [{ id: 'R-comp-1', role: 'compliance' }];
  const going = fixture({ ledger: waiting });
  assert.equal((await roleOf('compliance', going)).badge, 'supports', 'runs still go: not at Ship');
  const shipped = fixture({ runs: ALL_DONE, ledger: waiting, mode: 'stacked' });
  assert.notEqual((await roleOf('compliance', shipped)).badge, 'your mark', 'shipped');
  const marked = fixture({ runs: ALL_DONE, ledger: [{ id: 'R-comp-1', role: 'compliance', state: 'confirmed' },
    { id: 'R-qa-1', role: 'qa' }] });
  assert.equal((await roleOf('compliance', marked)).badge, 'done', 'its own mark is given, another role\'s is open');
  assert.equal((await roleOf('qa', marked)).badge, 'your mark');
});

test('badge 2: "asks" wins over "building"', async () => {
  const f = fixture();
  assert.equal((await roleOf('design', f)).badge, 'building', 'the fixture: Design is building');
  assert.equal((await roleOf('design', f, 'design')).badge, 'asks');
});

test('badge 3: "building" wins over "done": every requirement built while a run that builds one still goes', async () => {
  const ledger = [{ id: 'R-ux-1', run: 1, built: true }];
  const going = fixture({ runs: ['working', 'scheduled'], ledger, owns: [['R-ux-1'], []] });
  const role = await roleOf('design', going);
  assert.deepEqual([role.badge, role.built, role.total], ['building', 1, 1]);
  const asks = fixture({ runs: ['asking', 'scheduled'], ledger, owns: [['R-ux-1'], []] });
  assert.equal((await roleOf('design', asks)).badge, 'building', 'a run that waits for an answer counts too');
});

test('badge 4: "done" wins over "shaping": all built and no run of the feature has started', async () => {
  const f = fixture({ runs: NONE_STARTED, ledger: [{ id: 'R-comp-1', role: 'compliance', state: 'confirmed' }], owns: [[], []] });
  const role = await roleOf('compliance', f);
  assert.deepEqual([role.badge, role.built, role.total], ['done', 1, 1]);
});

test('badge 5: "shaping" wins over "supports" while no run of the feature has started', async () => {
  const ledger = [{ id: 'R-ux-1', run: 1, mark: 'wait' }];
  const planned = fixture({ runs: NONE_STARTED, ledger, owns: [['R-ux-1'], []] });
  assert.equal((await roleOf('design', planned)).badge, 'shaping');
  const none = fixture({ runs: [], ledger, owns: [] });
  assert.equal((await roleOf('design', none)).badge, 'shaping', 'no run at all');
});

test('badge 6: "supports" is the rest: finished runs, not everything built', async () => {
  const f = fixture({ runs: ['done', 'working'], ledger: [{ id: 'R-ux-1', run: 1 }, { id: 'R-po-1', run: 2 }], owns: [['R-ux-1'], ['R-po-1']] });
  const role = await roleOf('design', f);
  assert.deepEqual([role.badge, role.built, role.total], ['supports', 0, 1]);
});

test('badge 6: a role whose runs all wait, while another role\'s run is going, reads "supports", not "shaping"', async () => {
  const f = fixture({ runs: ['working', 'scheduled'], ledger: [{ id: 'R-po-1', run: 1 }, { id: 'R-ux-1', run: 2, mark: 'wait' }],
    owns: [['R-po-1'], ['R-ux-1']] });
  assert.equal((await roleOf('design', f)).badge, 'supports');
  assert.equal((await roleOf('product', f)).badge, 'building');
});

// ── the dot follows the role's state, never its badge ────────────────────────────────────────────────────────────────
test('dots: peach for an open mark or a building run, green when all are built, grey otherwise', async () => {
  const mark = fixture({ runs: ALL_DONE, ledger: [{ id: 'R-comp-1', role: 'compliance' }] });
  assert.equal((await roleOf('compliance', mark)).dot, 'peach', 'your mark');
  const f = fixture();
  assert.deepEqual((await rolesFor(f)).map((r) => [r.key, r.badge, r.dot]), [['product', 'supports', 'grey'],
    ['engineering', 'done', 'green'], ['design', 'building', 'peach'], ['compliance', 'supports', 'grey']]);
  const shaping = fixture({ runs: NONE_STARTED, ledger: [{ id: 'R-ux-1', run: 1, mark: 'wait' }], owns: [['R-ux-1'], []] });
  assert.equal((await roleOf('design', shaping)).dot, 'grey', 'shaping');
});

test('dots: the asking role is peach while it builds, green when it is done, grey while it supports', async () => {
  const f = fixture();
  const of = async (key) => { const r = await roleOf(key, f, key); return [r.badge, r.dot]; };
  assert.deepEqual(await of('design'), ['asks', 'peach']);
  assert.deepEqual(await of('engineering'), ['asks', 'green']);
  assert.deepEqual(await of('product'), ['asks', 'grey']);
});

// ── order, counts, names ─────────────────────────────────────────────────────────────────────────────────────────────
const EVERY = ['R-qa-1', 'R-comp-1', 'R-sec-1', 'R-ops-1', 'R-ux-1', 'R-arch-1', 'R-po-1', 'R-rel-1'];
const everyRole = () => fixture({ runs: ['working'], ledger: EVERY.map((id) => ({ id, run: 1 })), owns: [EVERY] });
const TAB_ORDER = ['Product', 'Engineering', 'Design', 'DevOps', 'Security', 'Compliance', 'QA', 'Release'];

test('order: the Requirements tab\'s order, with the asking role first', async () => {
  const f = everyRole();
  assert.deepEqual((await rolesFor(f)).map((r) => r.label), TAB_ORDER);
  assert.deepEqual((await rolesFor(f, 'security')).map((r) => r.label), ['Security', ...TAB_ORDER.filter((l) => l !== 'Security')]);
});

test('order: roles with no requirement are left out; an asking key outside the roles adds none', async () => {
  const f = fixture();
  const keys = ['product', 'engineering', 'design', 'compliance'];
  assert.deepEqual((await rolesFor(f)).map((r) => r.key), keys);
  for (const asking of [null, undefined, 'release', 'nobody']) {
    const roles = await rolesFor(f, asking);
    assert.deepEqual(roles.map((r) => r.key), keys, `asking ${asking}`);
    assert.equal(roles.some((r) => r.badge === 'asks'), false, `asking ${asking}: nobody asks`);
  }
});

test('order: the asking role with no requirement is listed first and reads "0 of 0"', async () => {
  const roles = await rolesFor(fixture(), 'qa');
  assert.deepEqual(roles.map((r) => r.key), ['qa', 'product', 'engineering', 'design', 'compliance']);
  const [qa] = roles;
  assert.deepEqual([qa.badge, qa.dot, qa.built, qa.total, qa.name], ['asks', 'grey', 0, 0, 'QA, asks, 0 of 0 requirements built']);
});

test('roles: `ux` ids read "Design"; a Release id or an id with no role prefix reads "Release", with no perspective', async () => {
  const f = fixture({ runs: ['working'], ledger: [{ id: 'R-ux-1', run: 1 }, { id: 'R-rel-1', run: 1 }, { id: 'R-zz-1', run: 1 }],
    owns: [['R-ux-1', 'R-rel-1', 'R-zz-1']] });
  assert.deepEqual((await rolesFor(f)).map((r) => [r.key, r.label, r.perspective, r.total]),
    [['design', 'Design', 'ux', 1], ['release', 'Release', null, 2]]);
});

test('roles: "{b} of {m}" counts the shown ledger entries with a check mark; confirmed ones count once marked Met', async () => {
  const ledger = [{ id: 'R-comp-1', role: 'compliance', state: 'confirmed' }, { id: 'R-comp-2', role: 'compliance' },
    { id: 'R-comp-3', role: 'compliance', shown: false }, { id: 'R-ux-1', run: 1, built: true, shown: false }];
  const roles = await rolesFor(fixture({ ledger }));
  assert.deepEqual(roles.map((r) => [r.key, r.built, r.total]), [['compliance', 1, 2]]);
});

test('roles: each button name is "{Role}, {badge}, {b} of {m} requirements built"', async () => {
  assert.deepEqual((await rolesFor(fixture())).map((r) => r.name), NAMES);
});

test('roles: a coherent case reads "Design, building, 2 of 3 requirements built"', async () => {
  const ledger = LEDGER.map((e) => (e.id === 'R-ux-2' ? { ...e, built: true } : e));
  assert.equal((await roleOf('design', fixture({ ledger }))).name, 'Design, building, 2 of 3 requirements built');
});

test('roles: the role counts add up to the requirements tile', async () => {
  const { overviewCardModel } = await import('../ui/public/shape/overview-card.mjs');
  const f = fixture();
  const roles = await rolesFor(f, 'qa');
  const tile = overviewCardModel(f, rowOf(RUNS)).tiles.find((t) => t.key === 'requirements');
  const sum = (key) => roles.reduce((n, r) => n + r[key], 0);
  assert.equal(`${sum('built')} of ${sum('total')}`, tile.value);
});

test('roles: none without a small-runs ledger', async () => {
  assert.deepEqual(await rolesFor({ ...fixture(), ship: { ready: false, mode: null } }, 'design'), []);
});

test('requirementRoleOf: the role of a requirement id, the Requirements tab\'s own rule', async () => {
  const view = await import('../ui/public/shape/feature-view.mjs');
  assert.equal(typeof view.requirementRoleOf, 'function', 'feature-view.mjs exports requirementRoleOf');
  const ids = ['R-po-1', 'R-arch-2', 'R-ux-1', 'R-ops-1', 'R-sec-1', 'R-comp-1', 'R-qa-1', 'R-rel-1', 'R-zz-1'];
  assert.deepEqual(ids.map(view.requirementRoleOf),
    ['product', 'engineering', 'design', 'devops', 'security', 'compliance', 'qa', 'release', 'release']);
  const f = fixture({ ledger: ids.map((id) => ({ id, run: 1 })) });
  assert.deepEqual(view.ledgerEntries(f).map((x) => x.role), ids.map(view.requirementRoleOf), 'ledgerEntries reads the same');
});

// ── the run words and the narrowed runs ──────────────────────────────────────────────────────────────────────────────
test('run words: built, building (paused too), waiting for you, waits', async () => {
  const { runWordOf } = await load();
  const cases = [['done', null, 'built'], ['running', null, 'building'], ['starting', null, 'building'], ['paused', null, 'building'],
    ['approval', null, 'waiting for you'], ['questions', null, 'waiting for you'], ['failed', null, 'waiting for you'],
    ['running', { reason: 'check', held: false }, 'waiting for you'], ['planned', null, 'waits'],
    ['held', { reason: 'check', held: true }, 'waits'],
    // A held stop answer or a held resume waits on another run: "waits", where req-status.mjs runWord reads it as
    // being built or paused (D5 deviation).
    ['running', { reason: 'check', held: true }, 'waits']];
  for (const [state, stop, word] of cases) assert.equal(runWordOf({ index: 1, state, stop }), word, `${state} ${JSON.stringify(stop)}`);
  assert.equal(runWordOf({ index: 4, state: 'paused', heldResume: { after: 3 } }), 'waits', 'a paused run held behind run 3');
});

/** narrowedRunsOf's `leads` as entries: what each narrowed row says before its own word. */
const leadsOf = (got) => {
  assert.ok(got.leads instanceof Map, `narrowedRunsOf returns a leads Map (it returned ${Object.keys(got).join(', ')})`);
  return [...got.leads];
};

test('narrowed runs: the runs that build the role\'s requirements, each led by that role\'s ids in agreed order', async () => {
  const { narrowedRunsOf } = await load();
  const got = narrowedRunsOf(fixture(), 'design');
  assert.deepEqual(Object.keys(got).sort(), ['leads', 'positions'], 'no `words`: a lead is not a state word');
  assert.deepEqual(got.positions, [2, 4]);
  assert.deepEqual(leadsOf(got), [[2, 'R-ux-1, R-ux-2'], [4, 'R-ux-3']]);
});

test('narrowed runs: plain wording counts the requirements', async () => {
  const { narrowedRunsOf } = await load();
  assert.deepEqual(leadsOf(narrowedRunsOf(fixture(), 'design', { plain: true })), [[2, '2 requirements'], [4, '1 requirement']]);
});

test('narrowed runs: a run names only that role\'s ids, whatever its state', async () => {
  const { narrowedRunsOf } = await load();
  const f = fixture({ runs: ['asking', 'scheduled'], ledger: [{ id: 'R-ux-1', run: 1 }, { id: 'R-po-1', run: 1 }, { id: 'R-ux-2', run: 2 }],
    owns: [['R-po-1', 'R-ux-1'], ['R-ux-2']] });
  assert.deepEqual(leadsOf(narrowedRunsOf(f, 'design')), [[1, 'R-ux-1'], [2, 'R-ux-2']]);
});

test('narrowed leads: no state word in any lead', async () => {
  const { narrowedRunsOf } = await load();
  const states = [['done', null], ['running', null], ['starting', null], ['paused', null], ['approval', null], ['questions', null],
    ['failed', null], ['planned', null], ['held', { reason: 'check', held: true }], ['running', { reason: 'check', held: false }],
    ['running', { reason: 'check', held: true }]];
  for (const [state, stop] of states) {
    const f = fixture({ runs: ['working'], ledger: [{ id: 'R-ux-1', run: 1 }], owns: [['R-ux-1']], more: [{ state, stop }] });
    for (const [plain, lead] of [[false, 'R-ux-1'], [true, '1 requirement']]) {
      const where = `${state} ${JSON.stringify(stop)} plain ${plain}`;
      const leads = leadsOf(narrowedRunsOf(f, 'design', { plain }));
      assert.deepEqual(leads, [[1, lead]], where);
      assert.doesNotMatch(leads[0][1], /\b(built|building|waits|waiting)\b/, where);
    }
  }
});

test('narrowed runs: a role with only confirmed requirements has no run', async () => {
  const { narrowedRunsOf } = await load();
  const got = narrowedRunsOf(fixture(), 'compliance');
  assert.deepEqual([got.positions, leadsOf(got)], [[], []]);
});

test('narrowed line: "{Role} · {n} runs", "1 run", "0 runs"', async () => {
  const { narrowLine } = await load();
  assert.equal(narrowLine('Design', 2), DESIGN_LINE);
  assert.equal(narrowLine('Design', 1), 'Design · 1 run');
  assert.equal(narrowLine('Compliance', 0), 'Compliance · 0 runs');
});

test('pure: same input, same output, input untouched', async () => {
  const { overviewRolesOf, narrowedRunsOf } = await load();
  const f = fixture({ runs: ALL_DONE });
  const before = JSON.stringify(f);
  assert.deepEqual(overviewRolesOf(f, { asking: 'qa' }), overviewRolesOf(f, { asking: 'qa' }));
  assert.deepEqual(narrowedRunsOf(f, 'design', { plain: true }), narrowedRunsOf(f, 'design', { plain: true }));
  assert.equal(JSON.stringify(f), before);
});

// ── the painted rows ─────────────────────────────────────────────────────────────────────────────────────────────────
const newDoc = () => trackDom(new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' })).window.document;

test('painted roles: one button per role: dot, icon, name, the one chip and the count, with its full name', async () => {
  const { renderOverviewRoles } = await load();
  const doc = newDoc();
  const host = renderOverviewRoles(doc, await rolesFor(fixture()));
  assert.ok(host.matches('div.ov-roles'));
  const buttons = [...host.children];
  assert.deepEqual(buttons.map((b) => [b.tagName, b.className, b.getAttribute('type'), b.dataset.role, b.getAttribute('aria-pressed'),
    b.getAttribute('aria-label'), b.hasAttribute('tabindex')]),
  ['product', 'engineering', 'design', 'compliance'].map((key, i) => ['BUTTON', 'ov-role row-btn', 'button', key, 'false', NAMES[i], false]));
  const design = buttons[2];
  const [dot, mark, name, badge, count] = design.children;
  assert.equal(design.children.length, 5);
  assert.equal(dot.className, 'status-dot is-peach', 'a static dot: no pulse, no symbol');
  assert.equal(dot.getAttribute('aria-hidden'), 'true');
  assert.equal(mark.outerHTML, icon(doc, ROLE_ICONS.ux, 14).outerHTML);
  assert.deepEqual([name.className, name.textContent], ['ov-role-name', 'Design']);
  assert.deepEqual([badge.className, badge.textContent], ['badge', 'building'], 'the existing neutral chip');
  assert.deepEqual([count.className, count.textContent], ['ov-role-count', '1 of 3']);
  assert.equal(count.title, '1 of 3 requirements built', 'slice 10 (D14): a cut count keeps its tooltip');
});

test('painted roles: each role draws its own icon; Release draws "person"', async () => {
  const { renderOverviewRoles } = await load();
  const doc = newDoc();
  const host = renderOverviewRoles(doc, await rolesFor(everyRole()));
  const wanted = [ROLE_ICONS.product, ROLE_ICONS.architect, ROLE_ICONS.ux, ROLE_ICONS.devops, ROLE_ICONS.security, ROLE_ICONS.compliance,
    ROLE_ICONS.qa, NO_ROLE_ICON];
  assert.deepEqual([...host.querySelectorAll('.ov-role > .ic')].map((n) => n.outerHTML), wanted.map((n) => icon(doc, n, 14).outerHTML));
});

test('painted roles: paintRolePressed changes aria-pressed in place and nothing else', async () => {
  const { renderOverviewRoles, paintRolePressed } = await load();
  const doc = newDoc();
  const host = renderOverviewRoles(doc, await rolesFor(fixture()));
  doc.body.append(host);
  const before = [...host.children];
  const observer = new doc.defaultView.MutationObserver(() => {});
  observer.observe(host, { attributes: true, childList: true, characterData: true, subtree: true });
  const pressed = () => [...host.children].map((b) => b.getAttribute('aria-pressed'));
  paintRolePressed(host, 'design');
  assert.deepEqual(pressed(), ['false', 'false', 'true', 'false']);
  paintRolePressed(host, 'engineering');
  assert.deepEqual(pressed(), ['false', 'true', 'false', 'false']);
  paintRolePressed(host, null);
  assert.deepEqual(pressed(), ['false', 'false', 'false', 'false']);
  const records = observer.takeRecords();
  observer.disconnect();
  assert.deepEqual([...new Set(records.map((r) => `${r.type} ${r.attributeName}`))], ['attributes aria-pressed']);
  assert.deepEqual([...host.children], before, 'the same buttons');
});

// ── the page: pressing a role narrows the runs ───────────────────────────────────────────────────────────────────────
const NOOP = { onAction: () => {}, onTab: () => {}, mountQuestion: () => {}, mountOverview: () => {}, mountDecisions: () => {},
  mountRequirements: () => null, mountStepLog: () => {}, logsHref: (mb) => mb.href || '#' };
const STOP_DEPS = { paintQuestion: () => null, releaseQuestion: () => {}, bindQuestion: () => () => {}, resume: async () => ({ ok: true }) };

/** The whole table's own word and mark by run name, as runStatus words a marked feature's rows. */
const TABLE_STATUS = { done: { word: 'done', mark: 'done' }, working: { word: 'Review · fixing 1 finding', mark: 'live' },
  scheduled: { word: 'waits for run 4', mark: 'faint' } };

/** The feature page as app.js paints it in the feature layout, with Show order offered and a repaint. */
function page(first = {}) {
  const doc = newDoc();
  const root = buildGroupPage(doc);
  doc.body.append(root);
  const state = { runs: RUNS, ledger: LEDGER, owns: OWNS, more: [], gid: 'feat_1', ...first };
  const paint = (next = {}) => {
    Object.assign(state, next);
    const { runs, ledger, owns, more, gid, lead, plain, layout, tab, stops, mode, verify } = state;
    const row = { ...rowOf(runs), groupId: gid };
    const feature = featureOf({ runs, ledger, mode: mode || null, slices: owning(owns, more), verify: verify || null });
    state.row = row;
    paintGroupPage(root, { row, project: 'acme', tab: tab || 'runs', overview: true, logs: true, requirements: layout !== false, feature,
      order: ORDER, shortState: () => 'short', status: (mb) => TABLE_STATUS[runs[mb.position - 1]],
      ...(lead === undefined ? {} : { lead }), ...(plain === undefined ? {} : { plain }), ...(stops ? { stops } : {}) },
    { ...NOOP, stopDeps: STOP_DEPS });
  };
  paint();
  const q = (sel) => root.querySelector(sel);
  const button = (key) => {
    const b = q(`.gpage-card > .gpage-labels button.ov-role[data-role="${key}"]`);
    assert.ok(b, `the Requirements row has the ${key} button`);
    return b;
  };
  const buttons = () => [...root.querySelectorAll('button.ov-role')];
  const pressed = () => buttons().filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.role);
  const rows = () => [...root.querySelectorAll('.gpage-runs .run-member')].map((li) => [li.dataset.key, li.querySelector('.run-member-state')?.textContent]);
  const live = () => q('.gpage-narrow .gpage-narrow-line');
  const showAll = () => q('.gpage-narrow button.gpage-narrow-all');
  /** What the runs part shows: the table, Show order and the Ship line. */
  const runsPart = () => ({ table: q('.gpage-runs').innerHTML, tableHidden: q('.gpage-runs').hidden, orderHidden: q('.gpage-order').hidden,
    ship: q('p.gpage-ship').textContent, shipHidden: q('p.gpage-ship').hidden });
  return { doc, root, state, paint, q, button, buttons, pressed, rows, live, showAll, runsPart };
}
const NARROWED = [['p2', 'R-ux-1, R-ux-2'], ['p4', 'R-ux-3 · Review · fixing 1 finding']];
/** featureView slice rows that branch, so the page offers Show order. */
const ORDER = [[1, []], [2, [1]], [3, [1]], [4, [2]], [5, [3]]]
  .map(([index, buildsOn]) => ({ index, title: `Run ${index}`, kind: null, buildsOn, state: 'planned', waitsFor: buildsOn }));

test('page: the Requirements row lists the role buttons, none pressed, with an empty polite line right before the runs', () => {
  const p = page();
  assert.deepEqual(p.buttons().map((b) => b.getAttribute('aria-label')), NAMES);
  assert.deepEqual(p.pressed(), []);
  assert.ok(p.buttons().every((b) => b.closest('.rd-kv-row[data-fact="requirements"] .rd-kv-v > .ov-roles')));
  const wrap = p.q('.gpage-narrow');
  assert.ok(wrap, 'the narrowed line\'s host');
  assert.equal(wrap.nextElementSibling, p.q('.gpage-runs'));
  assert.equal(wrap.classList.contains('is-on'), false);
  assert.equal(p.live().getAttribute('aria-live'), 'polite');
  assert.equal(p.live().textContent, '');
  assert.equal(p.showAll(), null);
  assert.equal(wrap.closest('[hidden]'), null, 'a live region is never hidden');
  assert.equal(p.live().hidden, false);
});

test('R-ux-2 example: pressing "Design, building, 1 of 3 requirements built" shows "Design · 2 runs" with "Show all" in place of "Show order", and run 2 reads "R-ux-1, R-ux-2"', () => {
  const p = page();
  const design = p.button('design');
  assert.equal(design.getAttribute('aria-label'), 'Design, building, 1 of 3 requirements built');
  assert.equal(p.q('.gpage-order').hidden, false, 'the fixture: Show order is offered');
  const line = p.live();
  design.click();
  assert.equal(p.button('design'), design, 'the pressed button is kept');
  assert.equal(design.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(p.pressed(), ['design']);
  assert.equal(p.live(), line, 'the same live region, so the change is announced');
  assert.equal(line.getAttribute('aria-live'), 'polite');
  assert.equal(line.textContent, DESIGN_LINE);
  assert.equal(line.querySelector('b').textContent, 'Design');
  assert.ok(p.q('.gpage-narrow').classList.contains('is-on'));
  const all = p.showAll();
  assert.ok(all, 'Show all');
  assert.equal(all.textContent, 'Show all');
  assert.equal(all.getAttribute('type'), 'button');
  for (const c of ['btn', 'btn-sm', 'btn-quiet']) assert.ok(all.classList.contains(c), c);
  assert.equal(p.q('.gpage-order').hidden, true, 'Show order gives way');
  assert.deepEqual(p.rows(), NARROWED);
});

test('page: narrowed rows are today\'s rows: no planning row, the run numbers and marks kept, the group row untouched', () => {
  const p = page();
  assert.equal(p.rows().length, 6, 'the fixture: planning and 5 runs');
  p.button('design').click();
  const items = [...p.root.querySelectorAll('.gpage-runs .run-member')];
  assert.deepEqual(items.map((li) => [li.querySelector('.run-member-num').textContent, li.dataset.mark]), [['2', 'done'], ['4', 'live']]);
  assert.ok(p.state.row.planning, 'the row keeps its planning run');
  assert.equal(p.state.row.members.length, 5);
});

test('page: plain wording rows lead with "2 requirements", and the line reads the same', () => {
  const p = page({ plain: true });
  p.button('design').click();
  assert.deepEqual(p.rows(), [['p2', '2 requirements'], ['p4', '1 requirement · Review · fixing 1 finding']]);
  assert.equal(p.live().textContent, DESIGN_LINE);
});

test('page: a press on a part of the button counts as a press on the button', () => {
  const p = page();
  p.button('design').querySelector('.ov-role-name').click();
  assert.deepEqual(p.pressed(), ['design']);
});

test('the open stops stay: the Ship line is hidden while narrowed and the stop list is unchanged', () => {
  const stops = stopLinesOf({ asks: [{ index: 4, runId: 'r4', pipelineId: 'p4', id: 'q4', kind: 'gate', reason: 'check', failed: false, holdsUp: [] }],
    slices: [{ index: 4, state: 'questions', buildsOn: [], waitsFor: [], stop: null }] });
  const p = page({ stops });
  const list = p.q('ol.chat-rc-stops');
  const before = list.outerHTML;
  const cardHash = () => p.doc.defaultView.location.hash;
  p.doc.defaultView.location.hash = '#feature/feat_1';
  assert.equal(p.q('p.gpage-ship').hidden, false, 'the fixture: the Ship line shows');
  p.button('design').click();
  assert.equal(p.q('p.gpage-ship').hidden, true);
  assert.equal(p.q('ol.chat-rc-stops'), list);
  assert.equal(list.outerHTML, before);
  assert.equal(list.closest('[hidden]'), null);
  assert.equal(cardHash(), '#feature/feat_1', 'the filter is not in the address');
  p.paint();
  assert.equal(p.q('p.gpage-ship').hidden, true, 'a repaint keeps the Ship line away');
  assert.equal(p.q('ol.chat-rc-stops').outerHTML, before);
  p.showAll().click();
  assert.equal(p.q('ol.chat-rc-stops').outerHTML, before);
  assert.equal(cardHash(), '#feature/feat_1');
});

test('s14 narrowed: the Verifier row is not drawn, and Show all brings it back', () => {
  const p = page({ verify: { state: 'verifying', round: 1, pipelineId: 'v1', gaps: [], gapsFound: 0 } });
  const verifier = () => [...p.root.querySelectorAll('.gpage-runs .run-member[data-key="verifier"]')].map((li) => li.dataset.line);
  assert.deepEqual(verifier(), ['Verifier · round 1'], 'the full table ends with the Verifier row');
  p.button('design').click();
  assert.deepEqual(verifier(), [], 'narrowed to a role');
  assert.deepEqual(p.rows().map(([key]) => key), ['p2', 'p4'], 'the role\'s runs only');
  p.paint();
  assert.deepEqual(verifier(), [], 'a repaint keeps it away');
  p.showAll().click();
  assert.deepEqual(verifier(), ['Verifier · round 1']);
});

test('press again restores the full table, Show order and the Ship line, and keeps the focus on the button', () => {
  const p = page();
  const before = p.runsPart();
  const design = p.button('design');
  design.click();
  design.focus();   // after the press: a press takes the focus to the narrowed line (R-po-2)
  assert.deepEqual(p.root.__roleFilter, { gid: 'feat_1', role: 'design' });
  assert.notDeepEqual(p.runsPart(), before);
  design.click();
  assert.deepEqual(p.runsPart(), before);
  assert.deepEqual(p.pressed(), []);
  assert.ok(!p.root.__roleFilter, 'no filter');
  assert.equal(p.live().textContent, '');
  assert.equal(p.showAll(), null);
  assert.equal(p.q('.gpage-narrow').classList.contains('is-on'), false);
  assert.equal(p.doc.activeElement, design);
});

test('Show all restores the full table and moves the focus to the role button it cleared', () => {
  const p = page();
  const before = p.runsPart();
  const design = p.button('design');
  design.click();
  const all = p.showAll();
  assert.ok(all, 'Show all');
  all.focus();
  all.click();
  assert.deepEqual(p.runsPart(), before);
  assert.deepEqual(p.pressed(), []);
  assert.equal(p.showAll(), null);
  assert.equal(p.live().textContent, '');
  assert.equal(p.doc.activeElement, design);
});

test('page: an open run order drawing is still open after the filter clears', () => {
  const p = page();
  p.q('.gpage-order-toggle').click();
  p.button('design').click();
  assert.equal(p.q('.gpage-order').hidden, true);
  p.showAll().click();
  assert.equal(p.q('.gpage-order').hidden, false);
  assert.equal(p.q('.gpage-order-toggle').getAttribute('aria-expanded'), 'true');
});

test('page: pressing another role switches the filter in one step', () => {
  const p = page();
  p.button('design').click();
  p.button('product').click();
  assert.equal(p.button('design').getAttribute('aria-pressed'), 'false');
  assert.equal(p.button('product').getAttribute('aria-pressed'), 'true');
  assert.equal(p.live().textContent, 'Product · 2 runs');
  assert.deepEqual(p.rows(), [['p1', 'R-po-1'], ['p5', 'R-po-2 · waits for run 4']]);
  p.button('engineering').click();
  assert.deepEqual(p.pressed(), ['engineering']);
  assert.equal(p.live().textContent, 'Engineering · 1 run');
  assert.deepEqual(p.rows(), [['p3', 'R-arch-1']]);
  assert.equal(p.root.querySelectorAll('.gpage-narrow-all').length, 1, 'one Show all');
});

test('page: a role with 0 runs shows the line alone, announced, with the table hidden', () => {
  const p = page();
  const before = p.runsPart();
  p.button('compliance').click();
  assert.deepEqual(p.pressed(), ['compliance']);
  assert.equal(p.live().getAttribute('aria-live'), 'polite');
  assert.equal(p.live().textContent, 'Compliance · 0 runs');
  assert.equal(p.q('.gpage-runs').hidden, true);
  assert.equal(p.q('p.gpage-ship').hidden, true);
  assert.ok(p.showAll(), 'Show all');
  p.showAll().click();
  assert.equal(p.live().textContent, '');
  assert.deepEqual(p.runsPart(), before);
});

test('narrowed survives a repaint: the filter, the button node and its focus', () => {
  const p = page();
  const design = p.button('design');
  design.click();
  design.focus();   // after the press: a press takes the focus to the narrowed line (R-po-2)
  p.paint();
  p.paint({ plain: false });
  assert.equal(p.button('design'), design);
  assert.equal(p.doc.activeElement, design);
  assert.deepEqual(p.pressed(), ['design']);
  assert.deepEqual(p.rows(), NARROWED);
  assert.equal(p.live().textContent, DESIGN_LINE);
  assert.equal(p.q('.gpage-order').hidden, true);
  assert.equal(p.root.querySelectorAll('.gpage-narrow').length, 1);
  // A run finishes: the roles are rebuilt; the filter and the focus stay with the role.
  p.paint({ runs: ALL_DONE });
  assert.equal(p.button('design').getAttribute('aria-label'), 'Design, supports, 1 of 3 requirements built');
  assert.equal(p.doc.activeElement, p.button('design'));
  assert.deepEqual(p.pressed(), ['design']);
  assert.deepEqual(p.rows(), [['p2', 'R-ux-1, R-ux-2'], ['p4', 'R-ux-3']]);
});

test('page: a tab switch and back keeps the filter', () => {
  const p = page();
  p.button('design').click();
  p.paint({ tab: 'requirements' });
  p.paint({ tab: 'runs' });
  assert.deepEqual(p.pressed(), ['design']);
  assert.deepEqual(p.rows(), NARROWED);
  assert.equal(p.live().textContent, DESIGN_LINE);
});

test('page: another feature clears the filter', () => {
  const p = page();
  p.button('design').click();
  p.paint({ gid: 'feat_2' });
  assert.deepEqual(p.pressed(), []);
  assert.equal(p.rows().length, 6);
  assert.equal(p.live().textContent, '');
  assert.equal(p.q('.gpage-order').hidden, false);
  assert.equal(p.q('p.gpage-ship').hidden, false);
  p.paint({ gid: 'feat_1' });
  assert.deepEqual(p.pressed(), [], 'it does not come back');
});

test('page: a role that is no longer listed clears the filter', () => {
  const p = page();
  p.button('design').click();
  p.paint({ ledger: LEDGER.filter((e) => !e.id.startsWith('R-ux-')) });
  assert.equal(p.q('button.ov-role[data-role="design"]'), null);
  assert.deepEqual(p.pressed(), []);
  assert.equal(p.rows().length, 6);
  assert.equal(p.live().textContent, '');
  assert.equal(p.showAll(), null);
  assert.equal(p.q('.gpage-order').hidden, false);
  assert.equal(p.q('p.gpage-ship').hidden, false);
  p.paint({ ledger: LEDGER });
  assert.deepEqual(p.pressed(), [], 'it does not come back');
});

test('page: a lead answering after the first paint lists the asking role first, keeping the focus and the filter', () => {
  const p = page();
  const early = p.button('design');
  early.click();
  early.focus();   // after the press: a press takes the focus to the narrowed line (R-po-2)
  p.paint({ lead: 'architect' });
  assert.deepEqual(p.buttons().map((b) => b.dataset.role), ['engineering', 'product', 'design', 'compliance']);
  assert.equal(p.button('engineering').getAttribute('aria-label'), 'Engineering, asks, 1 of 1 requirements built');
  assert.equal(p.doc.activeElement, p.button('design'));
  assert.deepEqual(p.pressed(), ['design']);
  assert.deepEqual(p.rows(), NARROWED);
});

test('page: the layout switched off and on again binds the press once', () => {
  const p = page();
  p.button('design').click();
  p.paint({ layout: false });
  assert.equal(p.q('.ov-role'), null);
  assert.equal(p.q('.gpage-narrow'), null);
  assert.equal(p.rows().length, 6, 'outside the layout the table is whole');
  assert.equal(p.q('p.gpage-ship').hidden, false);
  p.paint({ layout: true });
  p.paint();
  if (p.pressed().length) p.button('design').click();   // whatever was kept, start from nothing pressed
  assert.deepEqual(p.pressed(), []);
  p.button('design').click();
  assert.deepEqual(p.pressed(), ['design'], 'one press, one toggle');
  assert.equal(p.root.querySelectorAll('.gpage-narrow').length, 1);
});

// ── a press brings the narrowed line into view (R-po-2) ──────────────────────────────────────────────────────────────
// jsdom lays nothing out, so the geometry is stubbed: a window 768px high, the sticky bar over its top 57px and the chat
// dock's clearance (96px unless the style says otherwise) under its bottom, so a line is in view between 57 and 672.
const BAR = { top: 0, bottom: 57 };
const OFF = { top: 2000, bottom: 2024 };
const IN = { top: 300, bottom: 324 };
const SMOOTH = { top: OFF.top, behavior: 'smooth' };   // the line's distance from the scroller's top (no margin here)
const JUMP = { ...SMOOTH, behavior: 'auto' };
const NO_SCROLL_FOCUS = { preventScroll: true };
const boxAt = (el, at) => {
  el.getBoundingClientRect = () => { const { top, bottom } = at(); return { top, bottom, left: 0, right: 400, x: 0, y: top, width: 400, height: bottom - top }; };
};

/** Stubs the geometry and records every scrollBy call (on any element or the window), every scrollIntoView call and every
 *  focus() call on the line. */
function geometry(root, { line = OFF } = {}) {
  const win = root.ownerDocument.defaultView;
  const wrap = root.querySelector('.gpage-narrow');
  const node = root.querySelector('.gpage-narrow-line');
  const bar = root.querySelector('.gpage-bar');
  const g = { win, wrap, node, at: line, scrolls: [], intoView: 0, focuses: [], log: [] };
  Object.defineProperty(win, 'innerHeight', { configurable: true, writable: true, value: 768 });
  boxAt(node, () => g.at);
  if (wrap) boxAt(wrap, () => g.at);
  if (bar) boxAt(bar, () => BAR);
  const scrolled = (el, opts) => { g.scrolls.push({ el, opts }); g.log.push('scroll'); };
  win.Element.prototype.scrollBy = function (opts) { scrolled(this, opts); };
  win.scrollBy = (opts) => scrolled(win, opts);
  win.Element.prototype.scrollIntoView = () => { g.intoView += 1; };
  node.focus = function (opts) { g.focuses.push(opts); g.log.push('focus'); win.HTMLElement.prototype.focus.call(this, opts); };
  return g;
}
/** Whether the first scroll moved what a press may move: the page's own scroller, else the window. Read with assert.ok:
 *  a failed assert.equal inspects a whole DOM node, which takes minutes. */
const moves = (g) => g.scrolls[0].el === (g.node.closest('.group-screen-detail') || g.win);
const reduceMotion = (win) => {
  win.matchMedia = (query) => ({ matches: /\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/.test(query), media: query,
    addEventListener() {}, removeEventListener() {} });
};
/** Records the options of every focus() call on `el`, and still focuses it. */
function focusSpy(el) {
  const calls = [];
  const win = el.ownerDocument.defaultView;
  el.focus = function (opts) { calls.push(opts); win.HTMLElement.prototype.focus.call(this, opts); };
  return calls;
}
/** The narrowed line as the feature page holds it, without the page: `scroller` is the rect of a .group-screen-detail. */
function narrowFixture({ line = OFF, bar = true, scroller = null } = {}) {
  const doc = newDoc();
  doc.body.innerHTML = '<button type="button" class="elsewhere">x</button><div class="gpage">'
    + (bar ? '<div class="gpage-bar rd-bar"></div>' : '')
    + '<div class="gpage-panel" data-tab="runs"><div class="gpage-narrow is-on">'
    + '<span class="gpage-narrow-line" tabindex="-1" aria-live="polite">Design · 2 runs</span></div></div></div>';
  const root = doc.querySelector('.gpage');
  if (scroller) {
    const pane = doc.createElement('div');
    pane.className = 'group-screen-detail';
    root.before(pane);
    pane.append(root);
    boxAt(pane, () => scroller);
  }
  const elsewhere = doc.querySelector('.elsewhere');
  elsewhere.focus();
  return { doc, root, elsewhere, ...geometry(root, { line }) };
}
async function reveal() {
  const { revealNarrowLine } = await load();
  assert.equal(typeof revealNarrowLine, 'function', 'overview-roles.mjs exports revealNarrowLine');
  return revealNarrowLine;
}
/** Reveals a fresh fixture: what it returned, and how often it scrolled. */
async function revealed(opts, before = () => {}) {
  const run = await reveal();
  const f = narrowFixture(opts);
  before(f);
  const got = run(f.root, f.win);
  assert.equal(f.doc.activeElement, f.node, 'the focus is on the line');
  return [got, f.scrolls.length];
}

test('revealNarrowLine: an off-screen line scrolls the page once, smoothly, then focuses the line', async () => {
  const run = await reveal();
  const f = narrowFixture();
  assert.equal(run(f.root, f.win), 'scrolled');
  assert.equal(f.scrolls.length, 1);
  assert.ok(moves(f), 'no scroller of its own here: the window moves');
  assert.equal(f.intoView, 0);
  assert.deepEqual(f.scrolls[0].opts, SMOOTH);
  assert.deepEqual(f.focuses, [NO_SCROLL_FOCUS]);
  assert.deepEqual(f.log, ['scroll', 'focus'], 'the focus comes after the scroll');
  assert.equal(f.doc.activeElement, f.node);
});

test('revealNarrowLine: only the page\'s own scroller moves, under the line\'s scroll margin, never an ancestor', async () => {
  const run = await reveal();
  const f = narrowFixture({ scroller: { top: 48, bottom: 720 }, line: { top: 1098, bottom: 1122 } });
  f.wrap.style.scrollMarginTop = '69px';
  assert.equal(run(f.root, f.win), 'scrolled');
  assert.deepEqual(f.scrolls.map((s) => [s.el.className, s.opts]), [['group-screen-detail', { top: 1098 - 48 - 69, behavior: 'smooth' }]]);
  assert.equal(f.intoView, 0, 'scrollIntoView would also scroll the app shell, which hides its overflow and cannot be scrolled back');
});

test('revealNarrowLine: a line above the bar (top < 57) is scrolled', async () => {
  assert.deepEqual(await revealed({ line: { top: -400, bottom: -376 } }), ['scrolled', 1]);
});

test('revealNarrowLine: a line in view returns \'focused\', with no scroll and the focus on the line', async () => {
  const run = await reveal();
  const f = narrowFixture({ line: IN });
  assert.equal(run(f.root, f.win), 'focused');
  assert.equal(f.scrolls.length, 0);
  assert.deepEqual(f.focuses, [NO_SCROLL_FOCUS]);
  assert.equal(f.doc.activeElement, f.node);
});

test('revealNarrowLine: a line under the sticky bar counts as out', async () => {
  assert.deepEqual(await revealed({ line: { top: 20, bottom: 44 } }), ['scrolled', 1]);
});

test('revealNarrowLine: a line under the dock counts as out', async () => {
  assert.deepEqual(await revealed({ line: { top: 676, bottom: 700 } }), ['scrolled', 1]);
  assert.deepEqual(await revealed({ line: { top: 636, bottom: 660 } }), ['focused', 0]);
});

test('revealNarrowLine: a line touching the bar or the dock\'s edge is in view; one pixel past is out', async () => {
  assert.deepEqual(await revealed({ line: { top: 57, bottom: 81 } }), ['focused', 0]);
  assert.deepEqual(await revealed({ line: { top: 648, bottom: 672 } }), ['focused', 0]);
  assert.deepEqual(await revealed({ line: { top: 56, bottom: 80 } }), ['scrolled', 1]);
  assert.deepEqual(await revealed({ line: { top: 649, bottom: 673 } }), ['scrolled', 1]);
});

test('revealNarrowLine: without a bar the visible area\'s top is the bound', async () => {
  assert.deepEqual(await revealed({ bar: false, line: { top: 0, bottom: 24 } }), ['focused', 0]);
  assert.deepEqual(await revealed({ bar: false, line: { top: -1, bottom: 23 } }), ['scrolled', 1]);
});

test('revealNarrowLine: the visible area is the .group-screen-detail scroller, clipped to the window', async () => {
  const short = { top: 0, bottom: 500 };   // in view down to 500 - 96 = 404
  assert.deepEqual(await revealed({ scroller: short, line: { top: 426, bottom: 450 } }), ['scrolled', 1], 'under the scroller\'s dock');
  assert.deepEqual(await revealed({ scroller: short, line: IN }), ['focused', 0]);
  assert.deepEqual(await revealed({ scroller: { top: 200, bottom: 768 }, bar: false, line: { top: 150, bottom: 174 } }), ['scrolled', 1],
    'above the scroller');
  assert.deepEqual(await revealed({ scroller: { top: -500, bottom: 2000 }, line: { top: 700, bottom: 724 } }), ['scrolled', 1],
    'inside the scroller but under the window\'s dock');
});

test('revealNarrowLine: the dock clearance is --ask-dock-clearance when it parses as px, else 96', async () => {
  const clearance = (value) => ({ root, win }) => {
    const real = win.getComputedStyle.bind(win);
    win.getComputedStyle = (el, ...rest) => (el === root
      ? { getPropertyValue: (name) => (name === '--ask-dock-clearance' ? value : '') } : real(el, ...rest));
  };
  const line = { top: 576, bottom: 600 };   // in view with 96px, out with 200px (bound 568)
  assert.deepEqual(await revealed({ line }, clearance('200px')), ['scrolled', 1]);
  assert.deepEqual(await revealed({ line: { top: 700, bottom: 724 } }, clearance('0px')), ['focused', 0]);
  for (const value of ['', 'calc(var(--x) + 4px)']) {
    assert.deepEqual(await revealed({ line }, clearance(value)), ['focused', 0], `"${value}": 96, in`);
    assert.deepEqual(await revealed({ line: { top: 676, bottom: 700 } }, clearance(value)), ['scrolled', 1], `"${value}": 96, out`);
  }
});

test('revealNarrowLine: reduced motion scrolls with behavior \'auto\', not \'smooth\'', async () => {
  const run = await reveal();
  const f = narrowFixture();
  reduceMotion(f.win);
  assert.equal(run(f.root, f.win), 'scrolled');
  assert.deepEqual(f.scrolls.map((s) => s.opts), [JUMP]);
});

test('revealNarrowLine: without matchMedia it is smooth; a throwing matchMedia is smooth', async () => {
  const run = await reveal();
  const none = narrowFixture();
  none.win.matchMedia = undefined;
  run(none.root, none.win);
  assert.deepEqual(none.scrolls.map((s) => s.opts), [SMOOTH]);
  const broken = narrowFixture();
  broken.win.matchMedia = () => { throw new Error('no media queries'); };
  assert.equal(run(broken.root, broken.win), 'scrolled');
  assert.deepEqual(broken.scrolls.map((s) => s.opts), [SMOOTH]);
});

test('revealNarrowLine: geometry that throws counts as in view', async () => {
  assert.deepEqual(await revealed({}, ({ node }) => { node.getBoundingClientRect = () => { throw new Error('no layout'); }; }),
    ['focused', 0]);
  assert.deepEqual(await revealed({}, ({ win }) => { win.getComputedStyle = () => { throw new Error('no styles'); }; }),
    ['focused', 0]);
});

test('revealNarrowLine: a throwing scroll still focuses the line', async () => {
  const run = await reveal();
  const f = narrowFixture();
  let tried = 0;
  f.win.scrollBy = () => { tried += 1; throw new Error('cannot scroll'); };
  run(f.root, f.win);
  assert.equal(tried, 1);
  assert.deepEqual(f.focuses, [NO_SCROLL_FOCUS]);
  assert.equal(f.doc.activeElement, f.node);
});

test('revealNarrowLine: no root, no window, or no line returns null and does nothing', async () => {
  const run = await reveal();
  const cases = {
    'no root': (f) => run(null, f.win),
    'no window': (f) => run(f.root, null),
    'no line': (f) => { f.node.remove(); return run(f.root, f.win); },
    'no host': (f) => { f.wrap.className = ''; return run(f.root, f.win); },
    'not connected': (f) => { f.root.remove(); return run(f.root, f.win); },
  };
  for (const [name, call] of Object.entries(cases)) {
    const f = narrowFixture();
    assert.equal(call(f), null, name);
    assert.deepEqual([f.scrolls.length, f.focuses.length], [0, 0], name);
    assert.equal(f.doc.activeElement, f.elsewhere, `${name}: the focus is unchanged`);
  }
});

// ── the page: where a press takes the person (R-po-2) ────────────────────────────────────────────────────────────────
// Security's requirements sit in runs 1, 3 and 5.
const SECURITY = { ledger: [{ id: 'R-sec-1', run: 1, built: true }, { id: 'R-po-1', run: 2, built: true },
  { id: 'R-sec-2', run: 3, built: true }, { id: 'R-sec-3', run: 5, mark: 'wait' }],
  owns: [['R-sec-1'], ['R-po-1'], ['R-sec-2'], [], ['R-sec-3']] };

test('R-po-2 example: "Security" clicked with its line off-screen scrolls to "Security · 3 runs" and focuses it; with reduced motion it jumps', () => {
  for (const [reduced, opts] of [[false, SMOOTH], [true, JUMP]]) {
    const p = page(SECURITY);
    const g = geometry(p.root);
    if (reduced) reduceMotion(g.win);
    p.button('security').click();
    assert.equal(p.live().textContent, 'Security · 3 runs');
    assert.equal(g.scrolls.length, 1, `reduced ${reduced}: one scroll`);
    assert.ok(moves(g));
    assert.deepEqual(g.scrolls[0].opts, opts, `reduced ${reduced}`);
    assert.equal(p.doc.activeElement, p.live(), `reduced ${reduced}: the focus lands on the line`);
    assert.equal(p.doc.activeElement.textContent, 'Security · 3 runs');
  }
});

test('R-po-2: pressing a role whose line is off-screen scrolls once and focuses "Design · 2 runs"', () => {
  const p = page();
  const g = geometry(p.root);
  p.button('design').click();
  assert.equal(g.scrolls.length, 1);
  assert.ok(moves(g));
  assert.deepEqual(g.scrolls[0].opts, SMOOTH);
  assert.deepEqual(g.focuses, [NO_SCROLL_FOCUS]);
  assert.equal(p.doc.activeElement, p.live());
  assert.ok(p.doc.activeElement.classList.contains('gpage-narrow-line'));
  assert.equal(p.doc.activeElement.textContent, DESIGN_LINE);
  assert.equal(p.doc.activeElement.getAttribute('tabindex'), '-1');
  assert.equal(p.doc.activeElement.getAttribute('aria-live'), 'polite');
  assert.equal(p.live().nextElementSibling, p.showAll(), 'Tab from the line reaches Show all');
});

test('page: the line already in view: no scroll, the focus moves to the line', () => {
  const p = page();
  const g = geometry(p.root, { line: IN });
  const design = p.button('design');
  design.focus();
  design.click();
  assert.equal(g.scrolls.length, 0);
  assert.deepEqual(g.focuses, [NO_SCROLL_FOCUS]);
  assert.equal(p.doc.activeElement, p.live());
  assert.equal(p.doc.activeElement.textContent, DESIGN_LINE);
});

test('page: a line under the sticky bar counts as out', () => {
  const p = page();
  const g = geometry(p.root, { line: { top: 20, bottom: 44 } });
  p.button('design').click();
  assert.equal(g.scrolls.length, 1);
  assert.equal(p.doc.activeElement, p.live());
});

test('page: a line under the dock counts as out', () => {
  const p = page();
  const g = geometry(p.root, { line: { top: 676, bottom: 700 } });
  p.button('design').click();
  assert.equal(g.scrolls.length, 1);
  assert.equal(p.doc.activeElement, p.live());
});

test('page: clearing by a second press or by Show all scrolls 0 times and focuses with preventScroll', () => {
  const p = page();
  const g = geometry(p.root);
  const design = p.button('design');
  const onButton = focusSpy(design);
  const pressRevealing = () => {
    const b = p.button('design');
    b.focus();   // as a real click does
    b.click();
    assert.equal(g.scrolls.length, 1, 'the fixture: the press scrolls to the line');
    assert.equal(p.doc.activeElement, p.live());
    g.scrolls.length = 0;
    g.focuses.length = 0;
    onButton.length = 0;
  };
  // A second press on the pressed role: the focus stays on the button.
  pressRevealing();
  design.focus();
  design.click();
  assert.deepEqual(p.pressed(), []);
  assert.equal(g.scrolls.length, 0, 'second press');
  assert.equal(g.focuses.length, 0, 'second press: nothing moves the focus to the emptied line');
  assert.equal(p.doc.activeElement, design);
  // Show all gives the focus back to the role button, without scrolling to it.
  pressRevealing();
  p.showAll().focus();
  p.showAll().click();
  assert.deepEqual(p.pressed(), []);
  assert.equal(g.scrolls.length, 0, 'Show all');
  assert.deepEqual(onButton, [NO_SCROLL_FOCUS]);
  assert.equal(p.doc.activeElement, design);
  // Another feature.
  pressRevealing();
  p.paint({ gid: 'feat_2' });
  assert.deepEqual(p.pressed(), []);
  assert.equal(g.scrolls.length, 0, 'another feature');
  // A role that is gone.
  p.paint({ gid: 'feat_1' });
  pressRevealing();
  p.paint({ ledger: LEDGER.filter((e) => !e.id.startsWith('R-ux-')) });
  assert.deepEqual(p.pressed(), []);
  assert.equal(g.scrolls.length, 0, 'a role that is gone');
});

test('page: reduced motion: the press scrolls with behavior \'auto\'', () => {
  const p = page();
  const g = geometry(p.root);
  reduceMotion(g.win);
  p.button('design').click();
  assert.deepEqual(g.scrolls.map((s) => s.opts), [JUMP]);
  assert.notEqual(g.scrolls[0].opts.behavior, 'smooth');
});

test('page: a repaint while the line has the focus does not scroll and keeps the focus on the line', () => {
  const p = page();
  const g = geometry(p.root);
  p.button('design').click();
  const line = p.live();
  assert.equal(g.scrolls.length, 1, 'the fixture: the press scrolls to the line');
  assert.equal(p.doc.activeElement, line);
  for (const next of [{}, { plain: false }, { runs: ALL_DONE }]) {
    p.paint(next);
    assert.equal(g.scrolls.length, 1, `${JSON.stringify(next)}: no further scroll`);
    assert.equal(p.live(), line, 'the same node');
    assert.equal(p.doc.activeElement, line, `${JSON.stringify(next)}: still focused`);
  }
  p.paint({ tab: 'requirements' });
  p.paint({ tab: 'runs' });
  assert.equal(g.scrolls.length, 1, 'a tab switch does not scroll');
});

test('page: a card rebuild refocuses the role button with preventScroll', () => {
  const p = page();
  const old = p.button('design');
  old.focus();
  const win = p.doc.defaultView;
  const calls = [];
  win.HTMLButtonElement.prototype.focus = function (opts) { calls.push([this, opts]); win.HTMLElement.prototype.focus.call(this, opts); };
  p.paint({ runs: ALL_DONE });   // a run finishes: the roles are rebuilt
  const next = p.button('design');
  assert.notEqual(next, old, 'the fixture: the button was rebuilt');
  assert.equal(p.doc.activeElement, next);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], next);
  assert.deepEqual(calls[0][1], NO_SCROLL_FOCUS);
});

test('page: switching roles while the line is in view does not scroll', () => {
  const p = page();
  const g = geometry(p.root);
  p.button('design').click();
  assert.equal(g.scrolls.length, 1, 'the fixture: the first press scrolls to the line');
  g.at = IN;
  const product = p.button('product');
  product.focus();
  product.click();
  assert.equal(g.scrolls.length, 1, 'no further scroll');
  assert.equal(p.live().textContent, 'Product · 2 runs');
  assert.equal(p.doc.activeElement, p.live());
  assert.deepEqual(g.focuses.at(-1), NO_SCROLL_FOCUS);
});

test('page: a role with 0 runs off-screen is revealed too', () => {
  const p = page();
  const g = geometry(p.root);
  p.button('compliance').click();
  assert.equal(g.scrolls.length, 1);
  assert.ok(moves(g));
  assert.equal(p.doc.activeElement, p.live());
  assert.equal(p.doc.activeElement.textContent, 'Compliance · 0 runs');
});

// ── the styles ───────────────────────────────────────────────────────────────────────────────────────────────────────
const CSS = () => cssRules(readFileSync(new URL('../ui/public/runs/group-page.css', import.meta.url), 'utf8'));
const selectorsOf = (rule) => rule.sel.split(/,(?![^()]*\))/).map((s) => s.trim());
const declsOf = (body) => body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
  const at = d.indexOf(':');
  return [d.slice(0, at).trim(), d.slice(at + 1).trim()];
});
const NARROW_QUERY = /@container\s+gpage-card\s*\(\s*max-width\s*:\s*598px\s*\)/;
const lastCompound = (selector) => selector.split(/(?![^()]*\))[\s>+~]+/).at(-1);
/** Every declaration of the wide (no query) or 598px rules for `sel` itself (it may be scoped under an ancestor). */
const declsFor = (sel, { narrow = false } = {}) => CSS()
  .filter((r) => (narrow ? NARROW_QUERY.test(r.media) : !r.media) && selectorsOf(r).some((s) => lastCompound(s) === sel))
  .flatMap((r) => declsOf(r.body));
const valueOf = (decls, prop) => decls.filter(([p]) => p === prop).at(-1)?.[1] ?? null;
const ownRules = () => CSS().filter((r) => /\.(?:ov-role|gpage-narrow)/.test(r.sel));

test('css: the roles stand in a row-first grid of 2 columns, 1 at a card 598px wide or narrower', () => {
  const wide = declsFor('.ov-roles');
  assert.equal(valueOf(wide, 'display'), 'grid');
  assert.match(valueOf(wide, 'grid-template-columns') || '', /^repeat\(2,\s*minmax\(0,\s*1fr\)\)$/);
  assert.equal(valueOf(wide, 'columns'), null, 'row-first: never CSS columns');
  assert.equal(valueOf(wide, 'column-count'), null);
  assert.match(valueOf(declsFor('.ov-roles', { narrow: true }), 'grid-template-columns') || '', /^(?:minmax\(0,\s*1fr\)|1fr)$/);
});

/** The colour that wins an element's top border in group-page.css ('' none), with or without the 598px rules. */
function topLine(el, { narrow }) {
  const weight = (sel) => {
    let extra = 0;
    const s = sel.replace(/:(?:not|is|has)\(([^()]*)\)/g, (_, inner) => { extra += Math.max(...inner.split(',').map((x) => weight(x.trim()))); return ''; });
    const classes = (s.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!:)[\w-]+(?:\([^()]*\))?/g) || []).length;
    const types = (s.replace(/\[[^\]]*\]|\([^()]*\)/g, '').match(/(?:^|[\s>+~])[a-z][\w-]*/gi) || []).length;
    return classes * 100 + types + extra;
  };
  const found = [];
  CSS().forEach((r, order) => {
    if (r.media && !(narrow && NARROW_QUERY.test(r.media))) return;
    let best = -1;
    for (const sel of selectorsOf(r)) {
      let hit = false;
      try { hit = el.matches(sel); } catch { hit = false; }
      if (hit) best = Math.max(best, weight(sel));
    }
    if (best >= 0) found.push({ best, order, decls: declsOf(r.body) });
  });
  let colour = '';
  let drawn = false;
  const colourIn = (v) => v.match(/var\(--[\w-]+\)|transparent/)?.[0] || '';
  for (const { decls } of found.sort((a, b) => a.best - b.best || a.order - b.order)) {
    for (const [prop, value] of decls) {
      if (prop === 'border' || prop === 'border-top') { drawn = !/^(?:0|0px|none)\b/.test(value); colour = colourIn(value); }
      else if (prop === 'border-top-color' || prop === 'border-color') colour = colourIn(value);
      else if (prop === 'border-top-width' || prop === 'border-top-style') drawn = !/^(?:0|0px|none)\b/.test(value);
    }
  }
  return drawn && colour !== 'transparent' ? colour : '';
}

test('css: one --line divides the role rows: none above the first row of a column, none on the pressed row', async () => {
  const { renderOverviewRoles } = await load();
  const doc = newDoc();
  const host = renderOverviewRoles(doc, await rolesFor(everyRole()));
  // Where the page puts it, so a rule scoped under the card or the label rows matches.
  doc.body.innerHTML = '<div class="gpage"><section class="gpage-card rd-sheet"><dl class="rd-kv gpage-labels">'
    + '<div class="rd-kv-row" data-fact="requirements"><dd class="rd-kv-v"></dd></div></dl></section></div>';
  doc.querySelector('.rd-kv-v').append(host);
  const rows = [...host.children];
  const LINE = 'var(--line)';
  assert.deepEqual(rows.slice(0, 4).map((r) => topLine(r, { narrow: false })), ['', '', LINE, LINE], 'two columns');
  assert.deepEqual(rows.slice(0, 4).map((r) => topLine(r, { narrow: true })), ['', LINE, LINE, LINE], 'one column');
  rows[2].setAttribute('aria-pressed', 'true');
  assert.equal(topLine(rows[2], { narrow: false }), '');
  assert.equal(topLine(rows[2], { narrow: true }), '');
});

test('css: the role row is the shared Row button, reads --field when pressed (its badge --panel), and its name is cut with "…"', () => {
  const row = declsFor('.ov-role');
  assert.equal(valueOf(row, 'display'), 'flex');
  assert.equal(valueOf(row, 'width'), 'auto', 'a grid cell, not .row-btn\'s full width');
  // Transparent, the --hover fill, the corner and the focus ring come from .row-btn (buttons-component.css), not a copy.
  const shared = readFileSync(new URL('../ui/public/design-system/buttons-component.css', import.meta.url), 'utf8');
  assert.match(shared, /\.row-btn\{[^}]*background:none[^}]*border-radius:var\(--r-sm\)/);
  assert.match(shared, /\.row-btn:hover\{background:var\(--hover\);\}/);
  const own = ownRules().filter((r) => !r.media && /\.ov-role(?![-\w])/.test(r.sel)).flatMap((r) => declsOf(r.body)).map(([p]) => p);
  for (const p of ['border-radius', 'cursor', 'font', 'outline']) assert.ok(!own.includes(p), `no copy of .row-btn's ${p}`);
  const bg = (re) => ownRules().filter((r) => !r.media && re.test(r.sel)).flatMap((r) => declsOf(r.body))
    .filter(([p]) => p === 'background' || p === 'background-color').map(([, v]) => v);
  assert.deepEqual(bg(/\.ov-role(?![-\w])[^,]*:hover/), [], 'hover is .row-btn\'s');
  assert.ok(bg(/\.ov-role(?![-\w])[^,{]*\[aria-pressed="?true"?\]$/).includes('var(--field)'), 'pressed');
  assert.deepEqual(bg(/\[aria-pressed="?true"?\]\s*>\s*\.badge$/), ['var(--panel)'], 'the pressed row\'s chip keeps its edge');
  const name = declsFor('.ov-role-name');
  assert.match(valueOf(name, 'min-width') || '', /^0(?:px)?$/);
  assert.equal(valueOf(name, 'text-overflow'), 'ellipsis');
  assert.equal(valueOf(name, 'overflow'), 'hidden');
  assert.equal(valueOf(name, 'white-space'), 'nowrap');
  assert.equal(valueOf(declsFor('.ov-role-count'), 'white-space'), 'nowrap');
});

// Slice 10 (R-qa-6): every badge of a column starts at one x, whatever the role's name is.
test('css: the role name is a fixed var(--ov-role-name) column that does not shrink, set once on .ov-roles', () => {
  assert.equal((valueOf(declsFor('.ov-role-name'), 'flex') || '').replace(/\s+/g, ' '), '0 0 var(--ov-role-name)');
  assert.match(valueOf(declsFor('.ov-roles'), '--ov-role-name') || '', /^\d+(?:\.\d+)?(?:em|rem|px|ch)$/, 'one length for every role');
  assert.equal(CSS().flatMap((r) => declsOf(r.body)).filter(([p]) => p === '--ov-role-name').length, 1, 'no role, state or width resets it');
});

test('css: only the count gives way: it shrinks with "…", the badge never shrinks or wraps', () => {
  const count = declsFor('.ov-role-count');
  assert.equal((valueOf(count, 'flex') || '').replace(/\s+/g, ' '), '0 1 auto');
  assert.match(valueOf(count, 'min-width') || '', /^0(?:px)?$/);
  assert.equal(valueOf(count, 'overflow'), 'hidden');
  assert.equal(valueOf(count, 'text-overflow'), 'ellipsis');
  assert.equal(valueOf(count, 'white-space'), 'nowrap');
  assert.equal(valueOf(count, 'margin-left'), 'auto');
  const gate = cssRules(readFileSync(new URL('../ui/public/runs/run-page-gate.css', import.meta.url), 'utf8'))
    .filter((r) => !r.media && selectorsOf(r).includes('.badge')).flatMap((r) => declsOf(r.body));
  assert.equal(valueOf(gate, 'flex'), '0 0 auto');
  assert.equal(valueOf(gate, 'white-space'), 'nowrap');
  const overrides = CSS().filter((r) => /\.badge(?![-\w])/.test(r.sel)).flatMap((r) => declsOf(r.body))
    .filter(([p]) => p === 'flex' || p === 'flex-shrink' || p === 'min-width');
  assert.deepEqual(overrides, [], 'no group-page rule makes a badge shrink');
});

test('css: the 598px rule holds only the roles\' one column and divider; the tiles and head rules keep 520px', () => {
  const narrow = CSS().filter((r) => NARROW_QUERY.test(r.media || ''));
  assert.ok(narrow.length, 'the fixture: the 598px rule exists');
  assert.deepEqual(narrow.flatMap((r) => selectorsOf(r)).filter((s) => !/^\.ov-roles(?![-\w])/.test(s)), []);
  const at520 = (name) => CSS().filter((r) => new RegExp(`@container\\s+${name}\\s*\\(\\s*max-width\\s*:\\s*520px\\s*\\)`).test(r.media || ''));
  assert.ok(at520('gpage-card').some((r) => /\.gpage-tiles/.test(r.sel)), 'the tiles keep 520px');
  assert.ok(at520('gpage-card').every((r) => !/\.ov-role/.test(r.sel)), 'no role rule stays at 520px');
  assert.ok(at520('rd-head').some((r) => /\.rd-head-acts/.test(r.sel)), 'the head keeps 520px');
});

test('css: the badge is the existing chip: no badge rule of its own', () => {
  assert.ok(declsFor('.ov-role').length, 'the fixture: the role row has its rule');
  assert.equal(CSS().some((r) => /\.ov-role-badge/.test(r.sel)), false);
});

test('css: the narrowed line takes no space unless it is on, and is never hidden from screen readers', () => {
  assert.ok(ownRules().some((r) => /\.gpage-narrow/.test(r.sel)), 'the fixture: the narrowed line has a rule');
  const boxed = ownRules().filter((r) => selectorsOf(r).some((s) => /\.gpage-narrow(?![-\w])/.test(lastCompound(s)) && !s.includes('.is-on')))
    .flatMap((r) => declsOf(r.body))
    .filter(([p, v]) => /^(?:padding|border|margin|min-height|height)(?:-|$)/.test(p) && p !== 'border-radius' && !/^(?:0(?:px)?\s*)+$|^none$/.test(v));
  assert.deepEqual(boxed, []);
  const gone = ownRules().filter((r) => selectorsOf(r).some((s) => /^\.gpage-narrow(?:-line)?(?![-\w])/.test(lastCompound(s))))
    .filter((r) => declsOf(r.body).some(([p, v]) => (p === 'display' && v === 'none') || (p === 'visibility' && v === 'hidden')));
  assert.deepEqual(gone.map((r) => r.sel), []);
  const on = declsFor('.gpage-narrow.is-on');
  assert.equal(valueOf(on, 'background') || valueOf(on, 'background-color'), 'var(--field)');
  assert.equal(valueOf(on, 'border-radius'), 'var(--r-ctrl)');
});

test('css: the narrowed list keeps clear of the sticky bar and the line shows the row ring', () => {
  assert.equal(valueOf(declsFor('.gpage-narrow'), 'scroll-margin-top'), '69px', 'the Ship card\'s value');
  const ring = declsFor('.gpage-narrow-line:focus-visible');
  assert.equal(valueOf(ring, 'outline'), '2px solid var(--ink)');
  assert.equal(valueOf(ring, 'outline-offset'), '-2px');
});

test('css: the new rules use tokens only: no raw colour, no animation, the control radius, no pill', () => {
  const rules = ownRules();
  assert.ok(rules.length, 'the role row and the narrowed line have rules');
  const bad = rules.flatMap((r) => declsOf(r.body).filter(([p, v]) => /#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch)\(/i.test(v)
    || p.startsWith('animation')
    || (p === 'border-radius' && !/^(?:var\(--r-ctrl\)|0(?:px)?)$/.test(v))).map(([p, v]) => `${r.sel} { ${p}: ${v} }`));
  assert.deepEqual(bad, []);
});

// ── Slice 12 (H9, D2, D4): with the flag on, a marked feature's role row counts criteria, "criterion" when m is 1 ──────
/** Runs `fn(doc)` with a page whose <html> carries `flags` as the global document. */
async function onCriteriaPage(flags, fn) {
  const had = Object.hasOwn(globalThis, 'document');
  const prev = globalThis.document;
  const doc = trackDom(new JSDOM(`<!doctype html><html data-flags="${flags}"><body></body></html>`, { url: 'http://localhost/' })).window.document;
  globalThis.document = doc;
  try { return await fn(doc); } finally { if (had) globalThis.document = prev; else delete globalThis.document; }
}
const CRITERIA_NAMES = ['Product, supports, 1 of 2 criteria built', 'Engineering, done, 1 of 1 criterion built',
  'Design, building, 1 of 3 criteria built', 'Compliance, supports, 0 of 1 criterion built'];
/** Every text, title and accessible name under `host`. */
const saidUnder = (host) => [host.textContent, ...[...host.querySelectorAll('*')].flatMap((e) => ['title', 'aria-label', 'aria-description']
  .map((a) => e.getAttribute(a) || ''))].join('\n');

test('H9: flag on and marked, each role reads "{b} of {m} criteria built", "criterion" when m is 1, in its name and its count tooltip', async () => {
  const { overviewRolesOf, renderOverviewRoles } = await load();
  await onCriteriaPage('shaperSmallRuns', (doc) => {
    const roles = overviewRolesOf(fixture(), { asking: null, criteria: true });
    assert.deepEqual(roles.map((r) => r.name), CRITERIA_NAMES);
    const host = renderOverviewRoles(doc, roles);
    const counts = [...host.querySelectorAll('.ov-role-count')];
    assert.deepEqual(counts.map((c) => c.title), ['1 of 2 criteria built', '1 of 1 criterion built', '1 of 3 criteria built', '0 of 1 criterion built']);
    assert.deepEqual(counts.map((c) => c.textContent), ['1 of 2', '1 of 1', '1 of 3', '0 of 1'], 'the visible count keeps its numbers');
    assert.doesNotMatch(saidUnder(host), /requirement|criterions/i);
    const qa = overviewRolesOf(fixture(), { asking: 'qa', criteria: true }).find((r) => r.key === 'qa');
    assert.equal(qa.name, 'QA, asks, 0 of 0 criteria built');
  });
  assert.deepEqual((await onCriteriaPage('', () => overviewRolesOf(fixture(), { asking: null }))).map((r) => r.name), NAMES, 'flag off: today');
});

test('H9: flag on, plain wording counts a narrowed run\'s criteria: "2 criteria", "1 criterion"', async () => {
  const { narrowedRunsOf } = await load();
  const leads = await onCriteriaPage('shaperSmallRuns', () => leadsOf(narrowedRunsOf(fixture(), 'design', { plain: true, criteria: true })));
  assert.deepEqual(leads, [[2, '2 criteria'], [4, '1 criterion']]);
  const off = await onCriteriaPage('', () => leadsOf(narrowedRunsOf(fixture(), 'design', { plain: true })));
  assert.deepEqual(off, [[2, '2 requirements'], [4, '1 requirement']], 'flag off: today\'s noun');
});

test('H9 page: flag on, a marked feature\'s painted role button says criteria in its name and its count tooltip', async () => {
  await onCriteriaPage('shaperSmallRuns', (doc) => {
    const root = buildGroupPage(doc);
    doc.body.append(root);
    paintGroupPage(root, { row: { ...rowOf(RUNS), groupId: 'feat_1' }, project: 'acme', tab: 'runs', overview: true, logs: true, requirements: true,
      feature: fixture() }, NOOP);
    const design = root.querySelector('.gpage-card > .gpage-labels button.ov-role[data-role="design"]');
    assert.ok(design, 'the Design button');
    assert.equal(design.getAttribute('aria-label'), 'Design, building, 1 of 3 criteria built');
    assert.equal(design.querySelector('.ov-role-count').title, '1 of 3 criteria built');
  });
});

test('noCriteriaOf reads the raw owned and confirmed lists, so a feature with no criteria lists no role, even with a lead asking', async () => {
  const { noCriteriaOf, overviewRolesOf } = await import('../ui/public/shape/overview-roles.mjs');
  const feature = (smallRuns) => ({ ship: { smallRuns }, slices: [] });
  assert.equal(noCriteriaOf(feature({ owned: [], confirmed: [] })), true);
  assert.equal(noCriteriaOf(feature({ owned: [{ id: 'R-po-1' }], confirmed: [] })), false);
  assert.equal(noCriteriaOf(feature({ owned: [], confirmed: [{ id: 'R-qa-1' }] })), false, 'a person-confirmed one is a criterion');
  assert.equal(noCriteriaOf({ ship: {} }), false);
  assert.deepEqual(overviewRolesOf(feature({ owned: [], confirmed: [] }), { asking: 'product' }), []);
});
