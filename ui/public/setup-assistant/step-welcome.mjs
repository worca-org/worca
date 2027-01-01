import { markTile, markUrl } from '../models/brand-marks.mjs';
import { inlineParts } from '../engine-setup.mjs';
import { infoTip } from '../bridge-view.mjs';
import { welcomeFindings, teamSwitch } from './answers.mjs';
import { el as make, button as makeButton, badge, checkAgain, commandBox } from './ui.mjs';

const FAILED_BODY = 'Worca continues without it. Every step still works; nothing is filled in for you.';
const PACK_MARKS = Object.freeze({ ollama: 'ollama', gh: 'github' });
const GLYPH_MARKS = Object.freeze({ git: 'git', docker: 'cube', e2b: 'cloud', proxyEnv: 'globe', wsl: 'folder' });
const FOUND_GROUPS = Object.freeze([
  { id: 'harness', title: 'Harnesses', line: 'Do the coding work', tip: 'A harness is the coding tool that does the work, like Claude Code or Codex. You choose which ones Worca uses next.' },
  { id: 'provider', title: 'Model providers', line: 'Give the harnesses models', tip: 'A provider gives a harness its models: a subscription, an API key or a local server. You add them on Models.' },
  { id: 'tool', title: 'Tools', line: 'Used by your runs', tip: '' },
]);

function markFor(doc, key, size) {
  if (key.startsWith('harness.')) return markTile(doc, { kind: 'harness', key: key.slice('harness.'.length), size });
  if (key === 'apiKey') return markTile(doc, { kind: 'provider', key: 'anthropic', size });
  if (Object.hasOwn(GLYPH_MARKS, key)) return markTile(doc, { kind: 'glyph', key: GLYPH_MARKS[key], size });
  if (key.startsWith('timeout.') && size === 'sm') return markTile(doc, { kind: 'glyph', key: 'alert', size });
  if (!Object.hasOwn(PACK_MARKS, key)) return null;
  return packTile(doc, PACK_MARKS[key], size);
}
function packTile(doc, slug, size) {
  const tile = doc.createElement('span');
  tile.className = size === 'md' ? 'mdl-mark' : `mdl-mark ${size}`;
  const img = doc.createElement('img');
  img.setAttribute('src', markUrl(slug)); img.setAttribute('alt', '');
  tile.append(img);
  return tile;
}

export function paintWelcome(ctx) {
  const { doc, S } = ctx;
  const el = (tag, cls, text) => make(doc, tag, cls, text);
  const btn = (text, cls, on) => makeButton(doc, text, cls, on);
  const out = doc.createDocumentFragment();
  const findings = welcomeFindings(S.detect);

  const panel = el('div', 'sg-found-panel');
  if (S.yourName?.shown) {
    const row = el('div', 'sg-found-row'); row.dataset.group = 'name';
    const head = el('div', 'sg-found-head');
    const title = el('h3', 'sg-tile-name', 'Your name'); title.id = 'sg-name-title';
    const line = el('span', 'sg-tile-line', 'What Worca calls you'); line.id = 'sg-name-line';
    const titleRow = el('div', 'sg-found-name-row'); titleRow.append(title);
    head.append(titleRow, line);
    const field = el('div', 'sg-name-field');
    const input = doc.createElement('input');
    input.className = 'input'; input.type = 'text'; input.autocomplete = 'off'; input.spellcheck = false;
    input.value = S.yourName.value;
    input.dataset.saField = 'yourName';
    input.setAttribute('aria-labelledby', title.id); input.setAttribute('aria-describedby', line.id);
    input.addEventListener('input', () => { S.yourName.value = input.value; S.yourName.touched = true; });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.repeat) return;
      e.preventDefault();
      ctx.flows.start();
    });
    field.append(input);
    row.append(head, field);
    panel.append(row);
  }
  for (const g of FOUND_GROUPS) {
    const items = findings.found.filter((f) => f.group === g.id);
    const team = g.id === 'tool' ? teamItem(ctx, el, btn) : null;
    if (!items.length && !team) continue;
    const row = el('div', 'sg-found-row'); row.dataset.group = g.id;
    const head = el('div', 'sg-found-head');
    const name = el('div', 'sg-found-name-row');
    name.append(el('h3', 'sg-tile-name', g.title));
    if (g.tip) name.append(infoTip(doc, g.title, g.tip));
    head.append(name, el('span', 'sg-tile-line', g.line));
    const list = el('ul', 'sg-found');
    for (const f of items) {
      const li = el('li', 'sg-found-item'); li.dataset.key = f.key;
      if (f.title) li.title = f.title;
      const mark = markFor(doc, f.key, 'sm');
      if (mark) li.append(mark);
      li.append(el('span', 'sg-found-name', f.text));
      list.append(li);
    }
    if (team) list.append(team);
    row.append(head, list);
    panel.append(row);
  }
  if (panel.children.length) {
    const group = el('div', 'sg-found-group');
    group.append(el('h3', 'sg-section-title', 'Found on this machine'), panel);
    out.append(group);
  }

  const recheckBtn = (key) => {
    const b = btn(S.claudeChecking ? 'Checking…' : 'Check again', 'btn btn-sm sg-look-act', () => { void checkAgain(ctx, b, 'welcomeCheckLine'); });
    b.disabled = !!S.claudeChecking; b.dataset.value = key;
    return b;
  };
  if (findings.failed) {
    const list = el('div', 'sg-list');
    list.append(lookRow(doc, el, { key: 'detect', title: 'Couldn’t check this machine', body: FAILED_BODY, optional: false }, recheckBtn('detect')));
    out.append(list);
  }
  if (S.welcomeCheckLine) out.append(el('p', 'hint err sg-check-line', S.welcomeCheckLine));

  if (findings.look.length) {
    const group = el('div', 'sg-look-group');
    const rows = el('div', 'sg-list');
    group.append(el('h3', 'sg-section-title', 'Needs a look'), rows);
    for (const c of findings.look) {
      const act = c.action === 'network'
        ? btn('Set up proxy', 'btn btn-sm sg-look-act', () => setUpProxy(ctx))
        : c.state?.restart ? null : recheckBtn(c.key);
      rows.append(lookRow(doc, el, c, act));
    }
    out.append(group);
  }
  return out;
}

