// test/ui-guide-hops.test.mjs — every stop of a getting-started tour rings a control that is on the page.
// The tours live in app.js. A stop whose control never shows gives up after a few seconds, so a renamed selector would
// end its tour with no error. The first test paints each page the tours cross, asks the app there which stops it would
// make (window.__np.gsHops), and looks each stop's controls up in the page.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp, restoreAfter } from './helpers/shared-app-boot.mjs';
import { styleRules, zIndexOf } from './helpers/css-rules.mjs';
import { GETTING_STARTED_STEPS } from '../ui/public/getting-started.mjs';

const TOURS = GETTING_STARTED_STEPS.map((s) => s.id).filter((id) => id !== 'claude');   // that tile opens the harness setup
const PAIR = [
  { key: 'alpha-00000001', name: 'alpha', path: '/a/alpha', exists: true, vcs: 'git' },
  { key: 'beta-00000002', name: 'beta', path: '/a/beta', exists: true, vcs: 'git' },
];
const GRAPH = { version: 2, domain: 'coding', wires: [],
  nodes: [{ id: 'n_task', kind: 'task', x: 60, y: 200, config: {} }, { id: 'n_end', kind: 'end', x: 960, y: 200, config: {} }] };
// The built-in ones span two domains, so the Library puts Default two folders deep.
const WORKFLOWS = [{ ...GRAPH, id: 'wf_default', name: 'Default' }, { ...GRAPH, id: 'wf_memory_defrag', name: 'Memory defragment', domain: 'general' }, { ...GRAPH, id: 'wf_mine', name: 'Mine' }];
const AGENTS = [{ key: 'planner', displayName: 'Plan', origin: 'builtin', domain: 'coding', color: 'blue', metaVersion: 2,
  inputs: [{ id: 'task', type: 'md', required: true }], outputs: [{ id: 'plan', type: 'md', when: 'always' }] }];
// alpha can set up metrics and a policy; its team policy page has an empty document someone may edit.
const TEAM = { ...PAIR[0], slug: 'acme/alpha', hasOrigin: true, origin: 'github.com/acme/alpha' };
const POLICY = { scope: { kind: 'project', id: TEAM.key, name: 'alpha', path: TEAM.path }, rows: [], local: {}, deviations: [], requirements: [], blockedPlugins: [], registry: [], canPublish: true,
  policy: { home: TEAM.slug, homeKey: TEAM.key, sha: '3f2a1bc0', delegated: false, from: TEAM.slug, warnings: [], checkedAt: '2026-10-12T10:00:00.000Z', caps: null, workspaceRun: false,
    doc: { schema: 1, title: '', notes: '', fields: {}, workspaceRuns: {}, catalogs: { guardrailSets: [], models: [] } } } };

