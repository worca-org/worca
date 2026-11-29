// test/ui-chat-style.test.mjs — worca Chat P1 CSS (ui/public/style.css): the floating Ask mode left no rule behind, the
// P1 section sits at the end of the file, the page fills the content column, the conversation column carries the cap
// tokens, composer popovers anchor to the composer, the reduced-motion blanket covers the page, tokens only.
// ruleBody() is the house helper (first rule written exactly as `selector{…}`; no comments inside rule bodies).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readStyleCss } from '../src/core/read-style-css.mjs';

const css = readStyleCss();
const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
const P1 = '/* ===== Chat P1: shell ===== */';

function ruleBody(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp('(?:^|[\\s,}])' + escaped + '\\s*\\{([^}]*)\\}'));
  return m ? m[1].replace(/\s+/g, ' ') : null;
}

test('the floating Ask mode left no rule behind: no dock, pill, tooltip, sheet, header or resize grip; no launcher keyframes', () => {
  assert.doesNotMatch(bare, /\.ask-(?:dock|pill|tip|sheet|header|resize)\b/);
  assert.doesNotMatch(bare, /@keyframes (?:ask-pill-pop|ask-ring|ask-dot-in)\b/);
});

test('the Chat P1 section is appended once, after the Workflows view block that ended the file at c45cc012', () => {
  const at = css.indexOf(P1);
  assert.ok(at > 0, 'the banner exists');
  assert.equal(css.indexOf(P1, at + 1), -1, 'once');
  assert.ok(at > css.indexOf('.wfc-uthumb-link:focus-visible{'), 'at the end');
});

test('the page fills the content column: .main gives up its gutter and scroll, the section and the page are bounded', () => {
  assert.equal(ruleBody('body.view-chat .main'), 'display:flex;flex-direction:column;overflow:hidden;padding:0;');
  assert.equal(ruleBody('.view[data-view="chat"]'), 'flex:1 1 auto;min-height:0;position:relative;');
  assert.match(ruleBody('.chat-page'), /^position:absolute;inset:0;display:flex;/);
  assert.match(ruleBody('.chat-page'), /--chat-text-max:760px;$/, 'one chat width: the text column');
  assert.doesNotMatch(ruleBody('.chat-page'), /--chat-card-max/);
});

test('the conversation column carries the cap tokens (a 760px text column) for the transcript, the composer box and the jump pill', () => {
  const body = ruleBody('.chat-convo');
  assert.match(body, /position:relative;/);
  assert.match(body, /--ask-col-max:var\(--chat-text-max\);--ask-col-inset:max\(16px,calc\(50% - var\(--ask-col-max\) \/ 2\)\);--ask-box-top:103px;--chat-dock-fade:32px;/);
});

test('home vs thread: home hides the transcript and the dock (and New chat), a thread hides home', () => {
  assert.equal(ruleBody('.chat-page[data-view="thread"] .chat-home'), 'display:none;');
  assert.match(bare, /\.chat-page\[data-view="home"\] \.ask-transcript,\.chat-page\[data-view="home"\] \.chat-dock\{display:none;\}/);
  assert.equal(ruleBody('.chat-page[data-view="home"] .chat-head [data-ask-new-btn]'), 'visibility:hidden;');
  // #731 halved the old 16vh/160px top gap and the redesign halved it again (4vh/40px); that sat the heading too tight
  // under the top bar, so it is back to 10vh, capped at 96px.
  assert.match(ruleBody('.chat-home'), /;padding:clamp\(32px,10vh,96px\) 16px 32px;$/);
});

