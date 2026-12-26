import { markTile } from '../models/brand-marks.mjs';
import { icon } from '../icons.mjs';
import { ROLE_HARNESSES } from '../../../src/shared/model-roles.mjs';
import { harnessCards, harnessName, runHarness } from './answers.mjs';
import { el as make, button as makeButton, checkAgain, commandBox } from './ui.mjs';

const FIX_LINE = 'Run the command in a terminal, then check again.';
const MISSING_TITLE = 'Not on this machine';
const MISSING_LINE = 'Install it, then check again. It will show up as a harness.';
const FIX_ID = 'sg-fix-panel';
const MISSING_ID = 'sg-missing-panel';

function modelsLine(c) {
  if (c.name === 'claude' && c.signedIn === false) return 'No models yet. Sign-in is optional.';
  if (c.builtIn > 0) return c.builtIn === 1 ? '1 model built in' : `${c.builtIn} models built in`;
  return 'Picks its own models';
}

const ordered = (set) => ROLE_HARNESSES.filter((h) => set.includes(h)).concat(set.filter((h) => !ROLE_HARNESSES.includes(h)));

function setRun(a, h, savedRun) {
  a.work.runEngine = h == null || h === (savedRun || 'claude') ? savedRun : h;
}

export function paintHarness(ctx) {
  const { doc, S } = ctx;
  const el = (tag, cls, text) => make(doc, tag, cls, text);
  const btn = (text, cls, on) => makeButton(doc, text, cls, on);
  const out = doc.createDocumentFragment();
  const picked = S.answers.harness?.picked || [];
  const savedRun = S.saved?.settings?.runEngine ?? null;
  const run = runHarness(S.answers);
  const cards = harnessCards(S.detect, { catalog: S.saved?.catalog || [], picked });
  const broken = [...cards.ready.filter((c) => c.notReady), ...cards.notReady];
  const fixing = !!S.harnessFix && broken.length > 0;

  const toggle = (name) => ctx.edit((a) => {
    const now = a.harness?.picked || [];
    const next = ordered(now.includes(name) ? now.filter((h) => h !== name) : [...now, name]);
    a.harness = { picked: next };
    if (!next.includes(runHarness(a))) setRun(a, next[0] ?? null, savedRun);
  });

  const card = (c, pickable) => {
    const on = picked.includes(c.name);
    const start = on && c.name === run;
    const box = el('div', 'sg-hc'); box.dataset.harness = c.name;
    if (start) box.dataset.start = '';
    if (pickable && !on) box.dataset.off = '';
    const top = pickable ? btn(null, 'sg-tile sg-harness', () => toggle(c.name)) : el('div', 'sg-hc-top');
    if (pickable) { top.dataset.harness = c.name; top.dataset.value = c.name; top.setAttribute('aria-pressed', String(on)); }
    const text = el('span', 'sg-tile-text');
    text.append(el('span', 'sg-tile-name', c.label), el('span', 'sg-tile-line', modelsLine({ builtIn: 0, ...c })));
    top.append(markTile(doc, { kind: 'harness', key: c.name, size: 'lg' }), text);
    if (pickable) {
      const dot = el('span', 'sg-tile-dot'); dot.setAttribute('aria-hidden', 'true'); dot.append(icon(doc, 'check', 10));
      top.append(dot);
    }
    const strip = el('div', 'sg-hc-state');
    const ready = pickable && !c.notReady;
    const state = el('span', 'sg-dot', ready ? 'Ready' : 'Not ready'); state.dataset.state = ready ? 'ready' : 'not-ready';
    if (c.line) state.title = c.line;
    strip.append(state);
    if (start) strip.append(el('span', 'sg-start', 'Runs start here'));
    else if (pickable && on) {
      const b = btn('Start runs here', 'btn btn-sm sg-run-here', () => ctx.edit((a) => setRun(a, c.name, savedRun)));
      b.dataset.value = c.name; b.setAttribute('aria-label', `Start runs on ${c.label}`);
      strip.append(b);
    } else if (ready) strip.append(el('span', 'sg-not-used', 'Not used'));
    if (!ready) {
      const b = btn(fixing ? 'Hide' : 'How to fix', 'btn btn-sm sg-fix', () => ctx.set({ harnessFix: !fixing }));
      b.dataset.value = c.name; b.setAttribute('aria-expanded', String(fixing));
      if (fixing) b.setAttribute('aria-controls', FIX_ID);
      b.setAttribute('aria-label', fixing ? `Hide how to get ${c.label} ready` : `How to get ${c.label} ready`);
      strip.append(b);
    }
    box.append(top, strip);
    return box;
  };
  const grid = el('div', 'sg-hcs');
  grid.append(...cards.ready.map((c) => card(c, true)), ...cards.notReady.map((c) => card(c, false)));
  if (grid.children.length) out.append(grid);

  const strip = (line, value) => {
    const s = el('div', 'sg-strip');
    const b = btn(S.claudeChecking ? 'Checking…' : 'Check again', 'btn btn-sm sg-look-act', () => { void checkAgain(ctx, b, 'harnessCheckLine'); });
    b.dataset.value = value; b.disabled = !!S.claudeChecking;
    s.append(el('span', 'sg-strip-line', line), b);
    return s;
  };
  const row = (c, line, tail) => {
    const r = el('div', 'sg-line'); r.dataset.harness = c.name;
    const text = el('div', 'sg-line-text');
    text.append(el('span', 'sg-line-name', c.label));
    if (line) text.append(el('span', 'sg-line-sub', line));
    r.append(markTile(doc, { kind: 'harness', key: c.name, size: 'lg' }), text);
    if (tail) r.append(tail);
    return r;
  };

  if (fixing) {
    const list = el('div', 'sg-list sg-fix-panel'); list.id = FIX_ID;
    for (const c of broken) list.append(row(c, c.line, c.command ? commandBox(doc, c.command) : null));
    list.append(strip(FIX_LINE, 'fix'));
    out.append(list);
  }

  if (cards.missing.length) {
    const open = !!S.harnessMissing;
    const list = el('div', 'sg-list sg-missing-panel');
    const head = btn(null, 'sg-list-head sg-missing', () => ctx.set({ harnessMissing: !open }));
    head.setAttribute('aria-expanded', String(open));
    if (open) head.setAttribute('aria-controls', MISSING_ID);
    const text = el('span', 'sg-line-text');
    text.append(el('span', 'sg-line-name', MISSING_TITLE));
    if (!open) {
      const stack = el('span', 'sg-stack');
      stack.append(...cards.missing.slice(0, 3).map((m) => markTile(doc, { kind: 'harness', key: m.name })));
      text.append(el('span', 'sg-line-sub', cards.missing.map((m) => m.label).join(', ')));
      head.append(stack, text, el('span', 'sg-line-side', 'How to add'));
    } else head.append(text);
    head.append(icon(doc, open ? 'chevron-up' : 'chevron-down', 16, 'ic sg-chev'));
    list.append(head);
    if (open) {
      const rows = el('div', 'sg-missing-rows'); rows.id = MISSING_ID;
      for (const m of cards.missing) rows.append(row(m, '', m.install ? commandBox(doc, m.install) : m.text ? el('span', 'sg-line-side sg-missing-text', m.text) : null));
      rows.append(strip(MISSING_LINE, 'missing'));
      list.append(rows);
    }
    out.append(list);
  }
  if (S.harnessCheckLine) out.append(el('p', 'hint err sg-check-line', S.harnessCheckLine));
  return out;
}

export function runHarnessTag(ctx) {
  const { doc, S } = ctx;
  const run = runHarness(S.answers);
  const box = make(doc, 'div', 'sg-run-tag'); box.dataset.harness = run;
  box.append(markTile(doc, { kind: 'harness', key: run, size: 'sm' }), make(doc, 'span', 'sg-run-name', harnessName(run)));
  if ((S.answers.harness?.picked || []).length > 1) {
    const b = makeButton(doc, 'Change', 'btn btn-sm sg-run-change', () => ctx.goTo('harness'));
    b.setAttribute('aria-label', 'Change the harness runs start on');
    box.append(b);
  }
  return box;
}
