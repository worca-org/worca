// test/readiness-ui.test.mjs — agent readiness in the real app (ui/public/app.js in jsdom): the chip in the projects
// list, the report popover on the project page (what it says, how it opens, closes and repaints, what its buttons
// write) and the project's Settings card. The chip's own words and the popover's model are in readiness-chip.test.mjs;
// the header chip, the way back from the card and two failed writes are in readiness-project-page.test.mjs.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { installAppDom } from './helpers/app-dom.mjs';
import { checkRows } from './helpers/rows.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);
const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));
const REPORT = readFileSync(new URL('./fixtures/readiness-report-not-ready.json', import.meta.url), 'utf8');
const KEY = 'alpha-00000001';
const SETTINGS = `projects/${KEY}/settings`;
const summary = (r) => ({ level: r.level, failingCount: r.counts.mustFix + r.counts.shouldFix, ...r.counts });
const clone = (o) => JSON.parse(JSON.stringify(o));

/** The fixture report, its checks changed by id and its engines by name. */
function reportWith({ checks = {}, engines = {}, ...top } = {}) {
  const report = Object.assign(JSON.parse(REPORT), top);
  for (const [id, o] of Object.entries(checks)) Object.assign(report.checks.find((c) => c.id === id), o);
  for (const [name, o] of Object.entries(engines)) Object.assign(report.engines[name], o);
  return report;
}
// Codex is used too, so one tool of the popover carries a button (the run engine, Claude Code, never does); one
// failing repository check and one ignored.
const twoTools = () => reportWith({
  checks: { 'deps.lockfile': { status: 'fail', title: 'A lockfile', fix: 'Commit the lockfile.' }, 'commands.lint': { status: 'ignored', title: 'A lint command' } },
  engines: { codex: { used: true, setting: 'used', level: 'ready', detected: true, detectedReason: 'AGENTS.md', reasons: [{ kind: 'setting', text: 'set in Settings' }] } },
});

/** The real app over a small server: `server.report` is the readiness answer, `server.own` the project's own settings. */
async function boot(server) {
  const { window } = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4321/' }));
  const { wsBox } = installAppDom(window);
  window.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  Object.assign(server, { own: server.own || {}, patches: [], reads: [] });
  window.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes(`/api/projects/${KEY}/readiness`)) {
      server.reads.push(u);
      if (server.held) await server.held;
      return ok({ readiness: clone(server.report) });
    }
    if (u.includes(`/api/projects/${KEY}/settings`)) {
      if (opts.method !== 'PATCH') return ok({ own: clone(server.own), effective: {} });
      const body = JSON.parse(opts.body);
      server.patches.push(body);
      if (server.patchFails) return { ok: false, status: 500, json: async () => ({ error: 'disk full' }) };
      for (const [k, v] of Object.entries(body)) { if (v === null) delete server.own[k]; else server.own[k] = v; }
      return ok({ ok: true });
    }
    if (u.includes('/api/projects')) return ok({ projects: [{ name: 'alpha', path: '/p/alpha', exists: true, key: KEY, readiness: summary(server.report) }] });
    if (u.includes('/api/history')) return ok({ pipelines: [], ghAvailable: false });
    return ok({ config: { steps: {}, customModels: [] }, models: [], efforts: [], branches: [], workspaces: [], agents: [], channels: [] });
  };
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator', 'requestAnimationFrame']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
  }
  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  const doc = window.document;
  const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };
  const app = {
    window, doc, settle,
    async go(hash) { window.location.hash = hash; await settle(); },
    async click(node) { node.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); await settle(); },
    async changed() { wsBox.ws.dispatch('message', { data: JSON.stringify({ type: 'readiness-changed', action: KEY }) }); await settle(); },
    chip: () => doc.querySelector('#proj-detail .pd-rd-slot .pl-rd'),
    pop: () => [...doc.querySelectorAll('.readiness-pop')].find((m) => !m.hidden) || null,
    /** The report open on the project page, opened by a click on the header chip when it is closed. */
    async report() { if (!app.pop()) await app.click(app.chip()); return app.pop(); },
    button: (host, words) => [...host.querySelectorAll('button')].find((b) => b.textContent === words),
    card: () => doc.querySelector(`.readiness-settings-card[data-key="${KEY}"]`),
    tool: (label) => [...app.card().querySelectorAll('.rs-row')].find((r) => r.querySelector('.rs-name').textContent === label),
    toasts: () => [...doc.querySelectorAll('#toasts > .toast')],
  };
  await settle();
  return app;
}
const texts = (nodes) => [...nodes].map((n) => n.textContent);

