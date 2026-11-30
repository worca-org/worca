import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { cssRules } from './helpers/css-rules.mjs';

const css = readStyleCss();
const part = readFileSync('ui/public/chat/composer-bar.css', 'utf8');
const BAR = '.ask-composer-row[data-bar="compact"]';

test('the part is listed after design.css; card-nesting.css stays last; its banner maps to the chat feature', () => {
  const list = JSON.parse(readFileSync('ui/public/parts.json', 'utf8')).css;
  assert.equal(list.indexOf('chat/composer-bar.css'), list.indexOf('design/design.css') + 1);
  assert.equal(list.at(-1), 'chat/card-nesting.css');
  assert.ok(css.includes('/* ===== Chat: composer bar, compact ===== */'));
});

test('every rule is keyed on the row mark or is one of the three named class rules; tokens only; no left edge', () => {
  const body = part.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const sel of body.split('}').map((r) => r.split('{')[0].trim()).filter((s) => s && !s.startsWith('@'))) {
    assert.ok(sel.includes(BAR) || /^\.ask-(bar-n|scope-dot)(\[hidden\])?$/.test(sel), sel);
  }
  assert.doesNotMatch(body, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|!important/i);
  assert.doesNotMatch(body, /border-left/);
});

test('the tooltip: no box at rest (R10); drawn from data-tip above the button on hover and keyboard focus after .3s; never while a menu of the row is open', () => {
  assert.ok(part.includes(`${BAR} [data-tip]{position:relative;}`), 'every tip and the dot are placed from their button');
  assert.ok(part.includes(`${BAR} [data-tip]::after{content:attr(data-tip);display:none;position:absolute;`));
  // A long tip (a 42-character project) never widens a narrow page: the Chat home scrolls on x too.
  assert.match(part, new RegExp(`${BAR.replace(/[.[\]"]/g, '\\$&')} \\[data-tip\\]::after\\{[^}]*max-width:min\\(320px, calc\\(100vw - 32px\\)\\);overflow:hidden;text-overflow:ellipsis;`));
  assert.ok(part.includes(`${BAR} [data-tip]:is(:hover,:focus-visible)::after{display:block;animation:ask-bar-tip .12s .3s both;}`));
  assert.ok(part.includes('@keyframes ask-bar-tip{from{opacity:0;}}'));
  assert.doesNotMatch(part.replace(/\/\*[\s\S]*?\*\//g, ''), /\[data-tip\][^{]*::after\{[^}]*opacity/, 'a resting tip is display:none, never a laid-out box at opacity 0');
  assert.ok(part.includes(`${BAR}:has([aria-expanded="true"]) [data-tip]::after{display:none;}`));
  assert.ok(part.includes(`.ask-composer:has(> .ask-pop) ${BAR} [data-tip]::after{display:none;}`));
});

test('left group: btn-sm height (28px, R1), icon squares; hidden buttons stay hidden; the dot shows only on a picked project without its name', () => {
  assert.ok(part.includes(`${BAR} > :is(.ask-scope-btn,.ask-pull-btn){min-width:28px;padding:0 8px;gap:6px;}`));
  assert.ok(part.includes(`${BAR} > :is(.ask-scope-btn,.ask-pull-btn).is-bare{width:28px;padding:0;}`));
  assert.ok(part.includes(`${BAR} > [data-ask-scope-btn].is-compact{width:28px;padding:0;}`));
  assert.ok(part.includes(`${BAR} > [data-ask-scope-btn].is-bare > .ask-scope-label{display:none;}`), 'no project: the dashed folder alone');
  // Sets keeps .ask-scope-btn, which chat-shell.css makes shrinkable; squeezed, its count would vanish before any fit
  // tier is raised (the row only overflows once every shrinkable item is at its minimum).
  assert.ok(part.includes(`${BAR} > .ask-sets-btn{flex:none;}`), 'the Sets count never shrinks away');
  assert.ok(part.includes('.ask-scope-dot{display:none;position:absolute;'), 'the dot is hidden at rest');
  assert.ok(part.includes(`.chat-page[data-host="dock"] ${BAR} > [data-ask-scope-btn]{width:28px;padding:0;}`), 'L9: the side chat shows the project as its icon');
  assert.ok(part.includes(`.chat-page[data-host="dock"] ${BAR} > [data-ask-scope-btn] > .ask-scope-label{display:none;}`));
  assert.ok(part.includes(`${BAR} > .ask-scope-btn.is-pinned.is-compact > .ask-scope-dot{display:block;}`));
  assert.ok(part.includes(`.chat-page[data-host="dock"] ${BAR} > [data-ask-scope-btn].is-pinned > .ask-scope-dot{display:block;}`));
  for (const m of part.matchAll(/([^{}]*)\{([^}]*)\}/g)) {
    if (/\.ask-(pull|sets|mcp)-btn/.test(m[1])) assert.doesNotMatch(m[2], /display:|height:/, m[1]);
  }
});

test('the cost never shows in the compact row; the ring shows in the side chat only; the mark is the shared .sm mark at 16px, no tile (R2)', () => {
  assert.ok(part.includes(`${BAR} .ask-meter-cost{display:none;}`));
  assert.ok(part.includes(`.chat-page[data-host="page"] ${BAR} > .ask-meter{display:none;}`));
  assert.ok(part.includes(`.chat-page[data-host="dock"] ${BAR} > .ask-meter{display:flex;}`));
  assert.ok(part.includes(`${BAR} > .ask-model-btn > .mdl-mark.sm{width:16px;height:16px;}`));
  assert.doesNotMatch(part, /mdl-mark[^{]*\{[^}]*(background|border)/, 'no tile: the model menu\'s .sm marks have none either');
});

test('voice: the mic and its arrow are one joined control (no border-left text, R4)', () => {
  assert.ok(part.includes(`${BAR} > .ask-voice{gap:0;margin-left:6px;}`));
  assert.ok(part.includes(`${BAR} > .ask-voice > .ask-voice-mic{border-radius:var(--r-sm) 0 0 var(--r-sm);}`));
  assert.ok(part.includes(`${BAR} > .ask-voice > .ask-voice-caret{width:20px;border-color:var(--line-2);border-width:1px 1px 1px 0;border-radius:0 var(--r-sm) var(--r-sm) 0;background:var(--panel);color:var(--ink-2);}`));
  assert.ok(part.includes(`${BAR} > .ask-voice > .ask-voice-mic.is-on + .ask-voice-caret{border-color:var(--ink);}`));
  assert.ok(part.includes(`${BAR} > .ask-voice > .ask-voice-caret:hover:not(:disabled){background-color:var(--btn-hover);color:var(--ink);}`));
});

test('fit tiers: today\'s width-only hiding is undone for the compact row\'s own controls, never for a hidden one; the gear popup is out of reach', () => {
  const P = `.chat-page ${BAR}`;
  assert.ok(part.includes(`${P} > .ask-voice > .ask-voice-caret:not([hidden]){display:inline-flex;}`));
  assert.ok(part.includes(`${P} > .ask-model-btn > .ask-model-btn-effort:not([hidden]){display:inline;}`));
  assert.ok(part.includes(`${P} > .ask-model-btn > .ask-model-btn-engine:not([hidden]){display:inline;}`));
  assert.ok(part.includes(`${P}[data-fit] > .ask-voice > .ask-voice-caret{display:none;}`));
  assert.ok(part.includes(`${P}[data-fit] > .ask-voice > .ask-voice-mic{border-radius:var(--r-sm);}`), 'tier 1: the mic alone is a whole button');
  assert.ok(part.includes(`${P}[data-fit] > :is(.ask-voice,.ask-send,.ask-stop){margin-left:2px;}`));
  assert.ok(part.includes(`${P}:is([data-fit="4"],[data-fit="5"],[data-fit="6"]) > .ask-model-btn > :is(.mdl-mark,.ask-model-btn-engine){display:none;}`));
  assert.ok(part.includes(`${P}:is([data-fit="5"],[data-fit="6"]) > .ask-model-btn{flex:0 1 auto;min-width:0;}`));
  assert.ok(part.includes(`${P}:is([data-fit="2"],[data-fit="3"],[data-fit="4"],[data-fit="5"],[data-fit="6"]) > .ask-model-btn > .ask-model-btn-effort{display:none;}`));
  assert.ok(part.includes(`${P}:is([data-fit="3"],[data-fit="4"],[data-fit="5"],[data-fit="6"]) > .ask-meter{display:none;}`));
  assert.ok(part.includes(`${P}:is([data-fit="5"],[data-fit="6"]) > .ask-model-btn > .ask-model-btn-label{min-width:0;overflow:hidden;text-overflow:ellipsis;}`));
  // Tier 6, the last rule: Sets (flex:none above) may shrink only once the model name has given all it can, so the
  // row's floor is no wider than before the count was kept whole (impl review 2, M1).
  const sets = `${P}[data-fit="6"] > .ask-sets-btn{flex:0 1 auto;}`;
  assert.ok(part.trimEnd().endsWith(sets), 'the Sets count is the last part to go');
  assert.equal(part.match(/\[data-fit="6"\]\) > |\[data-fit="6"\] > /g).length, 6, 'tier 6 keeps every tier-2..5 rule and adds only Sets');
  assert.ok(part.includes(`${BAR}[data-measure] [data-tip]::after{display:none;}`));
  assert.doesNotMatch(part.replace(/\/\*[\s\S]*?\*\//g, ''), /[^>+]\s(?::is\()?\.ask-(model-btn|voice)-[a-z]+/, 'R5: model and voice parts only through >');
  assert.ok(part.lastIndexOf('[data-fit') > part.lastIndexOf('[data-host="dock"]'), 'the tier block is last: it must win over the side chat\'s ring rule');
});

test('the lent gear\'s Lead and Builders pickers keep their words and efforts in a narrow conversation (R5, Task 7 browser proof)', () => {
  // chat-run-panel.css's @container chat-convo (max-width:520px) and chat-shell.css's phone rules hide every
  // .chat-page .ask-model-btn-engine/-effort, which reaches the gear's popup (composer-settings.mjs) inside the row.
  const rule = `${BAR} .dz-set-pop .dz-model-btn > :is(.ask-model-btn-engine,.ask-model-btn-effort):not([hidden]){display:inline;}`;
  assert.ok(part.includes(rule));
  assert.ok(part.indexOf(rule) < part.indexOf('/* Fit (ask-panel.mjs fitBar)'), 'not a fit-tier rule: it sits above the Fit block');
});

/** The part's rules in file order (test/helpers/css-rules.mjs), one per selector, with their declarations split out. */
function partRules() {
  const out = [];
  for (const r of cssRules(part)) {
    const decls = r.body.split(';').map((d) => d.trim().replace(/\s*:\s*/, ':').replace(/,\s*/g, ', ')).filter(Boolean);
    for (const sel of selectorList(r.sel)) out.push({ sel: sel.replace(/\s*>\s*/g, ' > ').replace(/,\s+/g, ','), decls, media: r.media, order: out.length });
  }
  return out;
}
/** A selector list split at its top-level commas (never inside :is() or :has()). */
function selectorList(head) {
  const out = [''];
  let depth = 0;
  for (const ch of head) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && !depth) out.push('');
    else out[out.length - 1] += ch;
  }
  return out.map((x) => x.trim()).filter(Boolean);
}
/** Class-level specificity: classes, attributes and pseudo-classes; :is, :has and :not count their heaviest argument. */
function weight(sel) {
  let total = 0;
  const rest = sel.replace(/:(?:is|has|not)\(((?:[^()]|\([^()]*\))*)\)/g, (_, args) => {
    total += Math.max(...selectorList(args).map(weight));
    return '';
  });
  return total + (rest.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!:)[\w-]+/g) || []).length;
}
/** The value of `prop` that wins among `rules`: the heaviest selector, then the later one. */
function winner(rules, prop) {
  let won = null;
  for (const r of rules) {
    const value = r.decls.filter((d) => d.startsWith(`${prop}:`)).at(-1)?.slice(prop.length + 1);
    if (value === undefined) continue;
    const w = weight(r.sel);
    if (!won || w > won.w || (w === won.w && r.order > won.order)) won = { w, order: r.order, value };
  }
  return won?.value;
}
const SW = `${BAR} > .ask-guide-sw`;
const has = (rules, wanted) => wanted.filter((d) => !rules.some((r) => r.decls.some((x) => (d instanceof RegExp ? d.test(x) : x === d)))).map(String);

