// test/ui-css-collisions.test.mjs — /style.css is the part files of ui/public/parts.json joined in that order. When two
// parts give one selector two values for one property, the later file wins on every page and the earlier rule is a lie
// in the source. A shared rule has one home; a feature that wants another look scopes it under its own class.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cssRules } from './helpers/css-rules.mjs';

const PUBLIC = new URL('../ui/public/', import.meta.url);
const parts = JSON.parse(readFileSync(new URL('parts.json', PUBLIC), 'utf8')).css
  .map((file) => ({ file, css: readFileSync(new URL(file, PUBLIC), 'utf8') }));

/** Split at `sep`, but never inside (), [] or a string: `:is(.a,.b)` is one selector, `url(data:;x)` one value. */
function splitTop(text, sep) {
  const out = [''];
  let depth = 0; let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') { out[out.length - 1] += ch + (text[i + 1] ?? ''); i += 1; continue; }
    if (quote) { if (ch === quote) quote = ''; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    else if (ch === sep && depth === 0) { out.push(''); continue; }
    out[out.length - 1] += ch;
  }
  return out.map((s) => s.trim()).filter(Boolean);
}
const squash = (s) => s.replace(/\s+/g, ' ').replace(/\s*([,>+~():;])\s*/g, '$1').trim();

/** Every selector and property that two part files set to different values in the same at-rule context. */
function collisions(files) {
  const seen = new Map();   // context | selector | property -> Map(file -> the value that wins inside that file)
  for (const { file, css } of files) {
    for (const { sel, body, media } of cssRules(css)) {
      for (const one of splitTop(sel, ',')) {
        // A descendant's space stays, so `.a :is(.b)` and `.a:is(.b)` are two selectors.
        const selector = one.replace(/\s+/g, ' ').replace(/ ?([,>+~]) ?/g, '$1');
        for (const decl of splitTop(body, ';')) {
          const at = decl.indexOf(':');
          if (at < 0) continue;
          const prop = decl.slice(0, at).trim();
          const key = `${squash(media)}|${selector}|${prop.startsWith('--') ? prop : prop.toLowerCase()}`;
          if (!seen.has(key)) seen.set(key, new Map());
          seen.get(key).set(file, squash(decl.slice(at + 1)));
        }
      }
    }
  }
  return [...seen].filter(([, byFile]) => new Set(byFile.values()).size > 1)
    .map(([key, byFile]) => `${key} { ${[...byFile].map(([file, value]) => `${file}: ${value}`).join(' | ')} }`);
}

test('the finder: one selector, one property, two values, in two files, in one context', () => {
  const found = (a, b) => collisions([{ file: 'a.css', css: a }, { file: 'b.css', css: b }]);
  assert.deepEqual(found('.x{gap:2px;color:red}', '.y,\n.x{ gap: 8px; color: red }'), ['|.x|gap { a.css: 2px | b.css: 8px }']);
  assert.equal(found('@media (max-width:560px){.x{gap:2px}}', '@media ( max-width: 560px ) { .x { gap:8px } }').length, 1, 'the same query, spaced otherwise');
  assert.equal(found('.p > .x{gap:2px}', '.p>.x{gap:8px}').length, 1, 'the same selector, spaced otherwise');
  assert.equal(found('.y:is(.a,.x){gap:2px}', '.x{gap:8px}').length, 0, 'a comma inside :is() splits nothing');
  assert.equal(found('.x{gap:2px}', '@media (max-width:560px){.x{gap:8px}}').length, 0, 'a responsive override is another context');
  assert.equal(found('.x{gap:2px}', '.p .x{gap:8px}').length, 0, 'a scoped rule is another selector');
  assert.equal(found('.p .x{gap:2px}', '.p.x{gap:8px}').length, 0, 'a descendant is not a compound');
  assert.equal(found('.x{gap: 0 2px}', '.x{gap:0  2px}').length, 0, 'one value, spaced otherwise');
  assert.equal(found('.x{gap:2px}/* .x{gap:8px} */', '.x{color:red}').length, 0, 'a comment is no rule');
});

test('no two part files fight over one property of one selector', () => {
  assert.ok(parts.length > 100 && parts.reduce((n, p) => n + cssRules(p.css).length, 0) > 5000, 'the parts were read');
  assert.deepEqual(collisions(parts), [], 'give the rule one home, or scope the second one under its feature\'s class');
});

test('the rules that were folded into one part kept the look they had', () => {
  const homes = (selector) => parts.flatMap(({ file, css }) => cssRules(css)
    .filter((r) => !r.media && splitTop(r.sel, ',').includes(selector))
    .map((r) => [file, Object.fromEntries(splitTop(r.body, ';').map((d) => [d.slice(0, d.indexOf(':')).trim(), squash(d.slice(d.indexOf(':') + 1))]))]));
  const look = { '.kind-chip': { display: 'inline-flex', 'align-items': 'center', height: '18px', gap: '4px', padding: '0 6px', flex: 'none', border: '0',
    background: 'var(--field)', color: 'var(--ink-2)', 'white-space': 'nowrap', 'vertical-align': 'middle' },
  '.wiz-proj-list': { display: 'flex', 'flex-direction': 'column', gap: '8px', border: '1.5px solid var(--line-2)', 'border-radius': 'var(--r-ctrl)',
    padding: '6px', background: 'var(--field)' },
  '.act-spin': { display: 'inline-block', flex: 'none', width: '9px', height: '9px', 'border-radius': '50%', border: '2px solid currentColor',
    'border-right-color': 'transparent', animation: 'ws-spin .8s linear infinite', 'vertical-align': '-2px' },
  '.hint.warn': { color: 'var(--amber-ink-strong)' },
  '.info-bubble code': { 'font-family': 'var(--mono)', 'font-size': '.92em', background: 'var(--on-ink-code)', 'border-radius': 'var(--r-sm)', padding: '1px 4px' } };
  for (const [selector, rule] of Object.entries(look)) {
    const found = homes(selector);
    assert.equal(found.length, 1, `${selector} has one home: ${found.map(([file]) => file).join(', ')}`);
    assert.deepEqual(found[0][1], rule, selector);
  }
  // The run page's Sessions head and the project's readiness card head are two things with two names.
  assert.deepEqual(homes('.rs-head').map(([file]) => file), ['runs/run-page-sessions.css']);
  // The workspace-home warnings are `hint ws-home-hint warn`: the folded `.hint.warn` decides their colour, and no rule of
  // their own says it a second time. It has two classes, so the one-class `.ws-home-hint` cannot repaint it.
  assert.deepEqual(homes('.ws-home-hint.warn'), []);
  assert.deepEqual(homes('.hint.warn').map(([, rule]) => rule.color), ['var(--amber-ink-strong)']);
});
