// ui/public/setup-assistant/step-welcome.mjs — the setup guide's first step, Welcome (boards 02, 15, 16, 22, 23, 24).
// The explainer (provider, models, harness), what the machine check found, the team item, and the cards for what needs
// a look. Every item's and card's words come from welcomeFindings (answers.mjs); the team item switches the answers
// through teamSwitch. Pure DOM over the guide's context (guide.mjs GuideCtx).
import { markTile, markUrl, modelMark } from '../models/brand-marks.mjs';
import { icon } from '../icons.mjs';
import { welcomeFindings, featuredModels, harnessName, teamSwitch } from './answers.mjs';
import { el as make, button as makeButton, badge, commandBox } from './ui.mjs';

const EXPLAIN_NOTE = 'They mix. A harness has models of its own and can take more from any provider.';
const FAILED_BODY = 'Worca continues without it. Every step still works; nothing is filled in for you.';
const EXPLAIN_HARNESSES = Object.freeze(['claude', 'codex', 'cursor']);
/** Found items with a mark of the icon pack that no brand-marks table names: the pack's own file. */
const PACK_MARKS = Object.freeze({ ollama: 'ollama', gh: 'github' });

/**
 * A small mark tile for a found item or card: the harness's, Anthropic's for the API key, the pack's own file for
 * Ollama and GitHub; null when the pack has none. Decorative: the item's text names it.
 */
function markFor(doc, key, size) {
  if (key.startsWith('harness.')) return markTile(doc, { kind: 'harness', key: key.slice('harness.'.length), size });
  if (key === 'apiKey') return markTile(doc, { kind: 'provider', key: 'anthropic', size });
  if (!Object.hasOwn(PACK_MARKS, key)) return null;
  return packTile(doc, PACK_MARKS[key], size);
}
/** markTile's markup for a pack file it has no table entry for (span.mdl-mark > img, alt empty). */
function packTile(doc, slug, size) {
  const tile = doc.createElement('span');
  tile.className = size === 'md' ? 'mdl-mark' : `mdl-mark ${size}`;
  const img = doc.createElement('img');
  img.setAttribute('src', markUrl(slug)); img.setAttribute('alt', '');
  tile.append(img);
  return tile;
}

/** Paint Welcome's body. Returns the step's nodes as one fragment, so each section sits in the body's own gap. */
export function paintWelcome(ctx) {
  const { doc, S } = ctx;
  const el = (tag, cls, text) => make(doc, tag, cls, text);
  const btn = (text, cls, on) => makeButton(doc, text, cls, on);
  const out = doc.createDocumentFragment();
  const findings = welcomeFindings(S.detect);

  // ── the explainer: Provider → Models → Harness ──
  const explain = el('div', 'sg-explain');
  const cols = el('div', 'sg-explain-cols');
  const column = (name, what, items) => {
    const col = el('div', 'sg-explain-col');
    const head = el('div', 'sg-explain-head');
    head.append(el('span', 'sg-explain-name', name), el('span', 'sg-explain-what', what));
    const list = el('ul', 'sg-explain-list');
    for (const [tile, label] of items) {
      const li = el('li', 'sg-explain-item'); li.append(tile, el('span', null, label));
      list.append(li);
    }
    col.append(head, list);
    return col;
  };
  const arrow = () => { const a = el('span', 'sg-explain-arrow'); a.setAttribute('aria-hidden', 'true'); a.append(icon(doc, 'chevron', 20)); return a; };
  const models = featuredModels(S.saved?.catalog, 'claude', S.saved?.settings?.roleDefaults);
  cols.append(
    column('Provider', 'Where models come from', [
      [markTile(doc, { kind: 'provider', key: 'anthropic' }), 'Anthropic'],
      [markTile(doc, { kind: 'provider', key: 'copilot' }), 'GitHub Copilot'],
      [packTile(doc, 'ollama', 'md'), 'Ollama'],
    ]),
    arrow(),
    column('Models', 'Do the thinking', models.map((m) => [modelMark(doc, m), m.label || m.id])),
    arrow(),
    column('Harness', 'Does the work on your machine', EXPLAIN_HARNESSES.map((h) => [markTile(doc, { kind: 'harness', key: h }), harnessName(h)])),
  );
  explain.append(cols, el('p', 'sg-explain-note', EXPLAIN_NOTE));
  out.append(explain);

  // ── Found on this machine, with the team item ──
  const list = el('ul', 'sg-found');
  for (const f of findings.found) {
    const li = el('li', 'sg-found-item'); li.dataset.key = f.key;
    if (f.title) li.title = f.title;
    const mark = markFor(doc, f.key, 'sm');
    if (mark) li.append(mark);
    li.append(el('span', 'sg-found-name', f.text));
    list.append(li);
  }
  const team = teamItem(ctx, el, btn);
  if (team) list.append(team);
  if (list.children.length) {
    const group = el('div', 'sg-found-group');
    group.append(el('h3', 'sg-section-title', 'Found on this machine'), list);
    out.append(group);
  }

  // ── Couldn't check this machine (no detect answer) ──
  // Each card's button carries its card's key, so the repaint after a check puts the focus back on the one pressed.
  const recheckBtn = (key) => {
    const b = btn(S.claudeChecking ? 'Checking…' : 'Check again', 'btn btn-sm sg-look-act', () => { void checkAgain(ctx, b); });
    b.disabled = !!S.claudeChecking; b.dataset.value = key;
    return b;
  };
  if (findings.failed) out.append(lookCard(doc, el, { key: 'detect', title: 'Couldn’t check this machine', body: FAILED_BODY, optional: false }, recheckBtn('detect')));
  if (S.welcomeCheckLine) out.append(el('p', 'hint err sg-check-line', S.welcomeCheckLine));

  // ── Needs a look ──
  if (findings.look.length) {
    const group = el('div', 'sg-look-group');
    group.append(el('h3', 'sg-section-title', 'Needs a look'));
    for (const c of findings.look) {
      const act = c.action === 'network'
        ? btn('Set up proxy', 'btn btn-sm sg-look-act', () => setUpProxy(ctx))
        : recheckBtn(c.key);
      group.append(lookCard(doc, el, c, act));
    }
    out.append(group);
  }
  return out;
}