test('R-ux-1: the Refiner switch in the bar never shrinks, has the small button\'s height (40px on a coarse pointer) and the meta label', () => {
  const rules = partRules();
  const own = rules.filter((r) => r.sel.endsWith(SW));
  assert.ok(own.length, `a rule for ${SW}`);
  assert.deepEqual(has(own.filter((r) => !r.media), ['flex:none', /^(min-)?height:28px$/]), []);
  assert.deepEqual(has(own.filter((r) => /pointer\s*:\s*coarse/.test(r.media)), [/^(min-)?height:40px$/]), [], 'coarse pointer');
  const label = rules.filter((r) => r.sel.includes(SW) && r.sel.endsWith('.switch-label'));
  assert.deepEqual(has(label, ['font-size:var(--fs-meta)']), []);
  assert.deepEqual(rules.filter((r) => r.sel.endsWith('.ask-guide-sw') && r.decls.includes('display:none')).map((r) => r.sel), [], 'never folded out of the bar');
  assert.equal(part.match(/@keyframes/g).length, 1, 'no new animation');
});

test('the switch\'s tip is placed on the bar and wraps: shown on hover and keyboard focus with the bar\'s animation, never over an open menu, popover or measure, and with no motion under reduced motion', () => {
  const rules = partRules();
  const span = rules.filter((r) => !r.media && r.sel.includes(BAR) && r.sel.endsWith('.ask-guide-sw-tip'));
  assert.deepEqual(has(span, ['position:static']), [], 'the span, so its box is placed against the bar');
  // The app's switch makes its label the tip's containing block (`:where(label, div, span):has(> .sw-input)
  // {position:relative}` in settings/info-tooltips.css); in the bar the label is static too, so the tip spans the bar.
  assert.deepEqual(has(rules.filter((r) => !r.media && r.sel === SW), ['position:static']), [], 'the switch row is static in the bar');
  // The base tip rule is `[data-tip]{position:relative}`: the span's own rule must win over it.
  assert.equal(winner([...rules.filter((r) => !r.media && r.sel === `${BAR} [data-tip]`), ...span], 'position'), 'static');
  const after = rules.filter((r) => !r.media && r.sel.includes('.ask-guide-sw-tip') && r.sel.endsWith('::after'));
  const base = rules.filter((r) => !r.media && r.sel === `${BAR} [data-tip]::after`);
  const shown = after.filter((r) => r.sel.includes('.ask-guide-sw:is(:hover,:focus-within) > .ask-guide-sw-tip') && r.decls.includes('display:block'));
  assert.ok(shown.length, 'shown on .ask-guide-sw:is(:hover,:focus-within)');
  const atRest = [...base, ...after.filter((r) => !/:hover|:focus|aria-expanded|\.ask-pop|data-measure/.test(r.sel))];
  for (const [prop, want] of [['left', '0'], ['transform', 'none'], ['white-space', 'normal'], ['max-width', 'min(320px, 100%)'], ['display', 'none']]) {
    assert.equal(winner(atRest, prop), want, `at rest, ${prop}`);
  }
  assert.ok(winner([...base, ...after.filter((r) => !/aria-expanded|\.ask-pop|data-measure/.test(r.sel))], 'text-overflow') !== 'ellipsis'
    || winner(atRest, 'overflow') === 'visible', 'the sentence is never cut with an ellipsis');
  assert.match(winner(shown, 'animation') || '', /^ask-bar-tip /);
  for (const [why, mark] of [['an open menu', '[aria-expanded="true"]'], ['a popover', '.ask-pop'], ['a measure', '[data-measure]']]) {
    const hides = rules.filter((r) => !r.media && r.sel.includes(mark) && /(\[data-tip\]|\.ask-guide-sw-tip)::after$/.test(r.sel));
    assert.equal(winner([...shown, ...hides], 'display'), 'none', `hidden during ${why}`);
  }
  const still = rules.filter((r) => /prefers-reduced-motion\s*:\s*reduce/.test(r.media) && r.sel.includes('.ask-guide-sw') && r.sel.endsWith('::after'));
  const duration = [...shown.map((r) => ({ ...r, decls: r.decls.map((d) => d.replace(/^animation:ask-bar-tip (\S+).*/, 'animation-duration:$1')) })), ...still];
  assert.equal(winner(duration, 'animation-duration'), '0s', 'reduced motion');
});
