// ui/public/setup-assistant/step-harness.mjs — the setup guide's third step, Harness (boards 05, 18, 21, 31, 32).
// The ready harnesses as cards to pick, "Runs start on" once two are picked, the harnesses installed but not ready
// (their reason, the sign-in command, Check again), and the ones not on this machine as chips that open how to add
// them. Which harness is ready, not ready or missing, and every line and command, come from harnessCards
// (answers.mjs); the picks change the answers through ctx.edit. Pure DOM over the guide's context (guide.mjs GuideCtx).
import { markTile } from '../models/brand-marks.mjs';
import { icon } from '../icons.mjs';
import { ROLE_HARNESSES } from '../../../src/shared/model-roles.mjs';
import { harnessCards, harnessName, runHarness } from './answers.mjs';
import { el as make, button as makeButton, badge, commandBox } from './ui.mjs';

const NOT_READY_TITLE = 'Installed, but not ready';
const MISSING_TITLE = 'Not on this machine. Click one to see how to add it.';
const MISSING_BODY = 'Install it, then check again. It will show up as a harness.';
const PANEL_ID = 'sg-missing-panel';

/** The line under a ready card's name: its built-in count, a signed-out Claude Code, or a harness with none. */
function modelsLine(c) {
  if (c.name === 'claude' && c.signedIn === false) return 'No models yet. Sign-in is optional.';
  if (c.builtIn > 0) return c.builtIn === 1 ? '1 model built in' : `${c.builtIn} models built in`;
  return 'Picks its own models';
}

/** The picked set in ROLE_HARNESSES order (any other name after them), so "the first picked" is stable. */
const ordered = (set) => ROLE_HARNESSES.filter((h) => set.includes(h)).concat(set.filter((h) => !ROLE_HARNESSES.includes(h)));

/**
 * Runs start on `h`. A pick that equals what the saved value already means (unset = Claude Code) writes the saved value
 * back, so an untouched or put-back choice sends nothing; null (nothing picked) is the saved value.
 */
function setRun(a, h, savedRun) {
  a.work.runEngine = h == null || h === (savedRun || 'claude') ? savedRun : h;
}

