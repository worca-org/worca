import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import {
  parseMcpParam, mcpRoute, createMcpView,
} from '../ui/public/mcp-view.mjs';
import { fieldInputs, collectFieldInputs } from '../ui/public/mcp-servers/member-fields.mjs';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { held } from './helpers/fake-host.mjs';
import { checkRows } from './helpers/rows.mjs';
import { openTypedForm } from './helpers/popups.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';
import { UNREACHABLE_DETAIL } from '../ui/public/action-errors.mjs';

const trackDom = useDomRelease(afterEach);

const doc = new JSDOM('<!doctype html><body></body>').window.document;
const tick = () => new Promise((r) => setTimeout(r, 0));
const NOW = Date.parse('2026-09-29T12:00:00Z');
const ago = (d) => new Date(NOW - d * 86400000).toISOString();

const SETS = [
  { id: 'general', name: 'General', group: 'general', greyed: false, home: null, serverCount: 2, problem: false,
    usedBy: [{ key: 'shop-2b3c4d5e', name: 'shop' }], members: [{ serverId: 'plugin:acme-tools/jira', copy: 'jira', problem: null, test: 'ok' }] },
  { id: 'billing', name: 'Billing', group: 'set', greyed: false, home: null, serverCount: 2, problem: true,
    usedBy: [{ key: 'billing-1a2b3c4d', name: 'billing' }, { key: 'mobile-3c4d5e6f', name: 'mobile' }], members: [] },
  { id: 'shop', name: 'Shop', group: 'set', greyed: false, home: null, serverCount: 0, problem: false, usedBy: [], members: [] },
  { id: 'team-acme-platform-9333', name: 'Team · acme/platform', group: 'team', greyed: false, home: 'acme/platform', serverCount: 2,
    problem: false, usedBy: [{ key: 'billing-1a2b3c4d', name: 'billing' }], members: [] },
  { id: 'team-old-home-1234', name: 'Team · old/home', group: 'team', greyed: true, home: 'old/home', serverCount: 0, problem: false, usedBy: [], members: [] },
];
const field = (key, label, extra = {}) => ({ key, label, secret: false, oauth: false, required: true, ...extra });
const member = (over) => ({ serverId: 'plugin:acme-tools/sentry', base: 'sentry', copy: 'sentry_billing', provisional: false, source: 'plugin',
  sourceLabel: 'acme-tools', type: 'http', description: 'Sentry issues', enabled: true, fields: [], reason: null, problem: null,
  test: null, tooLong: null, ...over });
const SET_VIEWS = {
  general: { set: { id: 'general', name: 'General', group: 'general', greyed: false, home: null, usedBy: SETS[0].usedBy }, members: [] },
  billing: { set: { id: 'billing', name: 'Billing', group: 'set', greyed: false, home: null, usedBy: SETS[1].usedBy }, members: [
    member({ fields: [field('org', 'Organization', { value: 'acme-billing' }),
      field('token', 'Sentry token', { secret: true, oauth: true, state: { set: true, updatedAt: ago(31), old: true } })],
    test: { at: ago(3), ok: true, tools: 18, error: null, stale: false } }),
    member({ serverId: 'plugin:acme-tools/jira', base: 'jira', copy: 'jira_billing', type: 'stdio',
      fields: [field('token', 'API token', { secret: true, state: { set: false } })], reason: 'missing:token', problem: 'API token not set' }),
  ] },
  'team-acme-platform-9333': { set: { id: 'team-acme-platform-9333', name: 'Team · acme/platform', group: 'team', greyed: false, home: 'acme/platform',
    usedBy: SETS[3].usedBy }, members: [
    member({ serverId: 'policy:acme/platform/github', base: 'github', copy: 'github_team-platfor', sourceLabel: 'Team · acme/platform', type: 'stdio',
      fields: [field('host', 'Host', { required: false, value: 'mine.acme.io' }),
        field('token', 'token', { secret: true, state: { set: true, updatedAt: ago(1), env: 'MCP_GH', old: false } })],
      team: { consented: true, suggests: [{ key: 'host', value: 'github.acme.io' }] } }),
    member({ copy: 'sentry_team-platfor', enabled: false, reason: 'needs-consent', team: { consented: false, suggests: [] } }),
  ] },
  'team-old-home-1234': { set: { id: 'team-old-home-1234', name: 'Team · old/home', group: 'team', greyed: true, home: 'old/home', usedBy: [] }, members: [] },
};
const SERVERS = [
  { id: 'manual:postgres-ro', base: 'postgres-ro', provisional: false, source: 'manual', sourceLabel: 'Manual', type: 'stdio', description: 'Replica',
    fields: [field('database', 'Database URL'), field('password', 'Password', { secret: true })], inSets: [{ id: 'billing', name: 'Billing' }], tools: 4,
    pluginDisabled: false, inClaudeConfig: true, retired: null, def: { type: 'stdio', command: 'npx', args: [], env: {}, fields: [], description: 'Replica' } },
  { id: 'plugin:acme-tools/sentry', base: 'sentry', provisional: true, source: 'plugin', sourceLabel: 'acme-tools', type: 'http', description: 'Sentry',
    fields: [field('org', 'Organization', { default: 'acme' }), field('token', 'Sentry token', { secret: true, oauth: true })],
    inSets: [{ id: 'billing', name: 'Billing' }, { id: 'team-acme-platform-9333', name: 'Team · acme/platform' }], tools: null,
    pluginDisabled: true, inClaudeConfig: false, retired: null },
  { id: 'policy:acme/platform/datadog', base: 'datadog', provisional: false, source: 'policy', sourceLabel: 'Team · acme/platform', type: 'http',
    description: 'Datadog', fields: [], inSets: [], tools: null, pluginDisabled: false, inClaudeConfig: false, retired: 'acme/platform' },
];

function mount({ assignments = {}, over = {}, answer = async () => true, notify = null, howto = null } = {}) {
  const calls = [];
  const nav = [];
  const confirms = [];
  const modal = { opened: null, open(title, body, actions) { this.opened = { title, body, actions }; }, close() { this.opened = null; } };
  const api = async (method, path, body) => {
    calls.push([method, path, body]);
    const key = `${method} ${path}`;
    if (Object.hasOwn(over, key)) return typeof over[key] === 'function' ? over[key](body) : over[key];
    if (key === 'GET /api/mcp/sets') return { ok: true, status: 200, data: { newer: false, sets: SETS } };
    if (method === 'GET' && path.startsWith('/api/mcp/sets/')) {
      const v = SET_VIEWS[decodeURIComponent(path.slice(14))];
      return v ? { ok: true, status: 200, data: v } : { ok: false, status: 404, data: { error: 'set not found' } };
    }
    if (key === 'GET /api/mcp/servers') return { ok: true, status: 200, data: { servers: SERVERS } };
    if (method === 'GET' && path.startsWith('/api/mcp/projects/')) return { ok: true, status: 200, data: assignments[decodeURIComponent(path.slice(18))] };
    if (key === 'GET /api/projects') return { ok: true, status: 200, data: { projects: [{ key: 'billing-1a2b3c4d', name: 'billing' }, { key: 'mobile-3c4d5e6f', name: 'mobile' }] } };
    return { ok: true, status: 200, data: { ok: true, id: 'new-set' } };
  };
  const host = doc.createElement('section');
  doc.body.replaceChildren(host);
  const ctl = createMcpView({ host, api, navigate: (h) => nav.push(h), confirm: async (o) => { confirms.push(o); return answer(o); }, modal, doc, now: () => NOW, notify, howto });
  return { host, ctl, calls, nav, confirms, modal, writes: () => calls.filter(([m]) => m !== 'GET') };
}
const click = (el) => el.dispatchEvent(new doc.defaultView.Event('click', { bubbles: true }));
const change = (el) => el.dispatchEvent(new doc.defaultView.Event('change', { bubbles: true }));
const settle = async () => { for (let i = 0; i < 6; i++) await tick(); };
const pickMore = (scope, label) => {
  click(scope.querySelector('.cx-more'));
  const item = [...doc.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.trim() === label);
  assert.ok(item, `the ⋯ menu offers ${label}`);
  click(item);
};

test('the page\'s How it works button ends the head on every tab, the same element through every repaint', async () => {
  const howto = doc.createElement('button');
  const { host, ctl } = mount({ howto });
  for (const param of ['', 'servers', 'skills', 'sets/billing']) {
    await ctl.show(param);
    const head = host.querySelector('.mk-head');
    assert.deepEqual([...head.children].map((n) => n.className), ['tabs mk-tabs', 'mk-head-actions', 'howto-slot'], param);
    assert.equal(head.lastElementChild.firstElementChild, howto, `${param}: the one button, moved into the new head`);
  }
  howto.focus();
  assert.equal(doc.activeElement, howto);
  await ctl.show('servers');
  assert.equal(doc.activeElement, howto, 'a repaint moves the button to the new head and keeps the focus on it');
  const bare = mount();
  await bare.ctl.show('');
  assert.equal(bare.host.querySelector('.mk-head').children.length, 2, 'none given: the head is as before');
});

test('set list: General first, user sets, Team sets; the warning dot; Used by lines; a greyed Team set', async () => {
  const { host, ctl } = mount();
  await ctl.show('');
  const rows = [...host.querySelectorAll('.cx-rail .mk-facet[data-set]')];
  assert.deepEqual(rows.map((r) => r.dataset.set), SETS.map((s) => s.id));
  assert.deepEqual(rows.map((r) => !!r.querySelector('.mk-facet-dot')), [false, true, false, false, false]);
  assert.match(rows[0].textContent, /Built-in.*2 servers · Chat · 1 project/);
  assert.match(rows[1].textContent, /2 servers · billing/);
  assert.match(rows[4].textContent, /no project here follows old\/home/);
  assert.ok(rows[4].classList.contains('cx-greyed'));
  assert.deepEqual(rows.map((r) => r.getAttribute('aria-pressed')), ['true', 'false', 'false', 'false', 'false']);
  assert.match(host.querySelector('.cx-rail .mk-rail-sep + .mk-rail-label').textContent, /Team sets/);
  assert.equal(host.querySelector('.cx-rail .mk-rail-sep').nextElementSibling.nextElementSibling, rows[3], 'Team sets follow the separator');
});