const box = { projects: [], team: {} };   // what the server answers now; `team`: more on alpha's team rows
let phone = false;                        // the window is a phone's
const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const app = useSharedApp({ before, beforeEach, after }, {
  matchMedia: (query) => ({ media: query, get matches() { return phone && query.includes('max-width'); }, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
  fetchHandler: (url, opts) => {
    const path = url.split('?')[0];
    if (path === '/api/onboarding') return ok({ steps: { claude: true }, claude: { bin: 'claude', hint: null }, hidden: false, welcomeSeen: true, setupFinished: true, fresh: false });
    if (path === '/api/settings' && opts.method === 'POST') return ok(JSON.parse(opts.body));
    if (path === '/api/projects') return ok({ projects: box.projects });
    if (path === '/api/workflows') return ok({ workflows: url.includes('archived') ? [] : WORKFLOWS });
    if (path === '/api/agents') return ok({ agents: AGENTS });
    if (path === '/api/scripts') return ok({ scripts: [] });
    if (path === '/api/workspaces') return ok({ workspaces: [] });
    if (path === '/api/team-metrics/scopes') return ok({ projects: [{ ...TEAM, enabled: false, record: true, recordsLocally: false, ...box.team }], workspaces: [], scopes: { projects: [], workspaces: [] }, anyEnabled: false });
    if (path === '/api/policy/scopes') {
      return ok({ projects: [{ ...TEAM, present: false, carries: false, ...box.team }], workspaces: [], homes: [], requirements: [], blockedPlugins: [], anyEnabled: true,
        scopes: { projects: [{ id: `project:${TEAM.key}`, label: TEAM.slug, name: 'alpha', home: TEAM.slug, follows: null }], workspaces: [] } });
    }
    if (path === '/api/policy') return ok(POLICY);
    return null;
  },
});
const $ = (sel) => app.document.querySelector(sel);
const show = async (hash) => { app.go(hash); await app.settle(12); };
const press = async (sel) => { assert.ok($(sel), `no ${sel} to press`); $(sel).click(); await app.settle(12); };
const type = async (sel, value) => { $(sel).value = value; $(sel).dispatchEvent(new app.window.Event('input', { bubbles: true })); await app.settle(6); };
const setProjects = async (list) => { box.projects = list; app.recv({ type: 'projects-changed' }); await app.settle(12); };
const shown = (node) => !!node && !node.closest('[hidden], .hidden');

test('every stop of every tour rings a control the page shows, and lifts what would keep it under the tour\'s shade', async () => {
  const unseen = new Map(); const seen = new Set(); const unlifted = new Set(); const trapped = new Set();
  /** Every stop the tours would make on the page as it is now (`tour`: what a tour noted on the way here). */
  const look = (tour = {}) => {
    for (const step of TOURS) {
      for (const hop of app.window.__np.gsHops(step, { passed: new Set(), ...tour }).filter(Boolean)) {
        for (const sel of [hop.target].flat()) {
          const node = $(sel);
          if (shown(node)) { seen.add(sel); unseen.delete(sel); } else if (!seen.has(sel)) unseen.set(sel, `${step} › ${hop.id}`);
          // Each of these is a stacking context under the shade: a ringed control inside one stays under it, and Chrome
          // then gives the click to the shade. (The Library is one on a narrow window only, where it is an overlay.)
          for (let up = node?.closest('.wfv-float, .wfv-stage, .wfl'); up; up = up.parentElement.closest('.wfv-float, .wfv-stage, .wfl')) {
            const at = `${step} › ${hop.id} in .${up.classList[0]}`;
            trapped.add(at);
            if (!(hop.lift || []).some((l) => up.matches(l))) unlifted.add(at);
          }
        }
      }
    }
  };

  // No project yet: each tour that needs one first walks the Add project dialog, in each of its three ways.
  await setProjects([]);
  await show('projects');
  look();
  await press('#project-add-btn');
  for (const way of ['new', 'folder', 'clone']) { await press(`#proj-add-tab-${way}`); look(); }
  await press('#proj-add-tab-new');
  app.document.getElementById('project-add-modal').classList.add('hidden');
  await setProjects(PAIR);
  for (const hash of ['projects', 'new', 'chat', 'workspaces', 'workspace-create']) { await show(hash); look(); }

  // The Workflows page: the Library, each folder on Default's path folded, and a search that hides the folders.
  await show('workflows');
  if (!shown($('#wfv-library'))) await press('#wfv-lib-toggle');
  await press('#wfl-tab-workflows');
  const folded = (key) => {
    const row = $(`#wfv-library .wfl-folder[data-folder="${key}"][aria-expanded="false"]`);
    const hop = app.window.__np.gsHops('workflows', { passed: new Set() }).find((h) => h?.id === 'folder');
    assert.ok(row, `${key} is folded`);
    assert.equal(hop.target.map((sel) => $(sel)).find(shown)?.dataset.folder, key, 'so it is the one to open');
    look();
    return row;
  };
  folded('workflows/_builtin/coding').click();
  await app.settle(12);
  look();
  await press('#wfv-library .wfl-folder[data-folder="workflows/_builtin"]');
  folded('workflows/_builtin');
  await press('#wfl-filter-btn');
  await type('#wfl-filter', 'zzz');
  look();
  await press('#wfl-close');

  // A run: its row, its page, and a question it waits on.
  const runId = app.uid();
  app.recv({ type: 'hello', runs: [{ runId, title: 'Demo run', status: 'running', projectDir: PAIR[0].path, kind: 'run' }] });
  await show('runs');
  look();
  await show(`running/${runId}`);
  look();
  app.recv({ type: 'question', runId, id: 'q-1', kind: 'questions', payload: { questions: [{ id: 'q1', question: 'Which store?', options: ['a', 'b'], allowFreeText: true }] } });
  await app.settle(12);
  look();

  // A project's Team tab: both setups and their dialogs, with git and without, then a project with nothing to set up.
  await show(`projects/${TEAM.key}`);
  look();
  for (const team of [{}, { needsGit: true, slug: 'gitlab.com/acme/alpha', origin: 'gitlab.com/acme/alpha' }, { hasOrigin: false, slug: null, origin: null }]) {
    box.team = team;
    await show(`projects/${TEAM.key}/team`);
    for (const type of ['team-metrics-changed', 'team-policy-changed']) app.recv({ type });
    await app.settle(12);
    look();
    for (const cls of team.hasOrigin === false ? [] : ['tm', 'tp']) {
      await press(`#proj-detail .${cls}-enable`);
      look();
      await press('#plugin-modal-close');
    }
  }
  box.team = {};
  look({ enabled: true });
  await show('team-policy');
  look({ enabled: true });

  assert.deepEqual([...unseen].map(([sel, by]) => `${by}: ${sel}`), []);
  assert.deepEqual([...unlifted], []);
  assert.ok(trapped.size >= 7, `the walk met ${[...trapped].join(', ')}`);   // the Library's toggle, tab, folder and row, the canvas, the chat, Back
});

test('the Workflows page\'s bars and stage are the stacking contexts those stops lift', () => {
  const css = styleRules();
  const body = (sel) => css.filter((r) => r.sel === sel && !r.media).map((r) => r.body).join(';');
  assert.match(body('.wfv-float'), /position:\s*absolute/);
  assert.ok(zIndexOf(body('.wfv-float')) > 0, 'a number, not auto');
  assert.match(body('.wfv-stage'), /isolation:\s*isolate/);
});

/** Start the Create a workspace tour from its tile, and read what it rings. */
async function startTour(t, { level }) {
  await app.fresh({ level });
  await setProjects(PAIR);
  restoreAfter(t, app.window.Element.prototype, 'getBoundingClientRect');   // jsdom lays nothing out, and only a control with a box is ringed
  app.window.Element.prototype.getBoundingClientRect = function () { const n = shown(this) ? 20 : 0; return { x: 10, y: 10, top: 10, left: 10, width: n, height: n, right: 10 + n, bottom: 10 + n }; };
  t.after(async () => { app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape' })); await app.settle(6); });
  await show('getting-started');
  await press('.gs-tile[data-step="workspace"]');
  const rings = async (sel) => {
    for (let i = 0; i < 100 && $('.guide-layer')?.dataset.target !== sel; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal($('.guide-layer')?.dataset.target, sel);
    assert.ok(shown($(sel)), `${sel} is on the page`);
  };
  return { rings };
}

test('a mode lowered mid-tour in the Interface mode dialog: the tour rings the card to choose, then Done, then goes on', async (t) => {
  const { rings } = await startTour(t, { level: 'advanced' });
  await rings('.nav button[data-nav="workspaces"]');
  await show('settings/general');
  await press('#modeSettingsChange');
  await press('#mode-cards [data-level-choice="simple"]');
  await rings('#mode-cards [data-level-choice="advanced"]');
  await press('#mode-cards [data-level-choice="advanced"]');
  await rings('#mode-done');
  await press('#mode-done');
  await rings('.nav button[data-nav="workspaces"]');
});

test('on a phone the tour first rings the menu button, then the entry in the open drawer', async (t) => {
  t.after(() => { phone = false; });
  phone = true;
  const { rings } = await startTour(t, { level: 'expert' });
  await rings('#mbar-menu');
  assert.ok($('.topnav').classList.contains('guide-lift'), 'the bar holding it is lifted');
  await press('#mbar-menu');
  await rings('.nav button[data-nav="workspaces"]');
  assert.ok($('.sidebar').classList.contains('guide-lift'), 'and so is the drawer');
});
