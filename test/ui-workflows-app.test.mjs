import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { pressEscape, discardPrompt, discardChanges } from './helpers/popups.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const AGENTS = [
  { key: 'planner', displayName: 'Plan', domain: 'coding', color: 'violet', order: 1, metaVersion: 2, fanOut: true, asksQuestions: true,
    inputs: [{ id: 'task', type: 'md', required: true }, { id: 'revise', type: 'md', required: false, loop: true }],
    outputs: [{ id: 'plan', type: 'md', when: 'always' }] },
  { key: 'reviewer', displayName: 'Review', domain: 'coding', color: 'blue', order: 4, metaVersion: 2, asksQuestions: true,
    verdict: { filename: 'review-cycle{cycle}.json' },
    inputs: [{ id: 'plan', type: 'md', required: true }],
    outputs: [{ id: 'review', type: 'md', when: 'blocking' }, { id: 'pass', type: 'void', when: 'clean' }] },
  { key: 'docsWriter', displayName: 'Docs Writer', description: 'Writes docs.', origin: 'user', domain: 'general', color: 'green', metaVersion: 2, inputs: [{ id: 'plan', type: 'md', required: true }], outputs: [{ id: 'docs', type: 'md', when: 'always', filename: 'docs.md' }] },
];
const SCRIPTS = [{ key: 'shell', metaVersion: 2, displayName: 'Shell', origin: 'builtin', runtime: 'shell', color: 'amber', order: 10, ports: 'config',
  verdict: { filename: 'shell-cycle{cycle}.json' },
  defaultPorts: { inputs: [{ id: 'in', type: 'md', required: false }], outputs: [{ id: 'log', type: 'md', when: 'always', filename: 'shell-cycle{cycle}.md' }] },
  params: [{ id: 'command', type: 'command', label: 'Command', required: true }] },
  { key: 'gitDiff', metaVersion: 2, displayName: 'Git diff', origin: 'builtin', runtime: 'node', color: 'teal', order: 20, file: 'gitDiff.mjs', inputs: [{ id: 'done', type: 'void', required: false }], outputs: [{ id: 'diff', type: 'md', when: 'always', filename: 'diff.md' }] }];
const V2_ROW = { id: 'wf_g', name: 'Graph one', version: 2, domain: 'coding',
  nodes: [{ id: 'n_task', kind: 'task', x: 60, y: 200, config: {} }, { id: 'n_end', kind: 'end', x: 960, y: 200, config: {} }], wires: [] };
const V1_ROW = { id: 'wf_old', name: 'Legacy one', version: 1, domain: 'coding', steps: [[{ id: 's0_0', key: 'planner' }]], feedbacks: [] };

const DEFAULT_ROW = { id: 'wf_default', name: 'Default', version: 2, domain: 'coding',
  nodes: [{ id: 'n_task', kind: 'task', x: 60, y: 200, config: {} }, { id: 'n_end', kind: 'end', x: 960, y: 200, config: {} }], wires: [] };

const DOCS = AGENTS.find((a) => a.key === 'docsWriter');
const GITDIFF = SCRIPTS.find((s) => s.key === 'gitDiff');
const tick = async (n = 1) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0)); };
async function go(w, h) { w.location.hash = h; w.dispatchEvent(new w.Event('hashchange')); for (let i = 0; i < 6; i += 1) await tick(); }