test('a user set: fields, secrets as set-ness with OAuth age, the problem line; edits PUT the membership', async () => {
  const { host, ctl, writes } = mount();
  await ctl.show('sets/billing');
  const [sentry, jira] = host.querySelectorAll('.cx-row[data-server]');
  assert.match(sentry.textContent, /^sentry.*acme-tools.*http.*Name in runssentry_billing/, 'the plain name heads the row; the name in runs is in the fold');
  assert.equal(sentry.querySelector('.mk-chip-warn:not(:first-child)').textContent, 'set · updated 2026-08-29', 'an OAuth token ≥30 days old is amber');
  assert.equal(sentry.querySelector('.mdl-st').textContent, '18 tools · tested 3d ago');
  assert.deepEqual([jira.querySelector('.mdl-st').textContent, jira.querySelector('.mdl-st').title], ['Needs token', 'API token not set · skipped until set'], 'one short word, the sentence in its tooltip');
  assert.ok(jira.querySelector('.mdl-st').classList.contains('fail'));
  const inp = sentry.querySelector('[data-field="org"]');
  inp.value = 'acme-eu';
  change(inp);
  const sw = sentry.querySelector('[data-toggle]');
  sw.checked = false;
  change(sw);
  await settle();
  assert.deepEqual(writes(), [
    ['PUT', '/api/mcp/sets/billing/members/plugin%3Aacme-tools%2Fsentry', { values: { org: 'acme-eu' } }],
    ['PUT', '/api/mcp/sets/billing/members/plugin%3Aacme-tools%2Fsentry', { enabled: false }],
  ]);
  assert.ok(host.querySelector('[data-act="rename"]') && host.querySelector('.cx-set-head .cx-more') && host.querySelector('.cx-row[data-server] .cx-more'), 'Delete set and Remove live in ⋯');
});

test('Used by ×: on a user set it removes the set from that project; on General it turns Include General off', async () => {
  const assignments = { 'billing-1a2b3c4d': { sets: [{ id: 'billing', name: 'Billing' }, { id: 'shop', name: 'Shop' }], includeGeneral: true, team: null },
    'shop-2b3c4d5e': { sets: [{ id: 'shop', name: 'Shop' }], includeGeneral: true, team: null } };
  let m = mount({ assignments });
  await m.ctl.show('sets/billing');
  click(m.host.querySelector('[data-unassign="billing-1a2b3c4d"]'));
  await settle();
  assert.deepEqual(m.writes(), [['PUT', '/api/mcp/projects/billing-1a2b3c4d', { sets: ['shop'], includeGeneral: true }]]);
  m = mount({ assignments });
  await m.ctl.show('');
  assert.equal(m.host.querySelector('[data-unassign="shop-2b3c4d5e"]').title, 'Turn Include General off for shop');
  click(m.host.querySelector('[data-unassign="shop-2b3c4d5e"]'));
  await settle();
  assert.deepEqual(m.writes(), [['PUT', '/api/mcp/projects/shop-2b3c4d5e', { sets: ['shop'], includeGeneral: false }]]);
});

test('Team sets are read-only (no rename/delete/add/remove, disabled never-consented switch, Use team value); a greyed Team set offers only Forget via the team route', async () => {
  await checkRows([
    { name: 'a Team set: read-only Used by, no rename/delete/add/remove; never-consented switch disabled; "Use team value"', run: async () => {
      const { host, ctl, writes, modal, nav } = mount();
      await ctl.show('sets/team-acme-platform-9333');
      assert.equal(host.querySelector('[data-unassign]'), null, 'Team chips are read-only');
      for (const sel of ['[data-act="rename"]', '[data-act="delete"]', '[data-act="add-project"]', '[data-act="add-member"]', '[data-remove]']) {
        assert.equal(host.querySelector(sel), null, sel);
      }
      assert.equal(host.querySelector('.cx-more'), null, 'no ⋯: nothing to delete or remove');
      assert.ok(host.querySelector('[data-act="duplicate"]'), 'a Team set can be duplicated into a user set');
      const [gh, sentry] = host.querySelectorAll('.cx-row[data-server]');
      assert.equal(sentry.querySelector('[data-toggle]').disabled, true);
      assert.equal(sentry.querySelector('[data-test]').disabled, true, 'nothing runs before consent, not even Test');
      assert.match(sentry.textContent, /Turn on in the team checklist/);
      assert.equal(gh.querySelector('[data-toggle]').disabled, false);
      assert.match(gh.querySelector('.mcp-secret').textContent, /^\$MCP_GH/, 'an $env secret shows its variable');
      assert.equal(gh.querySelector('.mcp-secret .mk-chip-warn'), null, 'a secret updated a day ago is not amber');
      assert.match(gh.querySelector('.mcp-suggest').textContent, /Team suggests github\.acme\.io · Use team value/);
      click(gh.querySelector('[data-use-team="host"]'));
      await settle();
      assert.deepEqual(writes(), [['PUT', '/api/mcp/sets/team-acme-platform-9333/members/policy%3Aacme%2Fplatform%2Fgithub', { values: { host: 'github.acme.io' } }]]);
      click(host.querySelector('[data-act="duplicate"]'));
      await settle();
      assert.equal(modal.opened.body.querySelector('input').value, 'acme/platform copy', 'P1 reserves "Team · " names: the copy is named after the home');
      modal.opened.actions.find(([label]) => label === 'Save')[2]();
      await settle();
      assert.deepEqual(writes().at(-1), ['POST', '/api/mcp/sets/team-acme-platform-9333/duplicate', { name: 'acme/platform copy' }]);
      assert.equal(nav.at(-1), 'connectors/sets/new-set');
    } },
    { name: 'a greyed Team set offers only Forget, which calls the team forget route', run: async () => {
      const { host, ctl, writes, nav } = mount();
      await ctl.show('sets/team-old-home-1234');
      assert.deepEqual([...host.querySelectorAll('.cx-set-head [data-act]')].map((b) => b.dataset.act), ['forget']);
      click(host.querySelector('[data-act="forget"]'));
      await settle();
      assert.deepEqual(writes(), [['POST', '/api/mcp/teams/old%2Fhome/forget', {}]]);
      assert.deepEqual(nav, ['connectors']);
    } },
  ]);
});

test('New set: dismissing the shell itself (header Close, Escape) settles the name prompt — nothing is created, nothing waits forever', async () => {
  const { host, ctl, modal, writes } = mount();
  let dismiss = null;
  modal.onClose = (fn) => { dismiss = fn; return () => { dismiss = null; }; };
  await ctl.show('');
  click(host.querySelector('[data-act="new-set"]'));
  await settle();
  assert.equal(modal.opened.title, 'New set');
  assert.equal(typeof dismiss, 'function', 'the prompt registered a dismiss hook');
  dismiss();
  await settle();
  assert.equal(modal.opened, null, 'closed');
  assert.equal(dismiss, null, 'the hook is released');
  assert.deepEqual(writes(), [], 'nothing created');
});

test('Delete: the confirm lists the projects using the set and flags those left with no sets (a Team set counts)', async () => {
  const assignments = { 'billing-1a2b3c4d': { sets: [{ id: 'billing', name: 'Billing' }], includeGeneral: false, team: null },
    'mobile-3c4d5e6f': { sets: [{ id: 'billing', name: 'Billing' }], includeGeneral: false, team: { home: 'acme/platform' } } };
  const { host, ctl, confirms, writes } = mount({ assignments });
  await ctl.show('sets/billing');
  pickMore(host.querySelector('.cx-set-head'), 'Delete set');
  await settle();
  assert.match(confirms[0].message, /Used by billing, mobile\./);
  assert.match(confirms[0].message, /billing will have no MCP servers in runs\./);
  assert.deepEqual(writes(), [['DELETE', '/api/mcp/sets/billing', undefined]]);
});

test('Test runs the membership and repaints; Add server disables members already in the set, then Save and test', async () => {
  const { host, ctl, calls, modal } = mount({ over: {
    'POST /api/mcp/sets/billing/members/plugin%3Aacme-tools%2Fjira/test': { ok: false, status: 409, data: { error: 'plugin disabled' } } } });
  await ctl.show('sets/billing');
  click(host.querySelector('[data-test="plugin:acme-tools/jira"]'));
  assert.equal(host.querySelector('[data-server="plugin:acme-tools/jira"] .mdl-st').textContent, 'Testing…');
  const at = calls.length;
  await settle();
  assert.ok(calls.some(([m, p]) => m === 'POST' && p === '/api/mcp/sets/billing/members/plugin%3Aacme-tools%2Fjira/test'));
  assert.ok(calls.slice(at).some(([m, p]) => m === 'GET' && p === '/api/mcp/sets/billing'), 'repaints from the server after the Test');
  assert.equal(host.querySelector('.form-msg.err').textContent, 'plugin disabled', 'a refused Test says why');
  click(host.querySelector('[data-act="add-member"]'));
  await settle();
  const sel = modal.opened.body.querySelector('select');
  assert.deepEqual([...sel.options].map((o) => [o.value, o.disabled]),
    [['manual:postgres-ro', false], ['plugin:acme-tools/sentry', true], ['policy:acme/platform/datadog', false]]);
  modal.opened.body.querySelector('[data-input="database"]').value = 'postgresql://ro@db/b';
  modal.opened.body.querySelector('[data-input="password"]').value = 'pw-12345678';
  modal.opened.actions.find(([label]) => label === 'Save and test')[2]();
  await settle();
  const w = calls.filter(([m]) => m !== 'GET').slice(-2);
  assert.deepEqual(w, [
    ['PUT', '/api/mcp/sets/billing/members/manual%3Apostgres-ro', { enabled: true, values: { database: 'postgresql://ro@db/b' }, secrets: { password: 'pw-12345678' } }],
    ['POST', '/api/mcp/sets/billing/members/manual%3Apostgres-ro/test', undefined],
  ]);
});

