// test/ui-run-tabs-more.test.mjs — the run pages' tab line, the two parts its shared app cannot hold: the plain header's
// CSS, and a link opened before the page's first hello. That hello comes once per page load, so each row of the link's
// test loads the app itself. Every other row is in ui-run-tabs-more-shared.test.mjs, on one app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bootApp, helloRun } from './helpers/run-page-boot.mjs';
import { checkRows } from './helpers/rows.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { cssRules } from './helpers/css-rules.mjs';

// --- the plain header (CSS) ------------------------------------------------

const css = (file) => readFileSync(new URL(`../ui/public/${file}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** The declarations of the rule whose selector list is exactly `selector` (the first one in the file). */
function rule(file, selector) {
  const hit = [...css(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1].trim() === selector);
  assert.ok(hit, `${file}: a rule for ${selector}`);
  return Object.fromEntries(hit[2].split(';').map((d) => d.trim()).filter(Boolean).map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]));
}

test('the run headers have no box and sit on the body\'s edges; .pd-header keeps its box; overflow tabs are hidden', () => {
  for (const [file, selector] of [['runs/running-detail-header.css', '.rd-header'], ['history/detail-header.css', '.hd-header']]) {
    const r = rule(file, selector);
    for (const k of Object.keys(r)) assert.doesNotMatch(k, /^(background|border)/, `${selector}: ${k}`);
    assert.equal(r.padding, '0', selector);
    assert.match(r.margin, /^\d+px 32px 0$/, selector);
  }
  assert.equal(rule('runs/running-detail-header.css', '.rd-header').margin, rule('history/detail-header.css', '.hd-header').margin, 'no jump from live to saved');
  assert.match(rule('runs/running-detail-header.css', '.rd-body').padding, /^0 32px /);
  assert.doesNotMatch(css('history/detail-header.css'), /\.hd-header,\s*\.pd-header/, 'the shared box rule is split');
  const pd = rule('history/detail-header.css', '.pd-header');
  assert.deepEqual([pd.background, pd.border, pd['border-radius'], pd.padding], ['var(--panel)', '1px solid var(--line)', 'var(--r-card)', '20px 24px 18px']);
  assert.equal(rule('runs/running-detail-tab.css', '.tabs > .tab[data-overflow]:not(.active)').display, 'none');
  // The run pages' line never scrolls; the group and feature pages wear .rd-tabs too and never fold, so they keep theirs.
  assert.equal(rule('runs/running-detail-tab.css', '.tabs:is(.rd-tabs,.hd-tabs):not(.gpage-tabs)')['overflow-x'], 'hidden');
});

test('run page restyle 11 (C13): no rule of the assembled CSS hides a tab count at any width; Q&A\'s waiting count is amber', () => {
  const rules = cssRules(readStyleCss());
  const hides = rules.filter((r) => /:is\([^)]*\.(?:rd|hd)-tab-badge|\.(?:rd|hd)-tab-badge(?![\w-])/.test(r.sel)
    && /(?:^|;)\s*(?:display:none|visibility:hidden)/.test(r.body));
  assert.deepEqual(hides.map((r) => `${r.media} ${r.sel}`), [], 'a tab count shows at every width');
  const attn = rules.filter((r) => r.media === '' && r.sel === '.rd-tab-badge.is-attn');
  assert.equal(attn.length, 1, 'one amber count rule');
  assert.match(attn[0].body, /background:var\(--amber-bg\);/);
  assert.match(attn[0].body, /color:var\(--amber-ink-strong\);/, 'the checked 4.5 pair (--amber-ink is 3.90:1 in light)');
});

// --- a link before the hello -------------------------------------------------

const click = (window, node) => node.dispatchEvent(new window.Event('click', { bubbles: true }));
const stateFrame = (over = {}) => ({ type: 'state', runId: 'r1', id: 'p1', status: 'running', steps: [], subAgents: [],
  sessionHosts: { s1: {} }, branch: { source: 'main', feature: 'worca-cc/dark-p1', worktreeDir: '/tmp/wt' }, ...over });
const MEMORY = { changes: [{ executionId: 'x:n_impl:1', nodeId: 'n_impl', agentKey: 'implementer',
  added: [{ scope: 'global', name: 'a' }, { scope: 'global', name: 'b' }], modified: [], deleted: [], rejected: [], failed: [] }], totals: {} };
/** The run page's tab line. */
function page(window) {
  const doc = window.document;
  const active = () => {
    const on = [...doc.querySelectorAll('#run-detail .rd-tabs [role="tab"][aria-selected="true"]')];
    assert.equal(on.length, 1, 'exactly one selected tab');
    return on[0].dataset.sec;
  };
  return { window, doc, btn: (k) => doc.querySelector(`#run-detail .rd-tabs .rd-tab[data-sec="${k}"]`), active };
}

test('Memory: a deep link to …/details/memory before the hello waits for the frame that shows Memory, unless the person picks a tab first', async () => {
  const linked = async () => {
    const ctx = await bootApp();
    ctx.go('running/r1/details/memory');                    // before the hello: the run is not known yet
    await ctx.settle(4);
    helloRun(ctx, { runId: 'r1', pipelineId: 'p1' });
    ctx.dispatch(stateFrame());                             // its session: a rebuild before the memory frame
    await ctx.settle(6);
    const p = page(ctx.window);
    assert.ok(p.btn('sessions'), 'the bar is built, with the session');
    assert.equal(p.btn('memory'), null, 'no memory yet');
    return { ctx, ...p };
  };
  await checkRows([
    { name: 'the memory frame opens Memory', run: async () => {
      const p = await linked();
      p.ctx.dispatch(stateFrame({ memory: MEMORY }));
      await p.ctx.settle(6);
      assert.equal(p.active(), 'memory');
    } },
    { name: 'a link to a key no run page has is dropped at the first build', run: async () => {
      const ctx = await bootApp();
      ctx.go('running/r1/details/nope');
      await ctx.settle(4);
      assert.equal(ctx.window.document.querySelector('#run-detail .rd').dataset.wantTab, 'nope', 'precondition: the link waits for the bar');
      helloRun(ctx, { runId: 'r1', pipelineId: 'p1' });
      ctx.dispatch(stateFrame());
      await ctx.settle(6);
      assert.equal(ctx.window.document.querySelector('#run-detail .rd').dataset.wantTab, undefined);
    } },
    { name: 'a Logs click between the hello and the memory frame: Logs stays open', run: async () => {
      const p = await linked();
      click(p.window, p.btn('logs'));
      await p.ctx.settle(4);
      p.ctx.dispatch(stateFrame({ memory: MEMORY }));
      await p.ctx.settle(6);
      assert.ok(p.btn('memory'));
      assert.equal(p.active(), 'logs');
    } },
    { name: 'a link to a tab the level refuses (Logs at Simple) is dropped at the first build: raising the level, then a rebuild, does not open it', run: async () => {
      const ctx = await bootApp();
      const root = ctx.window.document.documentElement;
      root.dataset.level = 'simple';
      ctx.go('running/r1/details/logs');
      await ctx.settle(4);
      helloRun(ctx, { runId: 'r1', pipelineId: 'p1' });
      ctx.dispatch(stateFrame());
      await ctx.settle(6);
      const p = page(ctx.window);
      assert.equal(p.active(), 'overview', 'precondition: Logs was refused');
      assert.equal(ctx.window.document.querySelector('#run-detail .rd').dataset.wantTab, undefined);
      root.dataset.level = 'advanced';
      ctx.window.dispatchEvent(new ctx.window.Event('worca:level'));
      await ctx.settle(4);
      ctx.dispatch(stateFrame({ memory: MEMORY }));       // a rebuild, with Logs now allowed
      await ctx.settle(6);
      assert.ok(p.btn('memory'), 'the bar was rebuilt');
      assert.equal(p.active(), 'overview');
    } },
    { name: 'the kept link opens Memory while a run-card control on Overview has the focus: the focus goes to the open tab, never <body>', run: async () => {
      const p = await linked();
      assert.equal(p.active(), 'overview', 'precondition: Overview is open');
      const btn = [...p.doc.querySelectorAll('#run-detail .rd-sec[data-sec="overview"] .rd-glance button')].find((b) => !b.disabled);
      btn.focus();
      assert.equal(p.doc.activeElement, btn, 'precondition: a run-card control has the focus');
      p.ctx.dispatch(stateFrame({ memory: MEMORY }));
      await p.ctx.settle(6);
      assert.equal(p.active(), 'memory');
      assert.equal(p.doc.activeElement, p.btn('memory'));
    } },
  ]);
});