test('the projects list: the chip sits in the title line after the name, and a change repaints it with its count', async () => {
  const server = { report: twoTools() };
  const app = await boot(server);
  await app.go('projects');
  const row = () => app.doc.querySelector(`#projects-list .pl-item[data-key="${KEY}"]`);
  const chip = row().querySelector('.pl-rd');
  assert.ok(chip, 'the list paints the chip with its rows');
  // The title line, not the sync column: that one wraps under the sync bar and hides with it.
  assert.deepEqual([...row().querySelector('.pl-title').children].map((n) => n.className), ['pl-name', 'pl-rd-slot']);
  assert.equal(chip.parentNode.className, 'pl-rd-slot');
  assert.equal(row().querySelector('.pl-title').nextElementSibling.className, 'proj-path', 'the path is under the title line');

  server.report = reportWith({ level: 'partial', counts: { mustFix: 0, shouldFix: 2, passed: 5, applicable: 9 } });
  await app.changed();
  const now = row().querySelector('.pl-rd');
  assert.equal(now.textContent, 'Partly ready2', 'the level of the new report and its open problems');
  assert.equal(now.title, '2 should fix. 5 of 9 checks pass.');
});

test('no fact twice in the popover', async () => {
  const report = reportWith();
  assert.ok(report.engines.claude.reasons.some((r) => r.kind === 'run-engine'), 'the run engine is used');
  const app = await boot({ report });
  await app.go(`projects/${KEY}`);
  const pop = await app.report();
  assert.ok(pop, 'the popover is open');
  assert.equal(pop.querySelector('.rp-hint'), null);
  assert.equal(pop.querySelector('.rp-count'), null);
  assert.equal(pop.querySelectorAll('a[href$="/settings"]').length, 1);
});

test('the popover: level chips are .badge, a failing check leads with .issue-sev, the boxes are .disclosure with icons', async () => {
  // One failing repository check per severity, and one ignored, so every mark is drawn.
  const report = reportWith({ checks: {
    'deps.lockfile': { status: 'fail', fix: 'Commit the lockfile.' },
    'commands.build': { status: 'fail', fix: 'Add a build script.' },
    'commands.lint': { status: 'ignored' },
  } });
  report.checks.push({ id: 'x.blocker', scope: 'repository', status: 'fail', severity: 'blocker', title: 'A blocker', fix: 'Fix it.' });
  const app = await boot({ report });
  await app.go(`projects/${KEY}`);
  assert.ok(app.chip().classList.contains('badge'), 'the header chip is the shared chip');
  const pop = await app.report();
  assert.ok(pop, 'the popover is open');
  const labels = [...pop.querySelectorAll('.rd-lbl')];
  assert.ok(labels.length > 0 && labels.every((l) => l.classList.contains('badge')), 'level labels are .badge');
  const rows = [...pop.querySelectorAll('.rp-chk')];
  assert.equal(rows.length, 3, 'one failing repository check per severity');
  const SEV = { 'Must fix': 'sev-critical', 'Should fix': 'sev-minor', Advice: 'sev-suggestion' };
  for (const row of rows) {
    const sev = row.querySelectorAll('.issue-sev');
    assert.equal(sev.length, 1, 'one severity chip per failing check');
    assert.ok(row.classList.contains(SEV[sev[0].textContent]), `${sev[0].textContent} tints the chip through ${SEV[sev[0].textContent]}`);
  }
  const boxes = [...pop.querySelectorAll('details.rp-more')];
  assert.equal(boxes.length, 2, 'the passed and the ignored box');
  for (const d of boxes) {
    assert.ok(d.classList.contains('disclosure'), 'the box is the shared .disclosure');
    assert.ok(d.querySelector(':scope > summary > .ic.rp-lead > svg'), 'the box leads with an icons.mjs icon');
  }
  assert.ok(boxes[0].querySelector('summary .rp-lead.is-check'), 'the passed box leads with the check icon');
  assert.ok(boxes[1].querySelector('summary .rp-lead.is-none'), 'the ignored box leads with the none icon');
  assert.equal(pop.querySelector('.rp-sevdot, .rp-chev, .rp-tick, .rp-gdot'), null, 'no hand-drawn marks');
});