test('a server that vanished meanwhile: the members PUT 404 "server not found" shows — on the page for a card, inside the modal for Add server', async () => {
  const gone = { ok: false, status: 404, data: { error: 'server not found' } };
  const { host, ctl, modal } = mount({ over: {
    'PUT /api/mcp/sets/billing/members/plugin%3Aacme-tools%2Fsentry': gone,
    'PUT /api/mcp/sets/billing/members/manual%3Apostgres-ro': gone } });
  await ctl.show('sets/billing');
  const sw = host.querySelector('[data-toggle="plugin:acme-tools/sentry"]');
  sw.checked = false;
  change(sw);
  await settle();
  assert.equal(host.querySelector('.form-msg').textContent, 'server not found');
  assert.ok(host.querySelector('.form-msg').classList.contains('err'));
  assert.equal(sw.checked, true, 'the switch goes back');
  click(host.querySelector('[data-act="add-member"]'));
  await settle();
  await modal.opened.actions.find(([label]) => label === 'Save and test')[2]();
  await settle();
  assert.ok(modal.opened, 'the modal stays open');
  assert.equal(modal.opened.body.querySelector('.form-msg.err').textContent, 'server not found');
});

test('switching sets: the cards on screen write to their own set until the next set paints; a slower earlier load never paints', async () => {
  let release;
  const shop = { ok: true, status: 200, data: { set: { id: 'shop', name: 'Shop', group: 'set', greyed: false, home: null, usedBy: [] }, members: [] } };
  const m = mount({ over: { 'GET /api/mcp/sets/shop': new Promise((r) => { release = r; }) } });
  await m.ctl.show('sets/billing');
  const next = m.ctl.show('sets/shop');
  await settle();
  const sw = m.host.querySelector('[data-toggle="plugin:acme-tools/sentry"]');
  sw.checked = false;
  change(sw);
  await settle();
  assert.deepEqual(m.writes(), [['PUT', '/api/mcp/sets/billing/members/plugin%3Aacme-tools%2Fsentry', { enabled: false }]]);
  release(shop);
  await next;
  await settle();
  assert.equal(m.host.querySelector('.cx-set-head h2').textContent, 'Shop');
  let late;
  const n = mount({ over: { 'GET /api/mcp/sets/billing': new Promise((r) => { late = r; }),
    'GET /api/mcp/sets/general': { ok: true, status: 200, data: { ...SET_VIEWS.general, members: [member({})] } } } });
  const first = n.ctl.show('sets/billing');
  await n.ctl.show('');
  late({ ok: true, status: 200, data: SET_VIEWS.billing });
  await first;
  assert.equal(n.host.querySelector('.cx-set-head h2').textContent, 'General');
  change(n.host.querySelector('[data-toggle="plugin:acme-tools/sentry"]'));
  await settle();
  assert.deepEqual(n.writes().map(([, path]) => path), ['/api/mcp/sets/general/members/plugin%3Aacme-tools%2Fsentry'], 'the late answer changes no card on screen');
});

test('a prompt or confirm answered after Back/Forward moved the page to another set still acts on the set it was opened on', async () => {
  let answer;
  let assignment;
  const m = mount({ answer: () => new Promise((r) => { answer = r; }),
    over: { 'GET /api/mcp/projects/billing-1a2b3c4d': new Promise((r) => { assignment = r; }) } });
  await m.ctl.show('sets/billing');
  pickMore(m.host.querySelector('.cx-row[data-server="plugin:acme-tools/sentry"]'), 'Remove from set');
  await settle();
  await m.ctl.show('');
  answer(true);
  await settle();
  await m.ctl.show('sets/billing');
  click(m.host.querySelector('[data-act="rename"]'));
  await settle();
  await m.ctl.show('');
  m.modal.opened.body.querySelector('input').value = 'Invoices';
  m.modal.opened.actions.find(([label]) => label === 'Save')[2]();
  await settle();
  await m.ctl.show('sets/billing');
  click(m.host.querySelector('[data-unassign="billing-1a2b3c4d"]'));
  await settle();
  await m.ctl.show('');
  assignment({ ok: true, status: 200, data: { sets: [{ id: 'billing', name: 'Billing' }, { id: 'shop', name: 'Shop' }], includeGeneral: true, team: null } });
  await settle();
  assert.deepEqual(m.writes(), [
    ['DELETE', '/api/mcp/sets/billing/members/plugin%3Aacme-tools%2Fsentry', undefined],
    ['PUT', '/api/mcp/sets/billing', { name: 'Invoices' }],
    ['PUT', '/api/mcp/projects/billing-1a2b3c4d', { sets: ['shop'], includeGeneral: true }],
  ]);
});

test('a skill removed, a set copied or forgotten, a project added: each acts on the set it was asked for, also when the page shows another one by then', async () => {
  const notes = { skillId: 'skill:library:notes', name: 'notes', qualifiedName: 'billing:notes', source: 'library', sourceLabel: 'Imported', enabled: true, valid: true };
  const save = (m, label) => m.modal.opened.actions.find(([l]) => l === label)[2]();
  await checkRows([
    { name: 'Remove a skill', from: 'sets/billing', press: (m) => pickMore(m.host.querySelector('.cx-row[data-skill]'), 'Remove from set'),
      write: ['DELETE', '/api/sets/billing/skills/skill%3Alibrary%3Anotes', undefined] },
    { name: 'Duplicate', from: 'sets/billing', press: (m) => click(m.host.querySelector('[data-act="duplicate"]')),
      then: (m) => { m.modal.opened.body.querySelector('input').value = 'Copy'; save(m, 'Save'); }, write: ['POST', '/api/mcp/sets/billing/duplicate', { name: 'Copy' }] },
    { name: 'Forget', from: 'sets/team-old-home-1234', press: (m) => click(m.host.querySelector('[data-act="forget"]')), write: ['POST', '/api/mcp/teams/old%2Fhome/forget', {}] },
    { name: 'Use in a project', from: 'sets/billing', press: (m) => click(m.host.querySelector('[data-act="add-project"]')),
      then: (m) => { assert.equal(m.modal.opened.title, 'Use Billing in a project'); save(m, 'Add'); }, write: ['PUT', '/api/mcp/projects/shop-2b3c4d5e', { sets: ['shop', 'billing'], includeGeneral: false }] },
  ].map(({ name, from, press, then = () => {}, write }) => ({ name, run: async () => {
    const [yes, answer] = held(true);
    const [projects, listed] = held({ ok: true, status: 200, data: { projects: [{ key: 'shop-2b3c4d5e', name: 'shop' }] } });
    const m = mount({ answer: yes, assignments: { 'shop-2b3c4d5e': { sets: [{ id: 'shop', name: 'Shop' }], includeGeneral: false, team: null } },
      over: { 'GET /api/projects': projects, 'GET /api/mcp/sets/billing': { ok: true, status: 200, data: { ...SET_VIEWS.billing, skills: [notes] } } } });
    await m.ctl.show(from);
    press(m);
    await settle();
    await m.ctl.show('');
    answer();
    listed();
    await settle();
    then(m);
    await settle();
    assert.deepEqual(m.writes(), [write]);
  } })));
});

test('a save repaints under the user: the input being typed in keeps its text, caret and focus', async () => {
  const { host, ctl } = mount();
  await ctl.show('sets/billing');
  click(host.querySelector('[data-fold="billing|plugin:acme-tools/sentry"]'));
  const org = host.querySelector('[data-field="org"]');
  org.focus();
  org.value = 'acme-eu';
  change(org);
  org.value = 'acme-eu-2';
  await settle();
  const now = host.querySelector('[data-field="org"]');
  assert.notEqual(now, org, 'the pane was repainted');
  assert.equal(doc.activeElement, now);
  assert.equal(now.value, 'acme-eu-2');
});

test('fold: a server row\'s values fold inside the row; a missing required value opens it; the fold survives a save repaint', async () => {
  const { host, ctl } = mount();
  await ctl.show('sets/billing');
  const [sentry, jira] = host.querySelectorAll('.cx-row[data-server]');
  const toggle = (row) => row.querySelector('[data-fold]');
  assert.equal(toggle(sentry).getAttribute('aria-expanded'), 'false');
  assert.equal(sentry.querySelector('.cx-fold').hidden, true);
  assert.equal(toggle(jira).getAttribute('aria-expanded'), 'true', 'a missing required value opens its fold');
  assert.equal(jira.querySelector('.cx-fold').hidden, false);
  assert.equal(toggle(sentry).getAttribute('aria-controls'), sentry.querySelector('.cx-fold').id);
  assert.match(sentry.querySelector('.cx-fold dt').textContent, /Name in runs/);
  assert.equal(sentry.querySelector('.cx-fold code').textContent, 'sentry_billing');
  toggle(sentry).focus();
  click(toggle(sentry));
  const again = host.querySelector('.cx-row[data-server="plugin:acme-tools/sentry"]');
  assert.equal(again.querySelector('[data-fold]').getAttribute('aria-expanded'), 'true');
  assert.equal(again.querySelector('.cx-fold').hidden, false);
  assert.equal(doc.activeElement, again.querySelector('[data-fold]'), 'the fold toggle keeps focus through the repaint');
  const sw = again.querySelector('[data-toggle]');
  sw.checked = false;
  change(sw);
  await settle();
  assert.equal(host.querySelector('.cx-row[data-server="plugin:acme-tools/sentry"] .cx-fold').hidden, false, 'a save repaint keeps the fold open');
});

test('focus survives a repaint on a rail facet, a filter chip and a row button', async () => {
  const m = mount();
  await m.ctl.show('sets/billing');
  const facet = m.host.querySelector('.mk-facet[data-set="shop"]');
  facet.focus();
  await m.ctl.show('sets/billing');
  assert.equal(doc.activeElement, m.host.querySelector('.mk-facet[data-set="shop"]'));
  const test = m.host.querySelector('[data-test="plugin:acme-tools/jira"]');
  test.focus();
  await m.ctl.show('sets/billing');
  assert.equal(doc.activeElement, m.host.querySelector('[data-test="plugin:acme-tools/jira"]'));
  const more = () => m.host.querySelector('.cx-row[data-server="plugin:acme-tools/jira"] .cx-more');
  more().focus();
  await m.ctl.show('sets/billing');
  assert.equal(doc.activeElement, more());
  await m.ctl.show('servers');
  const chipBtn = m.host.querySelector('[data-cx-chip="no-set"]');
  chipBtn.focus();
  click(chipBtn);
  assert.equal(doc.activeElement, m.host.querySelector('[data-cx-chip="no-set"]'));
  assert.equal(m.host.querySelector('[data-cx-chip="no-set"]').getAttribute('aria-pressed'), 'true');
});