test('composer popovers ride the composer: upward in the dock, downward on home, never 70% of the composer\'s height', () => {
  assert.equal(ruleBody('.chat-page .ask-composer'), '--ask-box-top:calc(100% - 10px);');
  assert.equal(ruleBody('.chat-page .ask-composer > .ask-pop'), 'max-height:min(420px,calc(100vh - 240px));');
  // The home popover opens downward: its room is the window minus the .chat-home top padding (10vh) and the chrome above.
  assert.equal(ruleBody('.chat-page[data-view="home"] .ask-composer > .ask-pop'), 'bottom:auto;top:calc(100% + 6px);max-height:min(420px,calc(90vh - 230px));');
  assert.equal(ruleBody('.chat-hero-slot .ask-composer'), 'padding:0;--ask-col-inset:0px;', 'home popovers are flush with the box, like the dock\'s');
});

test('the docked composer keeps its room: the jump pill rides the dock, toasts clear it, the head buttons never shrink, phones keep Send in the box', () => {
  assert.match(css, /\n\.chat-dock\{position:absolute;left:0;right:0;bottom:0;pointer-events:none;\}/, 'the base rule (ruleBody would find the home rule\'s " .chat-dock{" first): it floats over the transcript, no z-index');
  assert.equal(ruleBody('.chat-dock > .ask-jump'), 'bottom:100%;');
  assert.equal(ruleBody('body.view-chat .toasts'), 'bottom:calc(136px + env(safe-area-inset-bottom,0px));');
  assert.equal(ruleBody('.chat-head-btn'), 'flex:none;');
  assert.match(css, /@media \(max-width:480px\)\{\n {2}\.chat-page \.ask-meter-cost,\.chat-page \.ask-voice-caret,\.chat-page \.ask-model-btn-effort\{display:none;\}\n\}/);
  // #943: the model button's engine name goes where the effort goes (phones, the squeezed conversation, the extension's
  // sidebar), else the row at 290px scrolls sideways and the scope label is cut to nothing.
  assert.match(css, /@media \(max-width:480px\)\{\s*\.chat-page \.ask-model-btn-engine\{display:none;\}\s*\}/);
  assert.match(css, /@container chat-convo \(max-width:520px\)\{\s*\.chat-page \.ask-model-btn-engine\{display:none;\}\s*\}/);
  assert.equal(ruleBody('.chat-page .ask-composer-row > .ask-scope-btn'), 'flex:0 1 auto;min-width:0;', 'a pinned scope gives way before Send does');
  assert.equal(ruleBody('.chat-page .ask-model-btn'), 'white-space:nowrap;');
  assert.equal(ruleBody('.chat-page .ask-scope-btn > svg'), 'flex:none;', 'the scope caret never squashes to nothing');
  assert.match(css, /@media \(max-width:360px\)\{\n {2}\.chat-page \.ask-composer-row\{gap:4px;\}\n {2}\.chat-page \.ask-composer-row > \.ask-meter\{display:none;\}\n\}/, '320px: the row fits');
});

test('reduced motion: the Chat page blanket replaced the dock blanket, right before the run-shell one', () => {
  assert.match(css, /\n {2}\.chat-page \*\{animation:none !important;\}\n {2}\.run-shell \*\{animation:none !important;\}/);
});

test('the P1 section uses tokens only: no colour literal, no coloured left-edge accent line', () => {
  const start = css.indexOf(P1);
  const next = css.indexOf('/* ===== Chat P', start + P1.length);   // later plans append their own sections
  const sec = css.slice(start, next === -1 ? undefined : next).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(sec, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  for (const m of sec.matchAll(/border-left:([^;}]*)/g)) assert.equal(m[1], '1px solid var(--line)', `border-left:${m[1]}`);
});

test('the Chat row dot rides the rail corner; the logo links show a focus ring', () => {
  assert.equal(ruleBody('.nav-count.nav-dot'), 'width:8px;height:8px;padding:0;border-radius:50%;background:var(--slate);');
  assert.match(ruleBody('.brand a.logo-mark:focus-visible'), /outline:2px solid var\(--ink\)/);
});

