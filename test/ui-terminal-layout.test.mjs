// test/ui-terminal-layout.test.mjs — the pane coexists with the page and the toasts; no colour literals (#573); and what
// the app hands the tool panel: the openers, the shells' frames, the connection, closed chats, Escape.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { ruleBody as ruleBodyIn, zIndexOf } from './helpers/css-rules.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { checkRows } from './helpers/rows.mjs';
import { pressEscape } from './helpers/popups.mjs';
import { data as modelsData } from './helpers/models-catalogue-fixture.mjs';
import { historyArms, okBudget, KEY, ROW, DETAIL } from './helpers/history-detail-boot.mjs';

const css = readStyleCss();
const TERM_BLOCK = /\.term-pane\{\s*--term-bg:[^}]*\}/;

test('opening the pane moves the toasts left of it, and the page content with them', () => {
  assert.ok(css.includes('body.term-open .app{margin-right:var(--term-w,460px);}'));
  assert.ok(css.includes('body.term-open .toasts{right:calc(var(--term-w,460px) + 20px);}'));
  const pane = css.match(/\.term-pane\{position:fixed;top:0;right:0;bottom:0;width:var\(--term-w,460px\);z-index:([^;]+);/);
  assert.equal(zIndexOf(pane?.[1]), 39);
});

test('the icon strip lives in the run bars; the project title row keeps its terminal opener', () => {
  const html = readIndexHtml();
  assert.equal(html.match(/class="term-opener btn"/g)?.length, 1);
  assert.ok(html.indexOf('class="term-opener', html.indexOf('<h1 class="pd-title"></h1>')) - html.indexOf('<h1 class="pd-title"></h1>') < 400);
  assert.equal(html.match(/<span class="tool-icons" data-tool-icons role="group" aria-label="Tools"><\/span>/g)?.length, 2);
  // Run page restyle 09 (C1): each bar's strip leads its row, before that bar's Run after button.
  for (const after of ['class="btn rd-after"', 'class="btn hd-after"']) {
    const at = html.indexOf(after);
    const strip = html.lastIndexOf('data-tool-icons', at);
    const end = html.lastIndexOf('class="rd-bar-end"', at);
    assert.ok(at > 0 && end > 0 && strip > end, `${after}: the strip comes first in its bar`);
  }
  assert.doesNotMatch(css, /term-handle/);
  assert.doesNotMatch(css, /margin-right:46px/);
});

test('narrow screens (below the 880px slide breakpoint): the panel is a full-width sheet and nothing shifts', () => {
  assert.match(css, /@media \(max-width:879px\)\{[^}]*body\.term-open \.app\{margin-right:0;\}/);
  assert.doesNotMatch(css, /@media \(max-width:760px\)\{ body\.term-open/);
});

test('the Commands list is gone: no rules for it, or for its toggle, remain', () => {
  assert.doesNotMatch(css, /\.term-(blocks?|cmds?|badge|out)\b/);
});

const ruleBody = (selector) => ruleBodyIn(css, selector, { collapse: true });

test('the tool panel\'s lines meet the page\'s: the strip is the top bar\'s height, each first bar the chat head\'s', () => {
  const root = css.match(/:root\{([^}]*)\}/)[1];
  assert.match(root, /--topnav-h:48px;/, 'one height for the top bar, the logo row and the tool strip');
  assert.match(root, /--chat-head-h:52px;/, 'one height for the chat head and the tool panel\'s first bars');
  for (const sel of ['.topnav', '.brand', '.tool-head']) {
    assert.match(ruleBody(sel), /(?:^|;)height:var\(--topnav-h\);/, `${sel}: 48px, border included`);
  }
  const head = ruleBody('.tool-head');
  assert.doesNotMatch(head, /min-height/, 'the strip never grows past the top bar');
  assert.match(head, /align-items:flex-end;/, 'the folder tabs sit on the hairline');
  assert.match(head, /padding:0 8px 0 12px;/);
  assert.match(head, /border-bottom:1px solid var\(--line\);/);
  // +, maximize and hide: 28px like the tabs and on the hairline like them, so their centres meet; the hairline shows
  // through their transparent bottom border (no fill under it on hover or pressed).
  const btn = ruleBody('.tool-head > .btn');
  assert.match(btn, /margin-bottom:-1px;/);
  assert.match(btn, /background-clip:padding-box;/);
  assert.doesNotMatch(ruleBody('.tool-max[aria-pressed="true"]'), /(?:^|;)background:/, 'a background shorthand resets the clip');
  for (const sel of ['.chat-head', '.dz-stage-head']) {
    assert.match(ruleBody(sel), /(?:^|;)height:var\(--chat-head-h\);/, `${sel}: 52px, border included`);
  }
  // Each kind's first bar takes the chat head's height on the chat page only: elsewhere (the run pages' .rd-bar/.hd-bar,
  // the project page) it keeps its content size, so its line never ends a pixel off a run bar's.
  for (const sel of ['.term-context', '.tool-crumbs', '.tool-browser-bar', '.tool-changes-bar']) {
    assert.doesNotMatch(ruleBody(sel), /height|align-content/, `${sel}: content-sized off the chat page`);
  }
  const wraps = ruleBody('body.view-chat :is(.term-context,.tool-crumbs)');
  assert.match(wraps, /(?:^|;)min-height:var\(--chat-head-h\);/, 'the bars that wrap: 52px at least beside a chat');
  assert.match(wraps, /align-content:center;/, 'their lines stay together in the middle');
  assert.match(ruleBody('body.view-chat :is(.tool-browser-bar,.tool-changes-bar)'), /(?:^|;)height:var\(--chat-head-h\);/,
    'the one-row bars: 52px, border included, beside a chat');
  assert.doesNotMatch(css, /(?:^|[},])[ \t]*(?:\.term-context|\.tool-crumbs|\.tool-browser-bar|\.tool-changes-bar)\{[^}]*height/m,
    'no unscoped rule gives a first bar a height');
  for (const sel of ['.tool-head', '.tool-head > .btn', '.term-context', '.tool-crumbs', '.tool-browser-bar', '.tool-changes-bar',
    'body.view-chat :is(.term-context,.tool-crumbs)', 'body.view-chat :is(.tool-browser-bar,.tool-changes-bar)']) {
    assert.doesNotMatch(ruleBody(sel), /\/\*/, `${sel}: no comment inside a rule body`);
  }
});