test('the popover: where it opens, what closes it, what a repaint keeps, and the way to the Settings card', async () => {
  const server = { report: twoTools() };
  const app = await boot(server);
  const { window, doc } = app;
  await app.go(`projects/${KEY}`);
  await checkRows([
    { name: 'it opens below the chip, left edges in line', run: async () => {
      app.chip().getBoundingClientRect = () => ({ left: 300, right: 420, top: 100, bottom: 124, width: 120, height: 24 });
      const pop = await app.report();
      assert.deepEqual([pop.style.left, pop.style.top], ['300px', '130px']);
      assert.deepEqual([...pop.children].map((n) => n.className), ['rp-head', 'rp-body', 'rp-foot'], 'a fixed head, a scrolling body, a fixed foot');
    } },
    { name: 'a repaint while it is open shows the new report and keeps the open box and the scroll', run: async () => {
      const pop = await app.report();
      pop.querySelector('.rp-more').open = true;
      pop.querySelector('.rp-body').scrollTop = 40;
      server.report = twoTools();
      server.report.checks.find((c) => c.id === 'deps.lockfile').title = 'A lockfile, committed';
      await app.changed();
      assert.equal(app.pop(), pop, 'the same popover, still open');
      assert.equal(pop.querySelector('.rp-chk-t').textContent, 'A lockfile, committed');
      assert.deepEqual([...pop.querySelectorAll('.rp-more')].map((d) => d.open), [true, false]);
      assert.equal(pop.querySelector('.rp-body').scrollTop, 40);
    } },
    { name: 'a scroll of the project page closes it: it is fixed, the chip scrolls away', run: async () => {
      await app.report();
      app.chip().closest('#proj-detail > *').dispatchEvent(new window.Event('scroll'));
      assert.equal(app.pop(), null);
    } },
    { name: 'a hash navigation closes it: it lives on <body>, outside every view', run: async () => {
      await app.report();
      await app.go('projects');
      assert.equal(app.pop(), null);
    } },
    { name: 'Settings goes to the card only once the card has filled', run: async () => {
      await app.go(`projects/${KEY}`);
      const pop = await app.report();
      const scrolled = [];
      const scrollIntoView = window.Element.prototype.scrollIntoView;
      window.Element.prototype.scrollIntoView = function () { scrolled.push(this); };
      let release;
      const settings = window.fetch;
      const held = new Promise((r) => { release = r; });
      window.fetch = globalThis.fetch = async (u, o) => { if (String(u).endsWith('/settings') && (o?.method || 'GET') === 'GET') await held; return settings(u, o); };
      try {
        await app.click([...pop.querySelectorAll('.rp-foot a')].find((a) => a.textContent === 'Settings'));
        assert.equal(window.location.hash, `#${SETTINGS}`);
        assert.equal(app.pop(), null, 'the popover closed');
        assert.equal(app.card().querySelector('.rs-row'), null, 'the card has no rows yet');
        assert.ok(!scrolled.includes(app.card()), 'so the page does not move yet');
        release();
        await app.settle();
        assert.ok(app.card().querySelector('.rs-row'), 'the card has filled');
        assert.ok(scrolled.includes(app.card()));
        assert.equal(doc.activeElement, app.card());
      } finally {
        release();
        window.fetch = globalThis.fetch = settings;
        window.Element.prototype.scrollIntoView = scrollIntoView;
      }
    } },
    { name: 'one popover per project, however often its page opens', run: () => {
      assert.equal(doc.querySelectorAll('.readiness-pop').length, 1);
    } },
  ]);
});