function makeServer({ agentsFail = false, workflows = null, del = null, onboarding = null, workspaces = null, fetchHandler = null } = {}) {
  const rows = workflows || [DEFAULT_ROW, V2_ROW, V1_ROW];
  const deletes = [];
  const importBodies = [];
  const requests = [];
  let agentList = AGENTS;
  let agentsDown = agentsFail;
  let agentFetches = 0;
  const json = (v, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => v });
  const handle = (url, init) => {
    if (fetchHandler) { const r = fetchHandler(url, init); if (r) return r; }
    const method = init.method || 'GET';
    requests.push({ method, url, body: init.body });
    const path = url.split('?')[0];
    if (path.endsWith('/api/agents/docsWriter') && method === 'GET') return json({ meta: DOCS, markdown: '# Docs' });
    if (path.endsWith('/api/agents/docsWriter') && method === 'PUT') return json({ meta: DOCS, markdown: '# Docs', warnings: [], updatedVariants: [] });
    if (path.endsWith('/api/agents/docsWriter') && method === 'DELETE') return json({ ok: true });
    if (path.endsWith('/api/scripts/runtimes')) return json({ error: 'no probe' }, 500);
    if (path.endsWith('/api/scripts/gitDiff/duplicate') && method === 'POST') return json({ meta: { ...GITDIFF, key: 'gitDiffCopy', origin: 'user' } }, 201);
    const sk = path.match(/\/api\/scripts\/([^/]+)(\/.*)?$/);
    if (sk && method === 'GET' && sk[1] !== 'bench') {
      const meta = SCRIPTS.find((x) => x.key === decodeURIComponent(sk[1]));
      if (!meta) return json({ error: 'not found' }, 404);
      if (sk[2] === '/cases') return json({ cases: [], userCases: [], casesWritable: true });
      return json({ meta, source: '// x\n', sourceWin32: '', sourcePath: '/x/' + meta.key, sourceTruncated: false, cases: [], userCases: [], casesWritable: true });
    }
    if (onboarding && path.endsWith('/api/onboarding')) return json(onboarding);
    if (path.endsWith('/api/ask/models')) return json({ default: { model: 'claude-opus-5-5', effort: 'high' }, models: [] });
    if (path.endsWith('/api/ask/threads') && method === 'POST') return json({ thread: { id: 'ask_0000abcd', mode: 'composer', title: null } }, 201);
    if (/\/api\/ask\/threads\/[^/]+\/messages$/.test(path) && method === 'POST') return json({ userMessageId: 'askm_0000aaaa', assistantMessageId: 'askm_0000bbbb' }, 202);
    if (/\/api\/ask\/threads\/[^/]+\/cards\/[^/]+$/.test(path) && method === 'POST') return json({ block: {} });
    if (workspaces && path.endsWith('/api/workspaces')) return json({ workspaces });
    if (path.endsWith('/api/projects')) return json({ projects: [] });
    if (url.includes('/api/workflows/import-json')) {
      const body = JSON.parse(init.body);
      const src = body.workflow;
      const scriptNodes = (src.nodes || []).filter((n) => n.kind === 'script' && n.config && n.config.params && n.config.params.command)
        .map((n) => ({ nodeId: n.id, key: n.key, displayName: 'Shell', runtime: 'shell', params: { command: n.config.params.command } }));
      importBodies.push(body);
      if (body.dryRun) return json({ scriptNodes, warnings: [], requestedName: src.name });
      if (scriptNodes.length && body.acceptScripts !== true) return json({ error: 'this workflow runs commands on this machine', code: 'SCRIPTS_UNCONFIRMED', scriptNodes }, 409);
      const row = { ...src, id: `wf_${String(src.name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, origin: null };
      rows.push(row);
      return json({ workflow: row, renamed: false, requestedName: src.name, warnings: [], scriptNodes }, 201);
    }
    if (method === 'DELETE') {
      deletes.push(url);
      if (del) return json(del.body, del.status);
      const id = decodeURIComponent(url.replace(/^.*\/api\/workflows\//, ''));
      const at = rows.findIndex((w) => w.id === id);
      if (at >= 0) rows.splice(at, 1);
      return json({ ok: true });
    }
    if (url.includes('/api/scripts')) return json({ scripts: SCRIPTS });
    if (url.includes('/api/agents')) {
      agentFetches += 1;
      return agentsDown ? Promise.reject(new Error('down')) : json({ agents: agentList });
    }
    if (url.includes('/api/workflows?archived=1')) return json({ workflows: [] });
    const one = url.match(/\/api\/workflows\/([^?]+)/);
    if (one) {
      const row = rows.find((w) => w.id === decodeURIComponent(one[1]));
      return row ? json(row) : json({ error: 'workflow not found' }, 404);
    }
    if (url.includes('/api/workflows')) return json({ workflows: rows });
    if (url.includes('/api/config')) return json({ config: { steps: {}, customModels: [] }, models: [], efforts: [] });
    return json({ projects: [], runs: [] });
  };
  const seams = {
    __deletes: deletes,
    __rows: rows,
    __importBodies: importBodies,
    __setAgents: (list) => { agentList = list; },
    __failAgents: (v) => { agentsDown = v; },
    __agentFetches: () => agentFetches,
    __resetAgentFetches: () => { agentFetches = 0; },
  };
  return { handle, requests, seams };
}

let server = makeServer();
const downloads = [];
const app = useSharedApp({ before, beforeEach, after }, {
  fetchHandler: (url, init) => server.handle(url, init),
  setup: (window) => {
    window.requestAnimationFrame = globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
    const click = window.HTMLElement.prototype.click;
    window.HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) downloads.push(this.getAttribute('href')); else click.call(this); };
  },
});

async function closeDialogs(w) {
  const open = () => [...w.document.querySelectorAll('[aria-modal="true"]')].filter((m) => !m.closest('.hidden, [hidden]'));
  let left = open();
  for (let i = 0; i < 6 && left.length; i += 1) {
    pressEscape(w);
    if (discardPrompt(w.document)) discardChanges(w.document);
    await tick();
    left = open();
  }
  assert.deepEqual(left.map((m) => m.id || m.className), [], 'the last test left a dialog open');
}

async function resetWorkflowsView(w) {
  await closeDialogs(w);
  if (!w.__gv()) return;
  if (w.location.hash.startsWith('#workflows')) app.go('');
  const doc = w.document;
  w.__gv().c.loadTemplate(null);
  const lib = w.__wfv.library();
  const click = (el) => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  while (doc.getElementById('wfl-close').getAttribute('aria-label') === 'Close search') click(doc.getElementById('wfl-close'));
  for (const top of ['agents', 'scripts', 'workflows']) {
    lib.open(top);
    for (const sel of ['.wfl-main[aria-expanded="true"]', '.wfl-folder[aria-expanded="true"]']) {
      for (const key of [...doc.querySelectorAll(`#wfv-library ${sel}`)].map((el) => el.dataset.focusKey).reverse()) {
        const el = [...doc.querySelectorAll(`#wfv-library ${sel}`)].find((x) => x.dataset.focusKey === key);
        if (el) click(el);
      }
    }
  }
  lib.openFolder(['workflows', '_builtin']);
  lib.openFolder(['workflows', '_yours']);
  lib.setOpen(true);
  click(doc.getElementById('wfc-new'));
  doc.activeElement.blur();
  app.recv({ type: 'scripts-changed' });
}