test('the xterm host has no padding or border: the frame lives on .term-screen, outside what FitAddon measures', () => {
  assert.ok(css.includes('.term-host{flex:1;min-height:0;min-width:0;padding:0;border:0;}'));
  assert.match(css, /\.term-screen\{[^}]*display:flex;flex-direction:column;\}/);
});

test('every one of xterm\'s 16 ANSI colours has a token, and the dark tones of the base eight differ per theme', () => {
  for (const c of ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']) {
    assert.match(css, new RegExp(`--term-ansi-${c}:`), c);
    assert.match(css, new RegExp(`--term-ansi-bright-${c}:`), `bright ${c}`);
  }
  assert.ok(css.includes('--term-ansi-red:light-dark(var(--red-ink-strong),var(--red));'));
});

test('the pane\'s own tab strip is gone; the tool strip hides nothing it needs', () => {
  assert.doesNotMatch(css, /\.term-wt\b/);
  assert.doesNotMatch(css, /\.term-sessions\b/);
  assert.doesNotMatch(css, /\.term-tabs?\b|\.term-tab-|\.term-head\b|\.term-title\b/);
  assert.ok(css.includes('.tool-tabs{'));
});

test('the context is one line that fits a phone: the folder ellipsizes, an empty context takes no room', () => {
  assert.match(css, /\.term-folder\{[^}]*min-width:0;[^}]*text-overflow:ellipsis;white-space:nowrap;\}/);
  assert.ok(css.includes('.term-context:empty{display:none;}'));
  // every colour outside the --term-* token block is a token (the block's own light-dark() pairs are checked below)
  const rules = css.slice(css.indexOf('.term-pane{'), css.indexOf('@media (max-width:879px){ body.term-open')).replace(TERM_BLOCK, '');
  assert.doesNotMatch(rules, /#[0-9a-f]{3,8}\b/i, 'tokens only');
});

test('every .tov class the Overview builds has a rule; the chevron has its reduced-motion block; tokens only', () => {
  const pane = readFileSync(new URL('../ui/public/terminal/terminal-pane.css', import.meta.url), 'utf8');
  const src = readFileSync(new URL('../ui/public/tool-overview.mjs', import.meta.url), 'utf8');
  const classes = new Set(['tov', ...[...src.matchAll(/\btov-[a-z]+(?:-[a-z]+)*/g)].map((m) => m[0])]);
  classes.delete('tov-section');   // the data-tov-section attribute, not a class
  assert.ok(classes.size >= 18, [...classes].join(' '));
  for (const c of classes) assert.match(pane, new RegExp(`\\.${c}(?![a-z-])[^{]*\\{`), `.${c} has a rule`);
  assert.ok(css.includes('.tov{'), 'the part is in the shipped stylesheet');
  assert.match(pane, /@media \(prefers-reduced-motion: reduce\)\{ \.tov-chev\{transition:none\} \}/);
  const rules = [...pane.matchAll(/([^{}]*\.tov[^{}]*)\{([^}]*)\}/g)];
  assert.ok(rules.length > 20);
  for (const [, sel, body] of rules) {
    assert.doesNotMatch(body, /#[0-9a-fA-F]{3,8}\b|(?<![\w-])(white|black)(?![\w-])|rgba?\(|hsla?\(/, `${sel.trim()}: tokens only`);
  }
});