test('secret inputs: an empty value keeps the stored secret; an MCP_ variable wins over a typed value', () => {
  const root = doc.createElement('div');
  root.innerHTML = '<input data-input="a" data-secret="1" value=""><input data-env="a" value="">'
    + '<input data-input="b" data-secret="1" value="typed"><input data-env="b" value="MCP_B">'
    + '<input data-input="c" data-secret="" value=" v ">';
  assert.deepEqual(collectFieldInputs(root), { values: { c: 'v' }, secrets: { b: { $env: 'MCP_B' } } });
});

test('the default of a field is only its placeholder: a set that leaves it empty saves no value, so a later default counts', () => {
  const root = fieldInputs(doc, [field('org', 'Organization', { required: false, default: 'acme' })]);
  const input = root.querySelector('[data-input="org"]');
  assert.deepEqual([input.value, input.placeholder, collectFieldInputs(root).values], ['', 'acme', { org: '' }]);
});

test('Servers view is read-only with badges/In sets/Add to set; Remove on a manual server names the sets it leaves', async () => {
  await checkRows([
    { name: 'the Servers view is read-only: badges, In sets links, Add to set everywhere, Edit/Remove on manual rows, Remove on retired ones', run: async () => {
      const { host, ctl } = mount();
      await ctl.show('servers');
      assert.equal(host.querySelector('.cx-servers input:not([type=search]), .cx-servers [data-test]'), null, 'no switches, values or Test');
      const rows = [...host.querySelectorAll('.cx-servers .cx-row')];
      const acts = rows.map((r) => [...r.querySelectorAll('.cx-acts button')].map((b) => (b.classList.contains('cx-more') ? '⋯' : b.textContent)));
      assert.deepEqual(acts, [['Add to set', 'Edit', '⋯'], ['Add to set'], ['Add to set', '⋯']]);
      assert.match(rows[0].textContent, /Also in your Claude Code config/);
      assert.match(rows[1].textContent, /name provisional.*plugin disabled/);
      assert.match(rows[2].textContent, /No longer required by acme\/platform/);
      assert.deepEqual([...rows[1].querySelectorAll('.cx-sets a.badge')].map((a) => a.getAttribute('href')),
        ['#connectors/sets/billing', '#connectors/sets/team-acme-platform-9333']);
      assert.equal(host.querySelector('[data-act="add-server"]').textContent, 'Add MCP server');
    } },
    { name: 'Remove on a manual server names the sets it leaves', run: async () => {
      const { host, ctl, confirms, writes } = mount();
      await ctl.show('servers');
      pickMore(host.querySelector('.cx-row[data-server="manual:postgres-ro"]'), 'Remove server');
      await settle();
      assert.match(confirms[0].message, /It leaves Billing\./);
      assert.deepEqual(writes(), [['DELETE', '/api/mcp/servers/manual%3Apostgres-ro', undefined]]);
    } },
  ]);
});

test('Add MCP server posts the name with the definition, then offers Add to set; Edit definition PUTs it; a refusal shows in the modal', async () => {
  const m = mount({ over: { 'PUT /api/mcp/servers/manual%3Apostgres-ro': { ok: false, status: 400, data: { error: 'command is required' } } } });
  const sent = () => m.calls.filter(([method, p]) => method !== 'GET' && !p.startsWith('/api/mcp/servers/validate'));
  await m.ctl.show('servers');
  click(m.host.querySelector('[data-act="add-server"]'));
  const type = (sel, v) => { const i = m.modal.opened.body.querySelector(sel); i.value = v; i.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true })); };
  type('[data-def="name"]', 'pg');
  type('[data-def="command"]', 'npx');
  await m.modal.opened.actions.find(([label]) => label === 'Save to set')[2]();
  await settle();
  assert.deepEqual(sent(), [['POST', '/api/mcp/servers', { name: 'pg', type: 'stdio', fields: [], description: '', command: 'npx', args: [], env: {} }]]);
  assert.equal(m.modal.opened.title, 'Add server to a set', 'Save to set opens the set picker');
  click(m.host.querySelector('[data-edit="manual:postgres-ro"]'));
  await m.modal.opened.actions.find(([label]) => label === 'Save')[2]();
  await settle();
  assert.deepEqual(sent().at(-1), ['PUT', '/api/mcp/servers/manual%3Apostgres-ro', SERVERS[0].def]);
  assert.equal(m.modal.opened.body.querySelector('.form-msg.err').textContent, 'command is required', 'the refusal shows inside the modal');
  click(m.host.querySelector('[data-add-to="plugin:acme-tools/sentry"]'));
  await settle();
  assert.deepEqual([...m.modal.opened.body.querySelectorAll('option')].map((o) => [o.value, o.disabled]),
    [['general', false], ['billing', true], ['shop', false]], 'Add to set: General and user sets, never a Team set; a set it is in is disabled');
});

test('Replace and Add project write from their modal: a refusal shows there; Add project adds this set to the picked project', async () => {
  const refused = { ok: false, status: 400, data: { error: 'refused here' } };
  const m = mount({ assignments: { 'shop-2b3c4d5e': { sets: [{ id: 'shop', name: 'Shop' }], includeGeneral: true, team: null } }, over: {
    'PUT /api/mcp/sets/billing/members/plugin%3Aacme-tools%2Fsentry': refused, 'PUT /api/mcp/projects/shop-2b3c4d5e': refused,
    'GET /api/projects': { ok: true, status: 200, data: { projects: [{ key: 'billing-1a2b3c4d', name: 'billing' }, { key: 'shop-2b3c4d5e', name: 'shop' }] } } } });
  await m.ctl.show('sets/billing');
  click(m.host.querySelector('.cx-row [data-secret="token"][data-server="plugin:acme-tools/sentry"]'));
  m.modal.opened.body.querySelector('[data-input="token"]').value = 'tok-12345678';
  await m.modal.opened.actions.find(([label]) => label === 'Save')[2]();
  assert.equal(m.modal.opened.body.querySelector('.form-msg.err').textContent, 'refused here');
  click(m.host.querySelector('[data-act="add-project"]'));
  await settle();
  assert.deepEqual([...m.modal.opened.body.querySelectorAll('option')].map((o) => o.value), ['shop-2b3c4d5e'], 'a project already using the set is not offered');
  await m.modal.opened.actions.find(([label]) => label === 'Add')[2]();
  assert.equal(m.modal.opened.body.querySelector('.form-msg.err').textContent, 'refused here');
  assert.deepEqual(m.writes().at(-1), ['PUT', '/api/mcp/projects/shop-2b3c4d5e', { sets: ['shop', 'billing'], includeGeneral: true }]);
});

test('a dialog closed while its action is out does no more: no write after the read, no page change, no test', async () => {
  const gates = [];
  const held = (data) => () => new Promise((r) => { gates.push(() => r({ ok: true, status: 200, data })); });
  const closable = (m) => { m.modal.shows = (node) => !!m.modal.opened && m.modal.opened.body.contains(node); return m; };
  const act = (m, label) => m.modal.opened.actions.find(([l]) => l === label)[2]();
  const leave = async (m, going) => { await settle(); m.modal.close(); gates.shift()(); await going; await settle(); };

  const add = closable(mount({ over: { 'GET /api/mcp/projects/shop-2b3c4d5e': held({ sets: [], includeGeneral: false, team: null }),
    'GET /api/projects': { ok: true, status: 200, data: { projects: [{ key: 'shop-2b3c4d5e', name: 'shop' }] } } } }));
  await add.ctl.show('sets/billing');
  click(add.host.querySelector('[data-act="add-project"]'));
  await settle();
  await leave(add, act(add, 'Add'));
  assert.deepEqual(add.writes(), [], 'Add project: closed before the write, so nothing is written');

  const def = closable(mount({ over: { 'POST /api/mcp/servers/validate?edit=1': held({ ok: true, errors: [] }) } }));
  await def.ctl.show('servers');
  click(def.host.querySelector('[data-edit="manual:postgres-ro"]'));
  while (gates.length) gates.shift()();
  await leave(def, act(def, 'Save'));
  assert.deepEqual(def.writes().filter(([, p]) => !p.startsWith('/api/mcp/servers/validate')), [], 'Edit definition: closed while it is checked, so nothing is saved');

  const srv = closable(mount({ over: { 'PUT /api/mcp/sets/shop/members/plugin%3Aacme-tools%2Fsentry': held({ ok: true }) } }));
  await srv.ctl.show('servers');
  click(srv.host.querySelector('[data-add-to="plugin:acme-tools/sentry"]'));
  await settle();
  srv.modal.opened.body.querySelector('select').value = 'shop';
  const before = srv.nav.length;
  await leave(srv, act(srv, 'Save and test'));
  assert.equal(srv.nav.length, before, 'Add server: the person stays on the page they are on');
  assert.deepEqual(srv.writes().map(([method, p]) => [method, p]), [['PUT', '/api/mcp/sets/shop/members/plugin%3Aacme-tools%2Fsentry']], 'and no test starts');
});