function inlineInto(doc, el, parent, text) {
  for (const p of inlineParts(text)) parent.append(p.code !== undefined ? el('code', null, p.code) : p.text !== undefined ? doc.createTextNode(p.text) : p.link);
  return parent;
}

function lookRow(doc, el, c, act) {
  const card = el('div', 'sg-look-card'); card.dataset.key = c.key;
  card.append(markFor(doc, c.key, 'md') || markTile(doc, { kind: 'glyph', key: 'alert' }));
  const main = el('div', 'sg-look-main');
  const head = el('div', 'sg-look-head');
  const s = c.state;
  if (s) head.append(el('span', 'sg-look-title', c.title), el('span', `mdl-st ${s.tone}`, s.word));
  else head.append(el('span', 'sg-look-title', c.title), c.optional ? badge(doc, 'grey', 'Optional') : badge(doc, 'amber', 'Check'));
  main.append(head);
  if (s) {
    const body = el('p', 'sg-look-body');
    inlineInto(doc, el, body, s.cause);
    if (s.fix) { body.append(' '); body.append(inlineInto(doc, el, el('strong'), s.fix)); }
    main.append(body);
  } else main.append(el('p', 'sg-look-body', c.body));
  card.append(main);
  if (c.command) card.append(commandBox(doc, c.command));
  if (act) card.append(act);
  return card;
}

function teamItem(ctx, el, btn) {
  const { S } = ctx;
  const sets = S.teamSets;
  const teamRow = (S.detect?.checks || []).find((c) => c?.id === 'teamSetup');
  const foundLine = teamRow?.state === 'ok' ? String(teamRow.line || '') : '';
  if (sets) {
    const using = (S.answers?.found?.team || []).length > 0 || !(sets.on?.found?.team || []).length;
    const li = el('li', 'sg-found-item sg-team'); li.dataset.key = 'team';
    if (foundLine) li.title = foundLine;
    li.append(el('span', 'sg-team-line', using ? 'Using your team’s setup' : 'Your team shares a setup'),
      btn(using ? 'Undo' : 'Use it', 'btn btn-sm sg-team-switch', () => ctx.edit((a) => { teamSwitch(a, sets.on, sets.off, !using); })));
    return li;
  }
  const homes = S.teamHomes || [];
  const line = foundLine || (homes.length ? `Your team policy recommends a setup (${homes.map((x) => x.home).join(', ')}).` : '');
  if (!line) return null;
  const li = el('li', 'sg-found-item sg-team-info'); li.dataset.key = 'team'; li.title = line;
  li.append(el('span', 'sg-found-name', 'Team setup'), badge(ctx.doc, 'team', 'Team'));
  return li;
}

function setUpProxy(ctx) {
  ctx.edit((a) => { a.network.mode = 'proxy'; }, { untest: ctx.S.answers.network.mode !== 'proxy', repaint: false });
  ctx.goTo('network');
}