// ── the terminal's theme (#1837): token pairs, no restated theme hex, contrast from the values themselves ─────────
const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');   // the theme tokens' comments hold colour words and ratios too
const hexRe = /#[0-9a-fA-F]{6}\b/g;
const termBlock = css.match(TERM_BLOCK)[0];
/** Splits "a,b" at the top-level comma (an arm may hold var(...) or rgba(...)). */
const splitArms = (v) => { let d = 0; for (let i = 0; i < v.length; i++) { if (v[i] === '(') d++; else if (v[i] === ')') d--; else if (v[i] === ',' && !d) return [v.slice(0, i).trim(), v.slice(i + 1).trim()]; } return null; };
/** The declared value of a custom property in the first rule that sets it (theme block or terminal block). */
const decl = (name) => { const m = bare.match(new RegExp(`(?:^|[;{\\s])${name}:((?:[^;{}()]|\\((?:[^()]|\\([^()]*\\))*\\))*)[;}]`)); return m && m[1].trim(); };
/** A token's colour in one theme: light-dark() picks its arm, var() follows the name; the result is a hex. */
const resolve = (value, theme) => {
  const v = value.trim();
  const ld = v.match(/^light-dark\((.*)\)$/s);
  if (ld) { const arms = splitArms(ld[1]); return resolve(arms[theme === 'light' ? 0 : 1], theme); }
  const ref = v.match(/^var\((--[\w-]+)\)$/);
  if (ref) return resolve(decl(ref[1]), theme);
  assert.match(v, /^#[0-9a-fA-F]{6}$/, `resolves to a hex: ${value}`);
  return v.toUpperCase();
};
const lum = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const ANSI16 = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'].flatMap((c) => [c, `bright-${c}`]);

test('the terminal surface is --field with its own edge, and every --term-* token is a light-dark() pair or a token', () => {
  for (const t of ['bg', 'edge', 'fg', 'dim', 'focus', 'cursor', 'cursor-text', 'selection', 'scroll', 'scroll-hover', ...ANSI16.map((c) => `ansi-${c}`)]) {
    assert.match(termBlock, new RegExp(`--term-${t}:(light-dark\\(|var\\(--)`), `--term-${t}`);
  }
  assert.ok(termBlock.includes('--term-bg:var(--field);'));
  assert.equal(resolve('var(--term-bg)', 'light'), '#F6F6F4');
  assert.equal(resolve('var(--term-bg)', 'dark'), '#0D0D0D');
  assert.deepEqual(['light', 'dark'].map((t) => resolve('var(--term-edge)', t)), ['#E3E3E0', '#2A2A2A']);
  assert.deepEqual(['light', 'dark'].map((t) => resolve('var(--term-selection)', t)), ['#D3E5EE', '#1E3039']);
  assert.deepEqual(['light', 'dark'].map((t) => resolve('var(--term-focus)', t)), ['#5C5C63', '#B4B4B4']);
  assert.match(css, /\.term-screen\{[^}]*background:var\(--term-bg\);color:var\(--term-fg\);\s*border:1px solid var\(--term-edge\);border-radius:var\(--r-ctrl\);/);
  assert.match(css, /\.term-screen:focus-within\{border-color:var\(--term-focus\);/);
});

test('the terminal block restates no hex that a theme token already holds', () => {
  const theme = new Set();
  for (const m of bare.replace(termBlock.replace(/\/\*[\s\S]*?\*\//g, ''), '').matchAll(/(--[\w-]+):([^;{}]*(?:\([^()]*\)[^;{}]*)*);/g)) {
    // the tokens the terminal's colours come from: the surfaces, the inks and the status hues (not every grey another widget uses)
    if (!/^--(panel|field|line|line-2|ink|ink-2|ink-3|(red|green|amber|blue|pink|teal)(-ink|-ink-strong)?)$/.test(m[1])) continue;
    for (const h of m[2].match(hexRe) || []) theme.add(h.toUpperCase());
  }
  for (const h of termBlock.match(hexRe) || []) {
    const defined = [...theme].includes(h.toUpperCase());
    const count = termBlock.split(h).length - 1;
    assert.equal(defined, false, `${h} (x${count}) is a theme token's value: reference the token`);
  }
});

test('all 16 ANSI colours read at 4.5:1 or better on the terminal surface, in both themes (the design\'s claim)', () => {
  for (const theme of ['light', 'dark']) {
    const bg = resolve('var(--term-bg)', theme);
    for (const c of ['fg', 'dim', ...ANSI16.map((n) => `ansi-${n}`)]) {
      const fg = resolve(`var(--term-${c})`, theme);
      assert.ok(ratio(fg, bg) >= 4.5, `--term-${c} ${fg} on ${bg} (${theme}) is ${ratio(fg, bg).toFixed(2)}:1`);
    }
    assert.ok(ratio(resolve('var(--term-fg)', theme), resolve('var(--term-selection)', theme)) >= 4.5, `text on the selection (${theme})`);
    assert.ok(ratio(resolve('var(--term-cursor-text)', theme), resolve('var(--term-cursor)', theme)) >= 4.5, `the character under the cursor (${theme})`);
  }
});

// ── the tool panel and its terminal in the app ─────────────────────────────────────────────────────────────────────
const PK = 'app-0000aaaa';
const PK2 = 'api-0000bbbb';
const json = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const shell = (id, extra = {}) => ({ id, scope: 'project', projectKey: PK, label: id, mode: 'pty', status: 'running', folder: 'ok', commands: 0,
  createdAt: '2026-10-03T10:00:00.000Z', cwd: '/tmp/app', ...extra });
const shells = [];   // what the server lists; the start below adds one
const history = historyArms({ rows: [ROW], detail: DETAIL, budget: okBudget() });
const app = useSharedApp({ before, beforeEach, after }, { fetchHandler: (url, opts) => {
  const path = url.split('?')[0];
  if (path.endsWith('/api/projects')) return json({ projects: [{ key: PK, name: 'app', path: '/tmp/app', exists: true }, { key: PK2, name: 'api', path: '/tmp/api', exists: true }] });
  if (path.endsWith('/api/terminal')) return json({ enabled: true, pty: { available: true, reason: null }, maxSessions: 16, sessions: shells });
  if (path.endsWith(`/api/projects/${PK}/terminal`) && opts.method === 'POST') { const s = shell(`t-${shells.length + 1}`); shells.push(s); return json({ session: s }); }
  if (path.endsWith('/api/models')) return json({ ...modelsData(), providers: ['copilot', 'openai', 'anthropic'], uses: {} });
  return history(url, opts);
} });
const tabs = () => JSON.parse(app.window.localStorage.getItem('worca-cc.tools') || '{"tabs":[]}').tabs;
const drawn = () => [...app.document.querySelectorAll('.tool-panel .tool-tab-text')].map((n) => n.textContent);
const panel = () => app.document.querySelector('body > .tool-panel');
const opener = () => app.document.querySelector('#proj-detail .term-opener');
async function openTerminal() {
  app.go(`projects/${PK}`); await app.settle(8);
  if (panel().hidden) { opener().click(); await app.settle(12); }
}

test('the project page\'s Terminal button opens the panel on a shell in its folder; another project\'s page starts closed; back, it is open again', async () => {
  app.go(`projects/${PK}`); await app.settle(8);
  assert.equal(panel().hidden, true);
  opener().click(); await app.settle(12);
  assert.equal(panel().hidden, false);
  assert.equal(opener().getAttribute('aria-expanded'), 'true');
  assert.deepEqual(tabs().map((t) => [t.kind, t.scope.id, t.state.sessionId]), [['terminal', PK, 't-1']]);
  app.go(`projects/${PK2}`); await app.settle(8);
  assert.equal(panel().hidden, true, 'the panel follows the page');
  app.go(`projects/${PK}`); await app.settle(8);
  assert.equal(panel().hidden, false);
});

test('a term-status frame reaches the terminal tool: a shell started elsewhere gets its tab', async () => {
  await openTerminal();
  const had = drawn().length;
  app.dispatch({ type: 'term-status', snapshot: shell('t-far') }); await app.settle(6);
  assert.equal(drawn().length, had + 1);
});

test('the socket drops: the terminal says it is reconnecting and nothing is written to the closed socket; the next hello clears it', async () => {
  await openTerminal();
  const old = app.wsBox.ws;
  const sent = [];
  old.send = (s) => sent.push(JSON.parse(s));
  old.dispatch('close', { code: 4001 });                     // 4001: reconnect after 50 ms
  assert.match(panel().querySelector('.term-offline')?.textContent || '', /^Reconnecting to the worca server/);
  panel().querySelector('.term-hide').click(); await app.settle(4);
  assert.deepEqual(sent, [], 'the detach is not lost in a closed socket');
  for (let i = 0; i < 200 && app.wsBox.ws === old; i++) await new Promise((r) => setTimeout(r, 5));
  assert.notEqual(app.wsBox.ws, old, 'a new socket');
  app.wsBox.ws.dispatch('open', {});
  app.recv({ type: 'hello', runs: [] });
  await openTerminal();
  assert.equal(panel().querySelector('.term-offline'), null);
});

test('a deleted chat takes its tool tabs along; a cleared history takes every chat\'s', async () => {
  await openTerminal();
  for (const c of ['ask_0000000a', 'ask_0000000b', 'ask_0000000c']) app.dispatch({ type: 'term-status', snapshot: shell(`t-${c}`, { createdBy: `ask:${c}` }) });
  await app.settle(4);
  const chats = () => tabs().filter((t) => t.scope.type === 'chat').map((t) => t.scope.id);
  assert.deepEqual(chats(), ['ask_0000000a', 'ask_0000000b', 'ask_0000000c']);
  app.dispatch({ type: 'ask-history-cleared', threadIds: ['ask_0000000a'] }); await app.settle(4);
  assert.deepEqual(chats(), ['ask_0000000b', 'ask_0000000c']);
  app.dispatch({ type: 'ask-history-cleared' }); await app.settle(4);
  assert.deepEqual(chats(), []);
});

test('a run whose saved run arrives only with a later hello: its tools come with that hello', async () => {
  const runId = app.uid();
  const run = { runId, title: 'Live', projectDir: '/tmp/app', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z' };
  const icon = () => app.document.querySelector('#run-detail .tool-icon[data-tool-kind="terminal"]');
  app.recv({ type: 'hello', runs: [run] });
  app.go(`running/${runId}`); await app.settle(8);
  assert.equal(icon().disabled, true, 'the run is still starting');
  app.recv({ type: 'hello', runs: [{ ...run, pipelineId: `p-${runId}` }] });
  await app.settle(8);
  assert.equal(icon().disabled, false);
});

test('Escape typed in the terminal is the shell\'s on every page whose own Escape closes something', async () => {
  const doc = () => app.document;
  const hash = () => app.window.location.hash;
  // The slide layout, where a run page's own Escape steps back to the list.
  const slide = () => { doc().getElementById('runs-shell').dataset.layout = 'slide'; };
  const stays = async (open, still, gone) => {
    await open(); await app.settle(8);
    assert.ok(still(), 'precondition: the page is open');
    const inside = doc().createElement('button');             // any control in the pane: the Catalogue lets a text field keep its Escape anyway
    doc().querySelector('body > .term-pane').append(inside);
    try {
      pressEscape(app.window, inside); await app.settle(4);
      assert.ok(still(), `Escape in the terminal left the page: ${hash()}`);
    } finally { inside.remove(); }
    pressEscape(app.window); await app.settle(4);
    assert.ok(gone(), `the page's own Escape works: ${hash()}`);
  };
  await checkRows([
    { name: 'the saved run', run: () => stays(async () => { app.go(`history/${KEY}/${ROW.id}`); await app.settle(6); slide(); },
      () => hash() === `#history/${KEY}/${ROW.id}`, () => hash() === '#runs') },
    { name: 'the live run', run: () => stays(async () => {
      const runId = app.uid();
      app.recv({ type: 'hello', runs: [{ runId, title: 'Live', projectDir: '/tmp/app', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z', pipelineId: `p-${runId}` }] });
      app.go(`running/${runId}`); await app.settle(6); slide();
    }, () => /^#running\/r\d+$/.test(hash()), () => hash() === '#runs') },
    { name: 'the project page', run: () => stays(async () => app.go(`projects/${PK}`), () => hash() === `#projects/${PK}`, () => hash() === '#projects') },
    { name: 'the new-workspace page', run: () => stays(async () => app.go('workspace-create'), () => hash() === '#workspace-create', () => hash() === '#new') },
    { name: 'the Catalogue\'s side panel', run: () => stays(async () => {
      app.go('models'); await app.settle(8);
      [...doc().querySelectorAll('#models-list .mdl-row[data-id]')].find((r) => r.dataset.id === 'my-copilot-gpt').dispatchEvent(new app.window.MouseEvent('click', { bubbles: true }));
    }, () => !!doc().querySelector('#model-panel-host .mdl-side'), () => !doc().querySelector('#model-panel-host .mdl-side')) },
  ]);
});