test('a dialog closed while its write is out: the answer closes no other dialog and opens none; a refusal shows on the page', async () => {
  const entry = { id: 'skill:library:notes', name: 'notes', valid: true, source: 'library', sourceLabel: 'Imported', origin: { kind: 'git', url: 'https://x.test/r' }, inSets: [], files: 1, bytes: 10 };
  const catalog = { 'GET /api/skills': { ok: true, status: 200, data: { skills: [entry] } } };
  const billing = { assignments: { 'mobile-3c4d5e6f': { sets: [], includeGeneral: false, team: null } },
    over: { 'GET /api/projects': { ok: true, status: 200, data: { projects: [{ key: 'mobile-3c4d5e6f', name: 'mobile' }, { key: 'shop-2b3c4d5e', name: 'shop' }] } } } };
  await checkRows([
    { name: 'Replace a secret', param: 'sets/billing', write: 'PUT /api/mcp/sets/billing/members/plugin%3Aacme-tools%2Fsentry', label: 'Save', open: (m) => {
      click(m.host.querySelector('.cx-row [data-secret="token"][data-server="plugin:acme-tools/sentry"]'));
      m.modal.opened.body.querySelector('[data-input="token"]').value = 'tok-12345678';
    } },
    { name: 'Add project', param: 'sets/billing', write: 'PUT /api/mcp/projects/shop-2b3c4d5e', label: 'Add',
      ...billing, assignments: { 'shop-2b3c4d5e': { sets: [], includeGeneral: false, team: null } }, open: (m) => click(m.host.querySelector('[data-act="add-project"]')) },
    { name: 'Edit definition', param: 'servers', then: 'sets/general', write: 'PUT /api/mcp/servers/manual%3Apostgres-ro', label: 'Save', open: (m) => click(m.host.querySelector('[data-edit="manual:postgres-ro"]')) },
    { name: 'Add MCP server, Save to set', param: 'servers', then: 'sets/general', write: 'POST /api/mcp/servers', label: 'Save to set', open: (m) => {
      click(m.host.querySelector('[data-act="add-server"]'));
      for (const [k, v] of [['name', 'pg'], ['command', 'npx']]) {
        const i = m.modal.opened.body.querySelector(`[data-def="${k}"]`);
        i.value = v;
        i.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }));
      }
    } },
    { name: 'Add a skill to a set', param: 'skills', over: catalog, write: 'PUT /api/sets/general/skills/skill%3Alibrary%3Anotes', label: 'Add',
      open: (m) => click(m.host.querySelector('[data-skill-add-to]')) },
    { name: 'Add skill', param: 'sets/billing', over: { ...catalog, 'GET /api/mcp/sets/billing': { ok: true, status: 200, data: { ...SET_VIEWS.billing, skills: [] } } }, write: 'PUT /api/sets/billing/skills/skill%3Alibrary%3Anotes', label: 'Add', open: (m) => click(m.host.querySelector('[data-act="add-skill"]')) },
  ].flatMap(({ name, param, then = null, write, label, open, over = {}, assignments = {} }) => [true, false].map((ok) => ({ name: `${name}: ${ok ? 'saved' : 'refused'}`, run: async () => {
    let answer;
    const m = mount({ assignments, over: { ...over, [write]: () => new Promise((r) => { answer = () => r(ok ? { ok: true, status: 200, data: { ok: true } } : { ok: false, status: 500, data: { error: 'disk full' } }); }) } });
    m.modal.shows = (node) => !!m.modal.opened && m.modal.opened.body.contains(node);
    await m.ctl.show(param);
    open(m);
    await settle();
    const going = m.modal.opened.actions.find(([l]) => l === label)[2]();
    await settle();
    assert.equal(typeof answer, 'function', 'the write is out');
    const next = { title: 'the next dialog', body: doc.createElement('div'), actions: [] };
    m.modal.opened = next;
    if (then) await m.ctl.show(then);
    const before = m.nav.length;
    answer();
    await going;
    await settle();
    assert.equal(m.modal.opened, next);
    assert.equal(m.nav.length, before, 'the person stays on the page they are on');
    assert.equal(/disk full/.test(m.host.querySelector('.form-msg').textContent), !ok);
  } }))));
});

const slowly = (data) => held({ ok: true, status: 200, data });

test('a dialog that waits for a read stays away once the person typed in another one; with nothing typed it opens', async () => {
  const library = { id: 'skill:library:notes', name: 'notes', valid: true, source: 'library', sourceLabel: 'Imported', updateAvailable: true,
    origin: { kind: 'git', url: 'https://x.test/r' }, inSets: [], files: 1, bytes: 10 };
  const preview = { stage: 's1', changes: [], inspection: { files: [], findings: [] } };
  await checkRows([
    { name: 'Add project', param: 'sets/billing', key: 'GET /api/projects', data: { projects: [] }, press: '[data-act="add-project"]' },
    { name: 'Add server', param: 'sets/billing', key: 'GET /api/mcp/servers', data: { servers: SERVERS }, press: '[data-act="add-member"]' },
    { name: 'Add skill', param: 'sets/billing', key: 'GET /api/skills', data: { skills: [library] }, press: '[data-act="add-skill"]' },
    { name: 'Delete set', param: 'sets/billing', key: 'GET /api/mcp/projects/billing-1a2b3c4d', data: { sets: [], includeGeneral: true, team: null }, press: null, asks: true },
    { name: 'Check for updates', param: 'skills', key: 'POST /api/skills/skill%3Alibrary%3Anotes/update/preview', data: preview, press: '[data-skill-update]', drops: '/api/skills/import/s1' },
  ].flatMap((row) => [true, false].map((typing) => ({ name: `${row.name}, ${typing ? 'typing' : 'nothing typed'}`, run: async () => {
    const [late, release] = slowly(row.data);
    const over = { 'GET /api/skills': { ok: true, status: 200, data: { skills: [library] } },
      'GET /api/mcp/sets/billing': { ok: true, status: 200, data: { ...SET_VIEWS.billing, skills: [] } } };
    const m = mount({ over, answer: async () => false, assignments: { 'mobile-3c4d5e6f': { sets: [], includeGeneral: true, team: null } } });
    await m.ctl.show(row.param);
    over[row.key] = late;
    if (row.press) click(m.host.querySelector(row.press)); else pickMore(m.host.querySelector('.cx-set-head'), row.name);
    await settle();
    const form = typing ? openTypedForm(doc) : null;
    release();
    await settle();
    assert.equal(!!(row.asks ? m.confirms.length : m.modal.opened), !typing);
    if (typing && row.drops) {
      assert.ok(m.writes().some(([w, p]) => w === 'DELETE' && p === row.drops), 'the staged copy is dropped');
      assert.equal(m.calls.at(-1)[1], '/api/skills', 'and the row says what the check found');
    }
    form?.close();
  } }))));
});

test('a write whose answer opens a set leaves the person on the page they went to meanwhile', async () => {
  const at = doc.defaultView.location;
  await checkRows([
    { name: 'New set', key: 'POST /api/mcp/sets', to: 'connectors/sets/new-set', press: (m) => click(m.host.querySelector('[data-act="new-set"]')), text: 'Mine' },
    { name: 'Duplicate', key: 'POST /api/mcp/sets/billing/duplicate', to: 'connectors/sets/new-set', press: (m) => click(m.host.querySelector('[data-act="duplicate"]')), text: 'Copy' },
    { name: 'Delete set', key: 'DELETE /api/mcp/sets/billing', to: 'connectors', press: (m) => pickMore(m.host.querySelector('.cx-set-head'), 'Delete set') },
    { name: 'Forget', from: 'sets/team-old-home-1234', key: 'POST /api/mcp/teams/old%2Fhome/forget', to: 'connectors', press: (m) => click(m.host.querySelector('[data-act="forget"]')) },
  ].flatMap((row) => [true, false].map((moves) => ({ name: `${row.name}, ${moves ? 'moved on' : 'still there'}`, run: async () => {
    at.hash = '#connectors/sets/billing';
    const [late, release] = slowly({ ok: true, id: 'new-set' });
    let sets = SETS;
    const m = mount({ over: { [row.key]: late, 'GET /api/mcp/sets': () => ({ ok: true, status: 200, data: { sets } }) }, assignments: { 'billing-1a2b3c4d': { sets: [], includeGeneral: true, team: null }, 'mobile-3c4d5e6f': { sets: [], includeGeneral: true, team: null } } });
    await m.ctl.show(row.from || 'sets/billing');
    row.press(m);
    await settle();
    if (row.text) {
      m.modal.opened.body.querySelector('input').value = row.text;
      m.modal.opened.actions.find(([l]) => l === 'Save')[2]();
      await settle();
    }
    if (moves) { at.hash = '#connectors/servers'; await m.ctl.show('servers'); }
    sets = SETS.slice(1);
    release();
    await settle();
    assert.deepEqual(m.nav, moves ? [] : [row.to]);
    if (moves) assert.match(m.host.querySelector('.mk-tabs').textContent, new RegExp(`Sets ?${sets.length}`), 'the list of sets is read anew');
    at.hash = '';
  } }))));
});

test('a value typed or refused in a set stays when another row\'s save repaints the set', async () => {
  const put = 'PUT /api/mcp/sets/billing/members/plugin%3Aacme-tools%2Fsentry';
  let refuse;
  const m = mount({ over: { [put]: (body) => (body.values ? new Promise((r) => { refuse = () => r({ ok: false, status: 400, data: { error: 'no such organization' } }); }) : { ok: true, status: 200, data: { ok: true } }) } });
  await m.ctl.show('sets/billing');
  click(m.host.querySelector('[data-fold="billing|plugin:acme-tools/sentry"]'));
  const org = () => m.host.querySelector('[data-field="org"]');
  const toggle = async () => { const t = m.host.querySelector('[data-toggle="plugin:acme-tools/jira"]'); t.checked = !t.checked; change(t); await settle(); };
  org().value = 'acme-typo';
  await toggle();
  assert.equal(org().value, 'acme-typo', 'typed, not sent yet');
  const sent = org();
  change(sent);
  await toggle();
  assert.notEqual(org(), sent, 'the set was painted anew');
  refuse();
  await settle();
  assert.equal(org().value, 'acme-typo', 'refused: the text is there to be corrected');
  await toggle();
  assert.equal(org().value, 'acme-typo', 'and stays through the next save');

  org().value = 'acme-other-typo';
  change(org());
  await m.ctl.show('sets/team-acme-platform-9333');
  const there = m.host.querySelector('input[data-field]');
  const value = there.value;
  refuse();
  await settle();
  assert.equal(there.value, value, 'a refusal for one set puts nothing into another');
});