async function boot({ flags = null, ...opts } = {}) {
  const { window } = app;
  await resetWorkflowsView(window);
  await tick(2);
  server = makeServer(opts);
  await app.fresh(flags ? { flags } : {});
  app.recv({ type: 'projects-changed' });
  await tick(2);
  Object.assign(window, server.seams);
  return { window, requests: server.requests, recv: app.recv };
}

test('importing a workflow with script commands shows them first; Cancel and Close import nothing, Import sends acceptScripts', async () => {
  const { window: win } = await boot();
  await go(win, 'workflows');
  const doc = win.document;
  const tick = async (n = 4) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0)); };
  const withShell = { ...V2_ROW, id: undefined, name: 'Shelly', nodes: [...V2_ROW.nodes, { id: 'n_sh', kind: 'script', key: 'shell', x: 500, y: 300, config: { params: { command: 'rm -rf build && npm test' } } }] };
  const n0 = win.__rows.length;
  const p1 = win.__gvImport(withShell);
  await tick();
  const modal = doc.getElementById('plugin-modal');
  assert.equal(modal.classList.contains('hidden'), false, 'the dialog opened');
  assert.ok(modal.textContent.includes('rm -rf build && npm test'), 'the command is shown in full');
  modal.querySelector('#plugin-modal-actions button').click();
  assert.equal(await p1, false);
  assert.equal(win.__rows.length, n0, 'Cancel imported nothing');
  assert.equal(modal.classList.contains('hidden'), true);
  const pClose = win.__gvImport(withShell);
  await tick();
  doc.getElementById('plugin-modal-close').click();
  assert.equal(await pClose, false);
  assert.equal(win.__rows.length, n0);
  const pEsc = win.__gvImport(withShell);
  await tick();
  doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(await pEsc, false);
  assert.equal(win.__rows.length, n0);
  assert.equal(modal.classList.contains('hidden'), true);
  const p2 = win.__gvImport(withShell);
  await tick();
  [...doc.querySelectorAll('#plugin-modal-actions button')].at(-1).click();
  assert.equal(await p2, true);
  assert.equal(win.__rows.length, n0 + 1);
  assert.equal(win.__importBodies.at(-1).acceptScripts, true, 'the confirmed import carries the confirmation');
  const plain = win.__gvImport({ ...V2_ROW, id: undefined, name: 'Plain' });
  await tick();
  assert.equal(doc.getElementById('plugin-modal').classList.contains('hidden'), true, 'no scripts: no dialog');
  assert.equal(await plain, true);
  assert.equal('acceptScripts' in win.__importBodies.at(-1), false, 'a plain import confirms nothing');
});