/** One card: a mark, the title with its one badge, the body, the command to copy and the action button. */
function lookCard(doc, el, c, act) {
  const card = el('div', 'sg-look-card'); card.dataset.key = c.key;
  card.append(markFor(doc, c.key, 'md') || markTile(doc, { kind: 'glyph', key: 'alert' }));
  const main = el('div', 'sg-look-main');
  const head = el('div', 'sg-look-head');
  head.append(el('span', 'sg-look-title', c.title), c.optional ? badge(doc, 'grey', 'Optional') : badge(doc, 'amber', 'Check'));
  main.append(head, el('p', 'sg-look-body', c.body));
  card.append(main);
  if (c.command) card.append(commandBox(doc, c.command));
  card.append(act);
  return card;
}

/**
 * The team item. On a first start with a team record the shell keeps the answers with it (`on`) and without it
 * (`off`): "Using your team’s setup · Undo" while the team's values are in use, else "Your team shares a setup ·
 * Use it". Other entries never switch; they only report a team setup the check found, or a policy home's.
 */
function teamItem(ctx, el, btn) {
  const { S } = ctx;
  const sets = S.teamSets;   // the shell keeps both sets on a first start with a team record only
  const teamRow = (S.detect?.checks || []).find((c) => c?.id === 'teamSetup');
  const foundLine = teamRow?.state === 'ok' ? String(teamRow.line || '') : '';
  if (sets) {
    const using = (S.answers?.found?.team || []).length > 0 || !(sets.on?.found?.team || []).length;
    const li = el('li', 'sg-found-item sg-team'); li.dataset.key = 'team';
    if (foundLine) li.title = foundLine;
    li.append(el('span', 'sg-team-line', using ? 'Using your team’s setup' : 'Your team shares a setup'),
      btn(using ? 'Undo' : 'Use it', 'link-btn sg-team-switch', () => ctx.edit((a) => { teamSwitch(a, sets.on, sets.off, !using); })));
    return li;
  }
  const homes = S.teamHomes || [];
  const line = foundLine || (homes.length ? `Your team policy recommends a setup (${homes.map((x) => x.home).join(', ')}).` : '');
  if (!line) return null;
  const li = el('li', 'sg-found-item sg-team-info'); li.dataset.key = 'team'; li.title = line;
  li.append(el('span', 'sg-found-name', 'Team setup'), badge(ctx.doc, 'team', 'Team'));
  return li;
}

/** "Set up proxy": Network, with Corporate proxy picked (an edit like any other: a passing Test no longer counts). */
function setUpProxy(ctx) {
  ctx.edit((a) => { a.network.mode = 'proxy'; }, { untest: ctx.S.answers.network.mode !== 'proxy', repaint: false });
  ctx.goTo('network');
}

/** Check again: the machine check once more (the shell's recheck replaces S.detect and repaints); a failure says why. */
async function checkAgain(ctx, b) {
  if (ctx.S.claudeChecking) return;
  // In place, like the button: a repaint would replace the pressed button while it is busy.
  ctx.set({ welcomeCheckLine: '' }, { repaint: false });
  b.closest('.sg-body')?.querySelector('.sg-check-line')?.remove();
  const ok = await ctx.flows.recheck({ button: b });
  if (!ok) ctx.set({ welcomeCheckLine: ctx.S.claudeChecked });
}