test('the popover: its words are text, and its buttons write the project settings', async () => {
  const server = { report: twoTools(), own: { 'readiness.tools': { cursor: 'used', codex: 'used' }, 'readiness.ignore': ['commands.lint', 'gone.check'] } };
  // A report is server data: markup in it must show as words.
  const markup = '<img src=x>';
  Object.assign(server.report.checks.find((c) => c.id === 'deps.lockfile'), { title: `A lockfile ${markup}`, detail: `none ${markup}`, fix: `Commit it ${markup}` });
  Object.assign(server.report.checks.find((c) => c.id === 'git.repo'), { title: `A repository ${markup}`, detail: `found ${markup}` });
  const app = await boot(server);
  await app.go(`projects/${KEY}`);
  const pop = await app.report();
  const tool = (label) => [...pop.querySelectorAll('.rp-tool')].find((r) => r.querySelector('.rp-tool-n').textContent.startsWith(label));
  const patched = async (act) => { server.patches.length = 0; server.reads.length = 0; await act(); return server.patches; };
  await checkRows([
    { name: 'markup in a report is text', run: () => {
      assert.equal(pop.querySelector('img'), null);
      assert.equal(pop.textContent.split(markup).length - 1, 5, 'every one of the five strings is shown as sent');
    } },
    { name: 'the run engine has its reason and no button; another used tool can be marked as not used', run: () => {
      assert.match(tool('Claude Code').textContent, /\(runs use it\)/);
      assert.equal(tool('Claude Code').querySelector('button'), null);
      assert.equal(app.button(tool('OpenAI Codex'), 'Not used here').className, 'btn btn-sm btn-quiet rp-act');
    } },
    { name: 'the tools that are not judged are one plain line', run: () => {
      const line = pop.querySelector('.rp-notjudged');
      assert.equal(line.textContent, 'Not judged: GitHub Copilot, Cursor.');
      assert.equal(line.children.length, 0, 'no link of its own: the foot has the one Settings link');
      assert.deepEqual(texts(pop.querySelectorAll('a')), ['Settings']);
    } },
    { name: 'Ignore and Stop ignoring are small quiet buttons, nothing is a menu item, no copy uses a middle dot', run: () => {
      for (const words of ['Ignore', 'Stop ignoring']) assert.equal(app.button(pop, words).className, 'btn btn-sm btn-quiet rp-ign', words);
      assert.equal(pop.querySelector('[role^="menuitem"]'), null);
      assert.doesNotMatch(pop.textContent, /·/);
    } },
    { name: '"Not used here" changes that tool only, and Undo puts its earlier choice back', run: async () => {
      assert.deepEqual(await patched(() => app.click(app.button(tool('OpenAI Codex'), 'Not used here'))), [{ 'readiness.tools': { cursor: 'used', codex: 'unused' } }]);
      const toast = app.toasts().find((t) => t.textContent.includes('OpenAI Codex marked as not used'));
      assert.ok(toast, 'a toast says so');
      assert.deepEqual(await patched(() => app.click(app.button(toast, 'Undo'))), [{ 'readiness.tools': { cursor: 'used', codex: 'used' } }]);
      assert.equal(server.reads.length, 1, 'and the report is read again');
    } },
    { name: 'Ignore adds the check to the list, keeps the other ids and evaluates again', run: async () => {
      assert.deepEqual(await patched(() => app.click(app.button(pop, 'Ignore'))), [{ 'readiness.ignore': ['commands.lint', 'gone.check', 'deps.lockfile'] }]);
      assert.match(server.reads.at(-1), /\?refresh=1$/);
    } },
    { name: 'Stop ignoring takes the check off the list', run: async () => {
      assert.deepEqual(await patched(() => app.click(app.button(pop, 'Stop ignoring'))), [{ 'readiness.ignore': ['gone.check', 'deps.lockfile'] }]);
      assert.match(server.reads.at(-1), /\?refresh=1$/);
    } },
    { name: 'Recheck evaluates past the server cache and writes nothing', run: async () => {
      assert.deepEqual(await patched(() => app.click(app.button(pop, 'Recheck'))), []);
      assert.deepEqual(server.reads.map((u) => u.replace(/.*\/readiness/, '')), ['?refresh=1']);
    } },
    { name: 'a failed write is an error toast, and the button works again', run: async () => {
      server.patchFails = true;
      await app.click(app.button(tool('OpenAI Codex'), 'Not used here'));
      const toast = app.toasts().find((t) => t.textContent.includes('Could not save. OpenAI Codex is still judged.'));
      assert.ok(toast, 'a toast says so');
      assert.ok(toast.classList.contains('err'), toast.className);
      assert.equal(app.button(tool('OpenAI Codex'), 'Not used here').disabled, false);
    } },
  ]);
});