test('a connector field, name or definition and its own save: what shows next is what was saved, and only typed text stays', async () => {
  const reply = (status, data) => ({ ok: status < 400, status, data });
  const TEAM = 'team-acme-platform-9333';
  const put = `PUT /api/mcp/sets/${TEAM}/members/policy%3Aacme%2Fplatform%2Fgithub`;
  const teamPage = async ({ typed = 'bad$', more = [] } = {}) => {
    const view = structuredClone(SET_VIEWS[TEAM]);
    const gh = view.members[0];
    gh.fields.push(...more);
    const over = { [`GET /api/mcp/sets/${TEAM}`]: () => reply(200, structuredClone(view)), [put]: () => reply(400, { error: 'not a host' }) };
    const m = mount({ over });
    await m.ctl.show(`sets/${TEAM}`);
    const host = () => m.host.querySelector('[data-field="host"]');
    click(m.host.querySelector(`[data-fold="${TEAM}|policy:acme/platform/github"]`));
    if (typed) {
      host().value = typed;
      change(host());
      await settle();
      assert.equal(host().value, typed, 'refused, and there to be corrected');
    }
    return { m, over, host, take: (body) => { gh.fields[0].value = body.values.host; return reply(200, { ok: true }); }, press: () => click(m.host.querySelector('[data-use-team="host"]')) };
  };
  const billing = async () => {
    const view = structuredClone(SET_VIEWS.billing);
    const org = view.members[0].fields.find((f) => f.key === 'org');
    const [puts, reads] = [[], {}];
    const m = mount({ over: { 'GET /api/mcp/sets/billing': () => (reads.fail ? reply(reads.fail, { error: 'disk trouble' }) : reply(200, structuredClone(view))),
      'GET /api/mcp/sets/shop': () => (reads.fail ? reply(reads.fail, { error: 'disk trouble' }) : reply(200, { ...structuredClone(view), set: { ...view.set, id: 'shop', name: 'Shop' } })),
      'PUT /api/mcp/sets/billing': (body) => { view.set.name = body.name; return reply(200, { ok: true }); },
      'PUT /api/mcp/sets/billing/members/plugin%3Aacme-tools%2Fsentry': (body) => {
        let answer;
        puts.push({ sent: body.values.org, save: () => { org.value = body.values.org; answer(reply(200, { ok: true })); }, refuse: () => answer(reply(400, { error: 'no such org' })) });
        return new Promise((r) => { answer = r; });
      } } });
    await m.ctl.show('sets/billing');
    const fold = () => click(m.host.querySelector('[data-fold="billing|plugin:acme-tools/sentry"]'));
    fold();
    const box = () => m.host.querySelector('[data-field="org"]');
    const enter = async (value) => { box().value = value; change(box()); await settle(); };
    return { m, org, box, enter, fold, puts, reads };
  };
  await checkRows([
    { name: 'a field sent twice, painted anew between, and the first save is refused', run: async () => {
      const { box, enter, fold, puts } = await billing();
      await enter('first');
      fold(); fold();
      await enter('second');
      puts[0].refuse();
      await settle();
      assert.deepEqual([box().value, box().dataset.saved], ['second', 'second']);
    } },
    { name: 'a field sent twice, the first save is refused, and the text from before both is typed again: it is sent', run: async () => {
      const { box, enter, puts } = await billing();
      const before = box().value;
      await enter('first');
      await enter('second');
      puts[0].refuse();
      await settle();
      await enter(before);
      assert.deepEqual(puts.map((p) => p.sent), ['first', 'second', before]);
    } },
    { name: 'the set cannot be read anew: a text typed stays, one saved stays as saved, a new name is known', run: async () => {
      const { m, box, enter, fold, puts, reads } = await billing();
      reads.fail = 500;
      await enter('saved');
      puts[0].save();
      await settle();
      assert.match(m.host.querySelector('.form-msg').textContent, /disk trouble/);
      fold(); fold();
      assert.deepEqual([box().value, box().dataset.saved], ['saved', 'saved']);
      box().value = 'typed';
      const rename = async () => { click(m.host.querySelector('[data-act="rename"]')); await settle(); return m.modal.opened.body.querySelector('input'); };
      (await rename()).value = 'Invoices';
      m.modal.opened.actions.find(([l]) => l === 'Save')[2]();
      await settle();
      assert.equal(box().value, 'typed');
      assert.equal((await rename()).value, 'Invoices');
    } },
    ...[['another set cannot be read', 500, 'shop'], ['the set was deleted meanwhile', 404, 'billing']].map(([name, status, id]) => ({ name: `${name}: no set is shown`, run: async () => {
      const { m, box, reads } = await billing();
      reads.fail = status;
      await m.ctl.show(`sets/${id}`);
      assert.equal(box(), null);
    } })),
    { name: 'a save refused once another set with the same server is open: its field is not sent', run: async () => {
      const { m, org, box, enter, puts } = await billing();
      await enter('first');
      org.value = 'first';
      await m.ctl.show('sets/shop');
      puts[0].refuse();
      await settle();
      const before = m.writes().length;
      box().dispatchEvent(new doc.defaultView.FocusEvent('focusout', { bubbles: true }));
      await settle();
      assert.equal(m.writes().length, before);
    } },
    { name: 'Use team value while another field of that server is on its way, which is refused', run: async () => {
      const { m, over, host, take, press } = await teamPage({ more: [field('region', 'Region', { value: 'eu' })] });
      const [late, release] = held(reply(400, { error: 'no such region' }));
      over[put] = (body) => ('region' in body.values ? late() : take(body));
      const region = m.host.querySelector('[data-field="region"]');
      region.value = 'mars';
      change(region);
      await settle();
      press();
      await settle();
      release();
      await settle();
      assert.deepEqual([host().value, host().dataset.saved], ['github.acme.io', 'github.acme.io']);
    } },
    { name: 'Use team value over a refused text', run: async () => {
      const { over, host, take, press } = await teamPage();
      over[put] = take;
      press();
      await settle();
      assert.deepEqual([host().value, host().dataset.saved], ['github.acme.io', 'github.acme.io']);
    } },
    { name: 'Use team value refused', run: async () => {
      const { host, press } = await teamPage();
      press();
      await settle();
      assert.equal(host().value, 'bad$');
    } },
    { name: 'Use team value, typed since', run: async () => {
      const { over, host, take, press } = await teamPage();
      const [late, release] = held(take);
      over[put] = late;
      press();
      await settle();
      host().value = 'mine.example';
      release();
      await settle();
      assert.equal(host().value, 'mine.example');
    } },
    { name: 'Use team value, another text sent before its answer: that one is not sent twice', run: async () => {
      const { m, over, host, take, press } = await teamPage({ typed: null });
      const [late, release] = held(take);
      const [mine] = held(take);
      over[put] = (body) => (body.values.host === 'mine.example' ? mine(body) : late(body));
      press();
      await settle();
      host().value = 'mine.example';
      change(host());
      await settle();
      release();
      await settle();
      const before = m.writes().length;
      host().dispatchEvent(new doc.defaultView.FocusEvent('focusout', { bubbles: true }));
      await settle();
      assert.deepEqual([host().value, m.writes().length], ['mine.example', before]);
    } },
    ...[['saved', 'two.new', 'two.new'], ['refused', 'two.new', 'two.old']].map(([how, shown, stored]) => ({ name: `two fields of one server, the first one answered while the second is out: ${how}`, run: async () => {
      const view = structuredClone(SET_VIEWS.billing);
      const row = view.members[0];
      row.fields.push(field('region', 'Region', { value: 'two.old' }));
      const [first, endFirst] = held((body) => { row.fields[0].value = body.values.org; return reply(200, { ok: true }); });
      const [second, endSecond] = held((body) => {
        if (how === 'refused') return reply(400, { error: 'no such region' });
        row.fields.at(-1).value = body.values.region;
        return reply(200, { ok: true });
      });
      const m = mount({ over: { 'GET /api/mcp/sets/billing': () => reply(200, structuredClone(view)),
        'PUT /api/mcp/sets/billing/members/plugin%3Aacme-tools%2Fsentry': (body) => ('org' in body.values ? first : second)(body) } });
      await m.ctl.show('sets/billing');
      click(m.host.querySelector('[data-fold="billing|plugin:acme-tools/sentry"]'));
      const at = (key) => m.host.querySelector(`[data-field="${key}"]`);
      const enter = async (key, value) => { at(key).focus(); at(key).value = value; change(at(key)); await settle(); };
      await enter('org', 'one.new');
      await enter('region', 'two.new');
      endFirst();
      await settle();
      assert.deepEqual([at('region').value, doc.activeElement === at('region')], ['two.new', true], 'the text stays under the cursor');
      at('region').dispatchEvent(new doc.defaultView.FocusEvent('focusout', { bubbles: true }));
      await settle();
      assert.equal(m.writes().length, 2, 'and is not sent twice');
      endSecond();
      await settle();
      assert.deepEqual([at('region').value, at('region').dataset.saved, at('org').value], [shown, stored, 'one.new']);
    } })),
    ...[false, true].map((focused) => ({ name: `text typed in one set, then another set is opened${focused ? ' with the focus still in the field' : ''}`, run: async () => {
      const other = structuredClone(SET_VIEWS.billing);
      other.set = { ...other.set, id: 'shop', name: 'Shop' };
      const m = mount({ over: { 'GET /api/mcp/sets/shop': reply(200, other) } });
      await m.ctl.show('sets/billing');
      click(m.host.querySelector('[data-fold="billing|plugin:acme-tools/sentry"]'));
      const org = m.host.querySelector('[data-field="org"]');
      if (focused) org.focus();
      assert.equal(doc.activeElement === org, focused);
      org.value = 'typed for billing';
      await m.ctl.show('sets/shop');
      assert.equal(m.host.querySelector('[data-field="org"]').value, 'acme-billing', 'the text belongs to the set it was typed in');
    } })),
    { name: 'Use team value, the focus put into the field since', run: async () => {
      const { over, host, take, press } = await teamPage({ typed: null });
      const before = host().value;
      const [late, release] = held(take);
      over[put] = late;
      press();
      await settle();
      host().focus();
      release();
      await settle();
      assert.notEqual(before, 'github.acme.io');
      assert.deepEqual([host().value, doc.activeElement === host()], ['github.acme.io', true]);
    } },
    ...[false, true].map((typing) => ({ name: `Rename set, pressed again before the answer${typing ? ', then something typed in another dialog' : ''}`, run: async () => {
      let name = 'Billing';
      const [late, release] = held((body) => { name = body.name; return reply(200, { ok: true }); });
      const m = mount({ over: { 'PUT /api/mcp/sets/billing': late, 'GET /api/mcp/sets/billing': () => reply(200, { ...SET_VIEWS.billing, set: { ...SET_VIEWS.billing.set, name } }) } });
      await m.ctl.show('sets/billing');
      const press = async () => { click(m.host.querySelector('[data-act="rename"]')); await settle(); };
      await press();
      m.modal.opened.body.querySelector('input').value = 'Invoices';
      m.modal.opened.actions.find(([l]) => l === 'Save')[2]();
      await settle();
      m.modal.opened = null;
      await press();
      const form = typing ? openTypedForm(doc) : null;
      release();
      await settle();
      if (typing) assert.equal(m.modal.opened, null, 'the late dialog stays away');
      else assert.equal(m.modal.opened.body.querySelector('input').value, 'Invoices');
      form?.close();
    } })),
    { name: 'Edit definition: no text until the answer; opened again meanwhile', run: async () => {
      let def = SERVERS[0].def;
      const [late, release] = held((body) => { def = { ...def, ...body }; return reply(200, { ok: true }); });
      const m = mount({ over: { 'POST /api/mcp/servers/validate?edit=1': reply(200, { ok: true, errors: [] }), 'PUT /api/mcp/servers/manual%3Apostgres-ro': late,
        'GET /api/mcp/servers': () => reply(200, { servers: [{ ...SERVERS[0], def }, ...SERVERS.slice(1)] }) } });
      await m.ctl.show('servers');
      const open = async () => { click(m.host.querySelector('[data-edit="manual:postgres-ro"]')); await settle(); };
      const command = () => [...m.modal.opened.body.querySelectorAll('input')].find((i) => ['npx', 'node'].includes(i.value));
      await open();
      const { body, actions } = m.modal.opened;
      command().value = 'node';
      command().dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }));
      actions.find(([l]) => l === 'Save')[2]();
      await settle();
      assert.equal(body.inert, true);
      m.modal.opened = null;
      await open();
      assert.equal(m.modal.opened, null, 'the list still holds the definition before that save');
      release();
      await settle();
      assert.equal(command().value, 'node');
      assert.equal(body.inert, false);
    } },
  ]);
});