test('the composer buttons keep their size, the run panel slot hides, cards measure the transcript, the empty lead row takes no room, the rail dot', () => {
  assert.equal(ruleBody('.chat-page .ask-composer-row > :is(.btn,.ask-meter,.ask-model-btn,.ask-voice,.ask-composer-ext):not(.ask-scope-btn)'), 'flex:none;', 'Send never shrinks out of the box (v2), nor a design\'s Point and gear (they lay over the model name); the scope button is a .btn too and must stay shrinkable');
  assert.equal(ruleBody('.chat-panel[hidden]'), 'display:none;', '.chat-panel{display:flex} would beat [hidden]: an empty bordered slot');
  assert.equal(ruleBody('.chat-convo .ask-transcript'), 'container-type:inline-size;isolation:isolate;scrollbar-gutter:stable both-edges;', '100cqi = the transcript width; the dock clearance lives on the direct-child rule only');
  assert.equal(ruleBody('.chat-convo > .ask-transcript'), 'padding-bottom:var(--chat-dock-fade);margin-bottom:var(--chat-dock-h,120px);scrollbar-width:auto;scrollbar-color:auto;', 'the scrollport ends at the dock\'s top; the fade band overlays its last 32px');
  assert.equal(ruleBody('.chat-convo .ask-msg > :is(.ask-card,.ask-card-stub)'), null, 'no card width rule (#959)');
  assert.equal(ruleBody('.chat-composer-lead:empty'), 'display:none;');
  assert.equal(ruleBody('.sidebar.collapsed .nav-count.nav-dot'), 'top:6px;right:8px;');
});