test('the Settings card: one Detect, Used, Not used control per tool, with what Detect finds and how the tool is judged', async () => {
  const server = { report: twoTools() };
  const app = await boot(server);
  await app.go(SETTINGS);
  const seg = (label) => [...app.tool(label).querySelectorAll('.seg.seg-sm > button')];
  await checkRows([
    { name: 'its title, its View report button and no middle dot in its copy', run: () => {
      assert.equal(app.card().querySelector('h3').textContent, 'Agent readiness');
      assert.equal(app.button(app.card(), 'View report').className, 'btn btn-sm btn-quiet rs-view');
      assert.doesNotMatch(app.card().textContent, /·/);
    } },
    { name: 'the chosen button is pressed and marked on', run: () => {
      for (const [label, chosen] of [['Claude Code', 'Detect'], ['OpenAI Codex', 'Used'], ['Cursor', 'Detect']]) {
        assert.deepEqual(texts(seg(label)), ['Detect', 'Used', 'Not used'], label);
        assert.deepEqual(texts(seg(label).filter((b) => b.getAttribute('aria-pressed') === 'true')), [chosen], label);
        assert.deepEqual(texts(seg(label).filter((b) => b.classList.contains('on'))), [chosen], label);
      }
    } },
    { name: 'the line says what Detect finds and whether the tool is judged; the run engine\'s says only how it is judged', run: () => {
      const line = (label) => app.tool(label).querySelector('.rs-find').textContent;
      assert.deepEqual([line('OpenAI Codex'), line('Cursor'), line('Claude Code')],
        ['Detect finds: AGENTS.md. Judged: Ready.', 'Detect finds nothing. Not judged.', 'Judged: Not ready.']);
    } },
    { name: 'the run engine cannot be set to Not used, and says why', run: () => {
      const off = seg('Claude Code').filter((b) => b.disabled);
      assert.deepEqual([texts(off), off[0]?.title], [['Not used'], 'Runs use this tool']);
      assert.equal(app.tool('Claude Code').querySelector('.rs-note').textContent, 'Runs use this tool, so it is always judged. To stop, change the Run engine setting.');
      assert.ok(seg('OpenAI Codex').every((b) => !b.disabled));
      assert.equal(app.tool('OpenAI Codex').querySelector('.rs-note'), null);
    } },
    { name: 'a choice writes the tool map; Detect takes the tool off it', run: async () => {
      await app.click(app.button(app.tool('Cursor'), 'Used'));
      await app.click(app.button(app.tool('OpenAI Codex'), 'Detect'));
      assert.deepEqual(server.patches, [{ 'readiness.tools': { cursor: 'used' } }, { 'readiness.tools': { cursor: 'used' } }]);
    } },
    { name: 'a readiness change fills the card again', run: async () => {
      server.report.engines.cursor.detectedReason = '.cursor/rules';
      await app.changed();
      assert.equal(app.tool('Cursor').querySelector('.rs-find').textContent, 'Detect finds: .cursor/rules. Not judged.');
    } },
  ]);
});