test('a check for updates that finds git missing while the person types: said in a toast, no dialog over the form', async () => {
  const notes = { id: 'skill:library:notes', name: 'notes', valid: true, source: 'library', sourceLabel: 'Imported', updateAvailable: true,
    origin: { kind: 'git', url: 'https://x.test/r' }, inSets: [], files: 1, bytes: 10 };
  for (const typing of [true, false]) {
    const [late, release] = held({ ok: false, status: 409, data: { error: 'git is not installed on this machine', code: 'GIT_MISSING' } });
    const toasts = [];
    const m = mount({ notify: (o) => toasts.push(`${o.title} ${o.detail || ''}`), over: { 'GET /api/skills': { ok: true, status: 200, data: { skills: [notes] } }, 'POST /api/skills/skill%3Alibrary%3Anotes/update/preview': late } });
    await m.ctl.show('skills');
    click(m.host.querySelector('[data-skill-update]'));
    await settle();
    const form = typing ? openTypedForm(doc) : null;
    release();
    await settle();
    assert.equal(!!m.modal.opened, !typing);
    assert.equal(toasts.some((t) => /git is not installed/.test(t)), typing);
    form?.close();
  }
});

test('a malformed %-escape in the set hash never throws out of show(): it reads as typed and the set GET refuses it', async () => {
  assert.deepEqual(parseMcpParam('sets/%E0%A4%A'), { view: 'sets', setId: '%E0%A4%A' });
  const { host, ctl, calls } = mount();
  await ctl.show('sets/%E0%A4%A');
  assert.ok(calls.some(([m, p]) => m === 'GET' && p === '/api/mcp/sets/%25E0%25A4%25A'));
  assert.equal(host.querySelector('.form-msg.err').textContent, 'set not found');
});

test('parseMcpParam: servers/<id> is the Servers view naming one server (a top bar search pick); bare servers keeps its shape', () => {
  assert.deepEqual(parseMcpParam('servers/manual%3Alinear'), { view: 'servers', setId: null, server: 'manual:linear' });
  assert.deepEqual(parseMcpParam('servers'), { view: 'servers', setId: null });
  assert.deepEqual(parseMcpParam('servers/%E0%A4%A'), { view: 'servers', setId: null, server: '%E0%A4%A' }, 'a malformed escape reads as typed');
  assert.deepEqual(parseMcpParam('servers/'), { view: 'sets', setId: 'general' });
});

test('a value a repaint restored still saves when the user leaves the field; a change and its focusout save once', async () => {
  const { host, ctl, writes } = mount();
  await ctl.show('sets/billing');
  click(host.querySelector('[data-fold="billing|plugin:acme-tools/sentry"]'));
  const org = host.querySelector('[data-field="org"]');
  org.dispatchEvent(new doc.defaultView.FocusEvent('focusout', { bubbles: true }));
  await settle();
  assert.deepEqual(writes(), [], 'leaving a field that holds what the set holds saves nothing');
  org.focus();
  org.value = 'acme-eu';
  await ctl.show('sets/billing');
  const again = host.querySelector('[data-field="org"]');
  assert.notEqual(again, org, 'the pane was repainted');
  assert.deepEqual([again.value, doc.activeElement === again], ['acme-eu', true]);
  again.dispatchEvent(new doc.defaultView.FocusEvent('focusout', { bubbles: true }));
  await settle();
  const put = (org) => ['PUT', '/api/mcp/sets/billing/members/plugin%3Aacme-tools%2Fsentry', { values: { org } }];
  assert.deepEqual(writes(), [put('acme-eu')], 'leaving the field saves the restored text');
  const f = host.querySelector('[data-field="org"]');
  f.value = 'acme-us';
  change(f);
  f.dispatchEvent(new doc.defaultView.FocusEvent('focusout', { bubbles: true }));
  await settle();
  assert.deepEqual(writes(), [put('acme-eu'), put('acme-us')], 'a change and the focusout after it save once');
  const bad = mount({ over: { [`PUT ${put('').at(1)}`]: { ok: false, status: 404, data: { error: 'server not found' } } } });
  await bad.ctl.show('sets/billing');
  const g = bad.host.querySelector('[data-field="org"]');
  g.value = 'acme-x';
  change(g);
  await settle();
  g.dispatchEvent(new doc.defaultView.FocusEvent('focusout', { bubbles: true }));
  await settle();
  assert.equal(bad.writes().length, 2, 'a refused save is tried again when the user leaves the field');
});

const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));
const html = readIndexHtml();
class WSStub { constructor() { this.readyState = 1; WSStub.last = this; this._l = {}; } send() {} close() {}
  addEventListener(t, fn) { (this._l[t] = this._l[t] || []).push(fn); } _open() { (this._l.open || []).forEach((fn) => fn({})); } }
async function boot(url) {
  const dom = trackDom(new JSDOM(html, { url }));
  const { window } = dom;
  window.Element.prototype.scrollIntoView = function () {};
  window.WebSocket = WSStub;
  const calls = [];
  window.fetch = (u, opts = {}) => {
    const s = String(u);
    calls.push(`${opts.method || 'GET'} ${s}`);
    if (s.startsWith('/api/mcp/sets/')) return Promise.resolve({ ok: true, status: 200, json: async () => SET_VIEWS[decodeURIComponent(s.slice(14))] || SET_VIEWS.general });
    if (s === '/api/mcp/sets') return Promise.resolve({ ok: true, status: 200, json: async () => ({ newer: false, sets: SETS }) });
    if (s === '/api/mcp/servers') return Promise.resolve({ ok: true, status: 200, json: async () => ({ servers: SERVERS }) });
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [], projects: 0, pipelines: 0, workspaces: 0, projects_list: [], guardrails: [] }) });
  };
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
  }
  window.localStorage.clear();
  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  await settle();
  if (WSStub.last) WSStub.last._open();
  return { window, calls };
}
const go = async (window, hash) => { window.location.hash = hash; window.dispatchEvent(new window.Event('hashchange')); await settle(); };

test('the Connectors page: its hashes (#connectors General, /sets/<id>, /servers), deep links, the old #settings/mcp addresses and its leave-guard', async () => {
  await checkRows([
    { name: 'hashes: #connectors = General, #connectors/sets/<id>, #connectors/servers', run: () => {
      assert.deepEqual(parseMcpParam(''), { view: 'sets', setId: 'general' });
      assert.deepEqual(parseMcpParam('sets/billing'), { view: 'sets', setId: 'billing' });
      assert.deepEqual(parseMcpParam('servers'), { view: 'servers', setId: null });
      assert.equal(mcpRoute('general'), 'connectors');
      assert.equal(mcpRoute('billing'), 'connectors/sets/billing');
      assert.equal(mcpRoute(null), 'connectors/servers');
    } },
    { name: 'deep links land on the Connectors page: a set, then the Servers view; the page is titled Connectors, its views keep their names', run: async () => {
      const { window, calls } = await boot('http://localhost:4319/');
      await go(window, 'connectors/sets/billing');
      const page = window.document.querySelector('.view[data-view="connectors"]');
      assert.equal(page.classList.contains('hidden'), false);
      assert.equal(window.document.querySelector('.view[data-view="settings"]').classList.contains('hidden'), true);
      assert.ok(calls.includes('GET /api/mcp/sets/billing'));
      assert.equal(window.location.hash, '#connectors/sets/billing');
      assert.ok(page.querySelector('.mk-facet[data-set="billing"][aria-pressed="true"]'));
      assert.equal(page.querySelector('.topbar h1'), null, 'the top bar names the page');
      assert.equal(window.document.getElementById('topnav-title').textContent, 'Connectors');
      assert.deepEqual([...page.querySelectorAll('nav.mk-tabs a.mk-tab')].map((b) => b.firstChild.textContent.trim()), ['Sets', 'Servers', 'Skills']);
      assert.equal(window.document.querySelector('#settings-tabs button[data-tab="mcp"]'), null, 'Settings has no Sets tab');
      await go(window, 'connectors/servers');
      assert.ok(calls.includes('GET /api/mcp/servers'));
      assert.equal(page.querySelectorAll('.cx-row').length, 3);
      assert.equal(page.querySelector('.topbar h1'), null, 'a repaint brings no title back');
      assert.equal(page.querySelector('.topbar .sub'), null, 'no page intro line');
      assert.ok(page.querySelector('nav.mk-tabs'), 'the tab strip stays');
    } },
    { name: 'an old #settings/mcp/sets/<id> link opens that set on the Connectors page, replacing the entry', run: async () => {
      const { window, calls } = await boot('http://localhost:4319/');
      const entries = window.history.length;
      await go(window, 'settings/mcp/sets/billing');
      assert.equal(window.location.hash, '#connectors/sets/billing');
      assert.equal(window.history.length, entries + 1);
      assert.ok(calls.includes('GET /api/mcp/sets/billing'));
      assert.ok(window.document.querySelector('.view[data-view="connectors"] .mk-facet[data-set="billing"][aria-pressed="true"]'));
    } },
    { name: 'leaving Connectors closes a dialog it opened (the shared layers live outside the page)', run: async () => {
      const { window } = await boot('http://localhost:4319/');
      await go(window, 'connectors');
      window.document.querySelector('.view[data-view="connectors"] [data-act="new-set"]').click();
      await settle();
      assert.ok(window.document.getElementById('mk-dialog'), 'New set opened its dialog');
      await go(window, 'runs');
      assert.equal(window.document.getElementById('mk-dialog'), null);
    } },
  ]);
});