/** Paint Harness's body. Returns the step's nodes as one fragment, so each section sits in the body's own gap. */
export function paintHarness(ctx) {
  const { doc, S } = ctx;
  const el = (tag, cls, text) => make(doc, tag, cls, text);
  const btn = (text, cls, on) => makeButton(doc, text, cls, on);
  const out = doc.createDocumentFragment();
  const picked = S.answers.harness?.picked || [];
  const savedRun = S.saved?.settings?.runEngine ?? null;
  const run = runHarness(S.answers);
  const cards = harnessCards(S.detect, { catalog: S.saved?.catalog || [], picked });

  // ── the ready cards ──
  const toggle = (name) => ctx.edit((a) => {
    const now = a.harness?.picked || [];
    const next = ordered(now.includes(name) ? now.filter((h) => h !== name) : [...now, name]);
    a.harness = { picked: next };
    if (!next.includes(runHarness(a))) setRun(a, next[0] ?? null, savedRun);
  });
  if (cards.ready.length) {
    const grid = el('div', 'sg-tiles');
    for (const c of cards.ready) {
      const on = picked.includes(c.name);
      const b = btn(null, 'sg-tile sg-harness', () => toggle(c.name));
      b.dataset.harness = c.name; b.dataset.value = c.name;   // data-value: the shell's repaint finds the pressed card again
      b.setAttribute('aria-pressed', String(on));
      if (c.notReady && c.line) b.title = c.line;
      const top = el('span', 'sg-tile-top');
      const dot = el('span', 'sg-tile-dot'); dot.setAttribute('aria-hidden', 'true'); dot.append(icon(doc, 'check', 10));
      top.append(markTile(doc, { kind: 'harness', key: c.name, size: 'lg' }), dot);
      const text = el('span', 'sg-tile-text');
      text.append(el('span', 'sg-tile-name', c.label), el('span', 'sg-tile-line', modelsLine(c)));
      const tags = el('span', 'sg-tile-tags');
      tags.append(c.notReady ? badge(doc, 'amber', 'Not ready') : badge(doc, 'green', 'Ready'));
      if (on && c.name === run) tags.append(badge(doc, 'grey', 'Runs start here'));
      b.append(top, text, tags);
      grid.append(b);
    }
    out.append(grid);
  }

  // ── Runs start on: the picked harnesses, once two or more are picked ──
  if (picked.length > 1) {
    const row = el('div', 'sg-run-on');
    const seg = el('div', 'seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Runs start on');
    for (const h of picked) {
      const b = btn(harnessName(h), null, () => { if (h !== run) ctx.edit((a) => setRun(a, h, savedRun)); });
      b.dataset.value = h; b.setAttribute('aria-pressed', String(h === run));
      seg.append(b);
    }
    row.append(el('span', 'sg-run-on-label', 'Runs start on'), seg);
    out.append(row);
  }

  // Check again: the machine check once more (the shell's recheck replaces S.detect and repaints); a failure says why.
  const recheckBtn = (name) => {
    const b = btn(S.claudeChecking ? 'Checking…' : 'Check again', 'btn btn-sm sg-look-act', () => { void checkAgain(ctx, b); });
    b.dataset.value = name; b.disabled = !!S.claudeChecking;
    return b;
  };

  // ── Installed, but not ready ──
  if (cards.notReady.length) {
    const group = el('div', 'sg-look-group');
    group.append(el('h3', 'sg-section-title', NOT_READY_TITLE));
    for (const c of cards.notReady) {
      const card = el('div', 'sg-look-card'); card.dataset.harness = c.name;
      const main = el('div', 'sg-look-main');
      const head = el('div', 'sg-look-head');
      head.append(el('span', 'sg-look-title', c.label), badge(doc, 'amber', 'Not ready'));
      main.append(head, el('p', 'sg-look-body', c.line));
      card.append(markTile(doc, { kind: 'harness', key: c.name }), main);
      if (c.command) card.append(commandBox(doc, c.command));
      card.append(recheckBtn(c.name));
      group.append(card);
    }
    out.append(group);
  }

  // ── Not on this machine: chips; one opens how to add it ──
  if (cards.missing.length) {
    const open = cards.missing.find((m) => m.name === S.harnessHint) || null;
    const group = el('div', 'sg-look-group');
    group.append(el('h3', 'sg-section-title', MISSING_TITLE));
    const list = el('div', 'sg-missing-list');
    for (const m of cards.missing) {
      const b = btn(null, 'sg-missing', () => ctx.set({ harnessHint: open?.name === m.name ? null : m.name }));
      b.dataset.harness = m.name; b.dataset.value = m.name;
      b.setAttribute('aria-expanded', String(open?.name === m.name));
      if (open?.name === m.name) b.setAttribute('aria-controls', PANEL_ID);
      b.append(markTile(doc, { kind: 'harness', key: m.name, size: 'sm' }), el('span', 'sg-missing-name', m.label));
      list.append(b);
    }
    group.append(list);
    if (open) {
      const panel = el('div', 'sg-look-card sg-missing-panel'); panel.id = PANEL_ID; panel.dataset.harness = open.name;
      const main = el('div', 'sg-look-main');
      main.append(el('span', 'sg-look-title', `${open.label} is not installed`), el('p', 'sg-look-body', MISSING_BODY));
      panel.append(markTile(doc, { kind: 'harness', key: open.name }), main);
      if (open.install) panel.append(commandBox(doc, open.install));
      else if (open.text) panel.append(el('span', 'sg-missing-text', open.text));
      panel.append(recheckBtn(open.name));
      group.append(panel);
    }
    out.append(group);
  }
  if (S.harnessCheckLine) out.append(el('p', 'hint err sg-check-line', S.harnessCheckLine));
  return out;
}

/** Check again, from a not-ready card or the install panel: in place, like Welcome's (a repaint would replace the button). */
async function checkAgain(ctx, b) {
  if (ctx.S.claudeChecking) return;
  ctx.set({ harnessCheckLine: '' }, { repaint: false });
  b.closest('.sg-body')?.querySelector('.sg-check-line')?.remove();
  const ok = await ctx.flows.recheck({ button: b });
  if (!ok) ctx.set({ harnessCheckLine: ctx.S.claudeChecked });
}