test('the mockup look (2026-10-10, corners and shadows per the runs redesign): the composer is frosted glass over the dock\'s panel (#959), the run card a white bordered card with no resting shadow, History toggles like the menu', () => {
  // Review C (decided 2026-10-19): the composer shell is the one 12px (--r-lg) corner; the run card a card (--r-card, 8px).
  assert.equal(ruleBody('.chat-page .ask-composer-box'), 'border-color:var(--glass-line);border-radius:var(--r-lg);background:var(--glass);-webkit-backdrop-filter:blur(18px) saturate(1.5);backdrop-filter:blur(18px) saturate(1.5);');
  assert.equal(ruleBody('.chat-hero-slot .ask-composer-box'), 'border-radius:var(--r-lg);');
  assert.equal(ruleBody('.chat-page .ask-composer-box:has(.guide-target)'), '-webkit-backdrop-filter:none;backdrop-filter:none;', 'a Getting started ring escapes the blur\'s stacking context');
  assert.equal(ruleBody('.chat-dock > .ask-composer'), 'pointer-events:none;');
  assert.equal(ruleBody('.chat-dock > .ask-jump,.chat-dock > .ask-composer > *'), 'pointer-events:auto;', 'only the composer\'s own parts take the pointer');
  assert.match(ruleBody('.chat-dock::before'), /^content:"";position:absolute;left:var\(--chat-scrollbar-w\);right:var\(--chat-scrollbar-w\);bottom:0;top:calc\(-1 \* var\(--chat-dock-fade\)\);background:linear-gradient\(/);
  assert.equal(ruleBody('.chat-convo .ask-msg .ask-card'), 'animation:none;', 'the row rises, never the card in it (#959)');
  assert.equal(ruleBody('.ask-card.chat-rc'), 'gap:0;border-radius:var(--r-card);');
  assert.doesNotMatch(css, /--shadow-card\b/, 'the resting card shadow token is gone');
  assert.doesNotMatch(css, /--shadow-glass\b/, 'and so is the composer\'s');
  assert.equal(ruleBody('.chat-head-btn.chat-history-toggle'), 'width:32px;height:32px;border-radius:var(--r-sm);', 'the menu toggle\'s square (.side-toggle)');
  assert.equal(ruleBody('.chat-history-toggle[aria-pressed="true"]'), 'background:var(--field);color:var(--ink);', 'open: the wash marks the state');
  assert.doesNotMatch(bare, /chat-history-toggle-(line|fill)/, 'the panel glyph\'s open/closed parts are gone');
});

test('History: the Chats column\'s host, a push column that turns into an overlay with a scrim below 1100px; the old rows\' rules are gone', () => {
  assert.match(css, /\n\.chat-history\{flex:0 0 264px;width:264px;/, 'the base rule (ruleBody would find the earlier closed-state rule first)');
  assert.equal(ruleBody('.chat-page[data-history="closed"] .chat-history'), 'display:none;');
  assert.match(css, /@media \(max-width:1099px\)\{\n {2}\.chat-history\{position:absolute;top:0;bottom:0;left:0;z-index:6;width:min\(300px,86vw\);/);
  assert.match(css, /\.chat-scrim:not\(\[hidden\]\)\{display:block;position:absolute;inset:0;z-index:5;background:var\(--scrim-soft\);\}/);
  assert.doesNotMatch(bare, /\.ask-pop-threads\b/);
  // #952: the old History rows, search and labelled New chat went with the chatsColumn flag.
  assert.doesNotMatch(bare, /\.(ask-threads-list|ask-thread-(row|pick|dot|col|title|meter|when|fill|topics|match)|chat-history-(head|title|meter|sbox|search|new|body|group|empty)|chat-new-btn)\b/);
  assert.match(ruleBody('.ask-wt-row .ask-thread-trash'), /^flex:none;$/, 'the worktree rows keep their trash');
});

test('the run proposal card takes the text column like every chat card (no width of its own, #959) and its kicker is not monospace (F-27)', () => {
  assert.match(ruleBody('.chat-page'), /--chat-text-max:760px;/);
  assert.equal(ruleBody('.chat-convo .ask-msg > .ask-card.ask-rp'), null);
  for (const sel of ['.ask-rp-kicker', '.ask-rp-from', '.ask-rp-summary']) assert.doesNotMatch(ruleBody(sel), /var\(--mono\)/, sel);
});

test('command cards take the text column like every chat card (#911, #959)', () => {
  assert.equal(ruleBody('.chat-convo .ask-msg > .ask-card.ask-cmd'), null);
});

test('summary rows: one line, a group is one card under a quiet head, the raw command in mono (#911)', () => {
  assert.match(ruleBody('.ask-cmd-sum'), /white-space:nowrap;/);
  assert.match(ruleBody('.ask-cmd-sum.is-raw'), /font-family:var\(--mono\)/);
  assert.match(ruleBody('.ask-cmd-row:hover'), /background:var\(--hover\)/);
  assert.match(ruleBody('.ask-cmd-ghead'), /color:var\(--ink-2\)/);
  assert.match(ruleBody('.ask-cmd-ghead:hover'), /background:var\(--hover\)/);
  assert.match(ruleBody('.ask-cmd-gfail'), /color:var\(--red-ink\)/);
  assert.match(ruleBody('.ask-cmd-gbody > .ask-card.ask-cmd.is-sum + .ask-card.ask-cmd.is-sum'), /border-top:1px solid var\(--line\)/);
  assert.doesNotMatch(bare, /\.ask-cmd\.in-group/, 'no more stacked cards');
  // A lone command is a line like the group head: no card, no dot, muted words.
  assert.match(ruleBody('.ask-card.ask-cmd.is-sum:not(.ask-cmd-gbody > *)'), /border:0;border-radius:0;background:none;/);
  assert.match(ruleBody('.ask-cmd.is-sum:not(.ask-cmd-gbody > *) .ask-cmd-row-btn > .status-dot'), /display:none;/);
  assert.match(ruleBody('.ask-cmd.is-sum:not(.ask-cmd-gbody > *) > .ask-cmd-row'), /color:var\(--ink-2\);font-size:13px;/);
  assert.match(ruleBody('.ask-cmd-outbox .ask-cmd-out'), /max-height:min\(400px,50vh\);/);
  assert.match(ruleBody('.ask-cmd-code'), /font-size:12px;line-height:1\.6;/);
  assert.equal(ruleBody('.chat-convo .ask-msg > .ask-cmd-group'), null, 'a group fills the text column like every card (#959)');
});

test('the dock\'s fade leaves the transcript\'s scrollbar gutter uncovered, so the track is whole to its end', () => {
  const root = css.match(/(?:^|\n):root\{([\s\S]*?)\n\}/)[1];
  const tokenW = root.match(/--scrollbar-w:(\d+)px;/);
  assert.ok(tokenW, ':root declares --scrollbar-w');
  assert.equal(tokenW[1], '10');
  const barW = ruleBody('::-webkit-scrollbar').match(/(?:^|;)width:(\d+)px;/);
  assert.equal(barW[1], tokenW[1], 'the token is the width in shell/scrollbars.css');
  const chatW = ruleBody('.chat-convo').match(/--chat-scrollbar-w:(\d+)px;/);
  assert.equal(chatW?.[1], '14', '.chat-convo declares the Chat transcript\'s gutter');
  const bar = ruleBody('.chat-convo > .ask-transcript::-webkit-scrollbar');
  assert.match(bar, /(?:^|;)width:var\(--chat-scrollbar-w\);/);
  assert.match(bar, /(?:^|;)height:var\(--chat-scrollbar-w\);/);
  const fade = ruleBody('.chat-dock::before');
  assert.match(fade, /(?:^|;)left:var\(--chat-scrollbar-w\);/);
  assert.match(fade, /(?:^|;)right:var\(--chat-scrollbar-w\);/);
  assert.doesNotMatch(fade, /(?:^|;)(?:left|right):0;/, 'the opaque layer never paints over the gutter');
  assert.ok(css.includes('\n.chat-dock{position:absolute;left:0;right:0;bottom:0;pointer-events:none;}'), 'the dock box, and so the composer, did not move');
  const pad = ruleBody('.ask-composer').match(/(?:^|;)padding:(\d+)px (\d+)px/);
  assert.ok(Number(pad[2]) >= Number(chatW[1]), 'no composer part reaches the gutter');
});

test('the Chat transcript draws its own scrollbar: standard properties reset, a 48px minimum thumb, an inset thumb that fills out on hover in a fixed gutter, Firefox keeps the token colours', () => {
  const TR = '.chat-convo > .ask-transcript';
  assert.match(ruleBody(TR), /(?:^|;)scrollbar-width:auto;/, 'either standard property off auto makes Chrome ignore ::-webkit-scrollbar');
  assert.match(ruleBody(TR), /(?:^|;)scrollbar-color:auto;/);
  assert.match(ruleBody('.chat-convo'), /--chat-thumb-min:48px;/);
  const thumb = ruleBody(`${TR}::-webkit-scrollbar-thumb`);
  assert.match(thumb, /(?:^|;)min-height:var\(--chat-thumb-min\);/);
  assert.match(thumb, /padding-box/);
  // Two selectors: Chrome parses :is(:hover,:active) on the thumb but never applies it.
  const hover = ruleBody(`${TR}::-webkit-scrollbar-thumb:hover,${TR}::-webkit-scrollbar-thumb:active`);
  // The inset is on the sides only: a top or bottom border would come out of the 48px.
  const inset = (body) => Number(body.match(/(?:^|;)border-width:0 (\d+)px;/)[1]);
  assert.ok(inset(hover) < inset(thumb), 'the hovered thumb fills out');
  assert.doesNotMatch(hover, /(?:^|;)width:/, 'the gutter never changes');
  assert.match(bare, /@supports not selector\(::-webkit-scrollbar\)\{\s*\.chat-convo > \.ask-transcript\{scrollbar-color:var\(--line-2\) transparent;\}\s*\}/);
  assert.ok(css.includes('html{scrollbar-color:var(--line-2) transparent;scrollbar-width:thin;}'), 'every other scroller stays native');
  assert.equal(ruleBody(`${TR} > *`), 'scrollbar-color:var(--line-2) transparent;', 'scrollbar-color inherits: without this, scrollers inside the transcript lose their native bar');
  assert.match(ruleBody('.dz-chat .ask-transcript'), /scrollbar-width:thin;/);
});

test('a markdown answer never widens the transcript: long tokens wrap, a wide table scrolls in its own box, the transcript is not clipped', () => {
  assert.ok(ruleBody('.ask-md')?.includes('overflow-wrap:break-word;'), 'long inline code, links and words wrap');
  const table = ruleBody('.ask-md table');
  for (const decl of ['display:block;', 'max-width:100%;', 'overflow-x:auto;', 'border-collapse:collapse;']) assert.ok(table.includes(decl), decl);
  for (const m of bare.matchAll(/([^{}]*)\{([^}]*)\}/g)) {
    if (!/\.ask-transcript\b/.test(m[1])) continue;
    assert.doesNotMatch(m[2], /(?:^|;)\s*overflow(?:-x)?:\s*(?:hidden|clip)/, `${m[1].trim()} must not clip a wide child`);
  }
});

test('the transcript\'s scrollport ends at the dock\'s top edge: its track never runs beside the composer', () => {
  const clear = ruleBody('.chat-convo > .ask-transcript');
  assert.match(clear, /(?:^|;)margin-bottom:var\(--chat-dock-h,120px\);/, 'the clearance is a margin, outside the scrollport');
  assert.match(clear, /(?:^|;)padding-bottom:var\(--chat-dock-fade\);/);
  for (const m of bare.matchAll(/([^{}]*)\{([^}]*)\}/g)) {
    if (!/\.ask-transcript\b/.test(m[1])) continue;
    assert.doesNotMatch(m[2], /(?:^|;)padding(?:-bottom)?:[^;]*--chat-dock-h/, `${m[1].trim()} must not pad by the dock height`);
  }
  assert.doesNotMatch(ruleBody('.chat-convo .ask-transcript'), /margin-bottom/, 'a nested Design thread gets no dock-sized gap');
  assert.match(ruleBody('.chat-dock::before'), /top:calc\(-1 \* var\(--chat-dock-fade\)\)/);
  assert.equal(ruleBody('.chat-dock > .ask-jump'), 'bottom:100%;');
});

// ---- the anchor track (chat/chat-anchors.css) -----------------------------------------------------------------------
const anchors = readFileSync(new URL('../ui/public/chat/chat-anchors.css', import.meta.url), 'utf8');
const has = (selector, ...declarations) => {
  const body = ruleBody(selector);
  assert.ok(body !== null, `${selector} has a rule`);
  for (const d of declarations) assert.ok(`;${body.trim()}`.includes(`;${d};`), `${selector} { ${d} } in ${body}`);
};

test('chat anchors use the agreed tokens and no blue, violet, peach or green', () => {
  has('.chat-anchors', 'position:absolute', 'width:20px');
  has('.chat-anchors[hidden]', 'display:none');
  has('.chat-anchors-line', 'width:1px', 'background:var(--line-2)');
  has('.chat-anchors-band', 'width:3px', 'background:var(--ink-3)', 'opacity:.5');
  has('.chat-anchor', 'height:10px', 'opacity:0', 'transition:opacity .12s', 'background:transparent');
  assert.match(anchors, /\.chat-anchors:hover \.chat-anchor,\s*\.chat-anchors:focus-within \.chat-anchor\{opacity:1;\}/);
  has('.chat-anchor::before', 'width:14px', 'height:2px');
  for (const [tone, token] of [['you', '--ink-3'], ['wait', '--amber'], ['fail', '--red'], ['ok', '--ink'], ['other', '--ink-2']]) {
    has(`.chat-anchor[data-tone="${tone}"]::before`, `background:var(${token})`);
  }
  has('.chat-anchor[data-tone="you"]::before', 'width:7px');
  assert.match(anchors, /\.chat-anchor:hover::before,\s*\.chat-anchor:focus-visible::before\{width:20px;\}/);
  assert.ok(anchors.indexOf('.chat-anchor:hover::before') > anchors.indexOf('.chat-anchor[data-tone="you"]::before'), 'hover widens a message mark too');
  assert.doesNotMatch(anchors, /--(?:blue|violet|peach|green)/);
});

test('chat anchors: the card is the .pp-pop chrome, capped at 260px and display:none at rest; the jump ring fades', () => {
  has('.chat-anchor-card', 'display:none', 'width:auto', 'max-width:260px');
  has('.chat-anchor-card.is-open', 'display:flex');
  has('.chat-anchor-name', 'font:600 13px var(--sans)', 'text-overflow:ellipsis', 'overflow:hidden', 'white-space:nowrap');
  has('.chat-anchor-line', 'font:400 12px var(--sans)', 'color:var(--ink-2)');
  const at = css.indexOf('.chat-anchor-card{');
  assert.ok(at > css.indexOf('.pp-pop{'), 'the card rules come after the chrome they narrow');
  has('.chat-convo .ask-msg.chat-anchor-hit', 'box-shadow:0 0 0 2px var(--line-2)', 'animation:chat-anchor-hit 1.2s ease-in forwards');
  assert.match(anchors, /\.chat-convo \.ask-msg \.chat-anchor-hit,\s*\.chat-convo \.ask-msg\.chat-anchor-hit\{/);
  assert.match(anchors, /@keyframes chat-anchor-hit\{from\{box-shadow:0 0 0 2px var\(--line-2\);\}to\{box-shadow:0 0 0 2px transparent;\}\}/);
  assert.ok(css.indexOf('.chat-convo .ask-msg.chat-anchor-hit') > css.indexOf('.chat-convo .ask-msg .ask-card{animation:none;}'), 'the ring plays on a card too');
});

test('chat anchors: gone at 760px and below, still under reduced motion, and kept out of the extension\'s slices', () => {
  assert.match(anchors, /@media \(max-width:760px\)\{\s*\.chat-anchors\{display:none;\}\s*\}/);
  const still = anchors.slice(anchors.indexOf('@media (prefers-reduced-motion:reduce)'));
  assert.match(still, /\.chat-anchor\{transition:none;\}/);
  assert.match(still, /\.chat-anchor-card,\s*\.chat-convo \.ask-msg \.chat-anchor-hit,\s*\.chat-convo \.ask-msg\.chat-anchor-hit\{animation:none;\}/);
  const list = JSON.parse(readFileSync(new URL('../ui/public/parts.json', import.meta.url), 'utf8')).css;
  assert.ok(list.indexOf('chat/chat-anchors.css') > list.indexOf('chat/chat-home.css'), 'after pinpoint, outside the extension\'s marker slice');
  assert.equal(list.indexOf('design/design.css'), list.indexOf('chat/chat-anchors.css') + 1, 'at the end of the block before Design: its header splits no other block');
});

test('chat anchors: the part opens with a section header, so the block before it ends there', () => {
  assert.match(anchors, /^\/\* -{3,} [^\n]*? -{3,} \*\/\n/);
});

test('design-system.md has a Chat anchors entry', () => {
  const doc = readFileSync(new URL('../docs/design-system.md', import.meta.url), 'utf8');
  const at = doc.indexOf('\n### Chat anchors\n');
  assert.ok(at > doc.indexOf('\n### Chat cards\n'));
  const entry = doc.slice(at, doc.indexOf('\n### ', at + 5));
  for (const word of ['ui/public/chat/anchors.mjs', '.chat-anchors', '760px', '.pp-pop', '`[`', '`]`', '--amber', '--red']) assert.ok(entry.includes(word), word);
});