const IMPORT_ROW = { id: 'cursor:user:files', tool: 'Cursor', scope: 'user', source: '~/.cursor/mcp.json', name: 'files', suggestedName: 'files',
  transport: 'stdio', command: 'npx', args: ['-y', 'files-mcp'], hasSecrets: false, inWorca: false, importable: true };
const IMPORT_OVER = {
  'GET /api/mcp/discover': { ok: true, status: 200, data: { servers: [IMPORT_ROW], files: [], homeConfigs: true, project: null } },
  'POST /api/mcp/import': (b) => (b.apply
    ? { ok: true, status: 200, data: { ok: true, names: ['files'], alreadyPresent: [], detail: 'Added files. It is in no set yet: turn it on in a set on Connectors › MCP servers' } }
    : { ok: true, status: 200, data: { ok: true, digest: 'a'.repeat(64), review: { summary: 'Import MCP server: files', names: ['files'], changes: [], warnings: [], effects: [], alreadyPresent: [], skipped: [] } } }),
};

test('Servers topbar has Import from other tools beside Add MCP server; Sets and Skills do not', async () => {
  const { host, ctl } = mount({ over: { 'GET /api/skills': { ok: true, status: 200, data: { skills: [] } } } });
  await ctl.show('servers');
  const imp = host.querySelector('.mk-head-actions [data-act="import-servers"]');
  assert.equal(imp.textContent, 'Import from other tools');
  assert.equal(imp.nextElementSibling, host.querySelector('.mk-head-actions [data-act="add-server"]'), 'just before the primary Add MCP server');
  const connect = host.querySelector('.mk-head-actions [data-act="connect-api"]');
  assert.equal(connect.textContent, 'Connect an API');
  assert.equal(connect.dataset.flag, 'apiServers', 'Labs › API servers gates it');
  await ctl.show('');
  assert.equal(host.querySelector('[data-act="import-servers"]'), null);
  await ctl.show('skills');
  assert.equal(host.querySelector('[data-act="import-servers"]'), null);
});

test('Import from other tools opens the modal after GET /api/mcp/discover; a finished import toasts its detail and reads the servers again', async () => {
  const toasts = [];
  const m = mount({ over: IMPORT_OVER, notify: (t) => toasts.push(t) });
  await m.ctl.show('servers');
  click(m.host.querySelector('[data-act="import-servers"]'));
  await settle();
  assert.equal(m.modal.opened.title, 'Import from other tools');
  assert.ok(m.calls.some(([meth, p]) => meth === 'GET' && p === '/api/mcp/discover'));
  const cb = m.modal.opened.body.querySelector('.mcp-imp-row[data-id="cursor:user:files"] .mcp-imp-pick');
  cb.checked = true; change(cb);
  await m.modal.opened.actions.find(([l]) => l === 'Review')[2]();
  await settle();
  const reads = m.calls.filter(([meth, p]) => meth === 'GET' && p === '/api/mcp/servers').length;
  await m.modal.opened.actions.find(([l]) => l === 'Import')[2]();
  await settle();
  assert.equal(m.modal.opened, null);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].tone, 'ok');
  assert.match(`${toasts[0].title} ${toasts[0].detail || ''}`, /Imported files into General/);
  assert.deepEqual(m.writes().filter(([meth, p]) => meth === 'PUT').map(([, p, b]) => [p, b]),
    [['/api/mcp/sets/general/members/manual%3Afiles', { enabled: true, values: {}, secrets: {} }]], 'the picked set takes the new server');
  assert.equal(m.calls.filter(([meth, p]) => meth === 'GET' && p === '/api/mcp/servers').length, reads + 1, 'the Servers list is read again');
});

for (const [name, answer, why] of [
  ['An Into-set refusal', { ok: false, status: 404, data: { error: 'no such set' } }, /could not add files to General.*no such set/],
  ['A connection lost', { ok: false, status: 0, data: { error: UNREACHABLE_DETAIL } }, /files may not be in General.*Worca's server could not be reached\. Check the set\./],
]) test(`${name} after a good import is an error toast naming what was not added`, async () => {
  const toasts = [];
  const m = mount({ over: { ...IMPORT_OVER, 'PUT /api/mcp/sets/general/members/manual%3Afiles': answer }, notify: (t) => toasts.push(t) });
  await m.ctl.show('servers');
  click(m.host.querySelector('[data-act="import-servers"]'));
  await settle();
  const cb = m.modal.opened.body.querySelector('.mcp-imp-row[data-id="cursor:user:files"] .mcp-imp-pick');
  cb.checked = true; change(cb);
  await m.modal.opened.actions.find(([l]) => l === 'Review')[2]();
  await settle();
  await m.modal.opened.actions.find(([l]) => l === 'Import')[2]();
  await settle();
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].tone, 'err');
  const said = `${toasts[0].title} ${toasts[0].detail || ''}`;
  assert.match(said, why);
  assert.doesNotMatch(said, /check what was changed/, 'the import itself is saved');
});

test('An Import that fails after it may have written (a 500) keeps the dialog open and reads the servers again', async () => {
  const toasts = [];
  const m = mount({ over: { ...IMPORT_OVER, 'POST /api/mcp/import': (b) => (b.apply
    ? { ok: false, status: 500, data: { error: 'Added files, then could not add docs-2: disk full', code: 'ERROR' } }
    : IMPORT_OVER['POST /api/mcp/import'](b)) }, notify: (t) => toasts.push(t) });
  await m.ctl.show('servers');
  click(m.host.querySelector('[data-act="import-servers"]'));
  await settle();
  const cb = m.modal.opened.body.querySelector('.mcp-imp-row[data-id="cursor:user:files"] .mcp-imp-pick');
  cb.checked = true; change(cb);
  await m.modal.opened.actions.find(([l]) => l === 'Review')[2]();
  await settle();
  const reads = m.calls.filter(([meth, p]) => meth === 'GET' && p === '/api/mcp/servers').length;
  await m.modal.opened.actions.find(([l]) => l === 'Import')[2]();
  await settle();
  assert.equal(m.modal.opened.title, 'Import · review');
  assert.equal(m.modal.opened.body.querySelector('.form-msg').textContent, 'Added files, then could not add docs-2: disk full');
  assert.deepEqual(toasts, []);
  assert.equal(m.calls.filter(([meth, p]) => meth === 'GET' && p === '/api/mcp/servers').length, reads + 1, 'the Servers list is read again');
});

test('Add project with nothing to pick says why: no projects at all links to Projects; every project already uses the set', async () => {
  const none = mount({ over: { 'GET /api/projects': { ok: true, status: 200, data: { projects: [] } } } });
  await none.ctl.show('sets/billing');
  click(none.host.querySelector('[data-act="add-project"]'));
  await settle();
  assert.equal(none.modal.opened.title, 'Use Billing in a project');
  assert.equal(none.modal.opened.body.textContent, 'No projects defined. Add some first at: Projects');
  assert.equal(none.modal.opened.body.querySelector('a').getAttribute('href'), '#projects');
  click(none.modal.opened.body.querySelector('a'));
  assert.equal(none.modal.opened, null, 'following the link closes the dialog');
  const used = mount({ over: { 'GET /api/projects': { ok: true, status: 200, data: { projects: [{ key: 'billing-1a2b3c4d', name: 'billing' }] } } } });
  await used.ctl.show('sets/billing');
  click(used.host.querySelector('[data-act="add-project"]'));
  await settle();
  assert.equal(used.modal.opened.body.textContent, 'Every project already uses Billing.');
});

test('a long test error is one short word in the row; the fold names it in full, clipped with the sentence as its tooltip', async () => {
  const error = `MCP error -32000: Connection closed — npm error A complete log of this run can be found in: ${'/very/long/path'.repeat(20)}`;
  const view = structuredClone(SET_VIEWS.billing);
  view.members[0] = { ...view.members[0], test: { ok: false, error }, problem: null, reason: null };
  const failed = mount({ over: { 'GET /api/mcp/sets/billing': { ok: true, status: 200, data: view } } });
  await failed.ctl.show('sets/billing');
  const row = failed.host.querySelector(`.cx-row[data-server="${view.members[0].serverId}"]`);
  const st = row.querySelector('.mdl-st');
  assert.deepEqual([st.textContent, st.title], ['Test failed', `test failed: ${error}`]);
  const status = [...row.querySelectorAll('.cx-kv dt')].find((d) => d.textContent === 'Status').nextElementSibling.firstChild;
  assert.ok(status.classList.contains('cx-clip'), 'one line with an ellipsis');
  assert.equal(status.title, `test failed: ${error}`);
});
