import { kindTile, glyphTile, kindCounts, pluginIconKind, chip } from './kinds.mjs';
import { noteText } from './catalog.mjs';
import { button, h } from '../dom.mjs';
import { icon } from '../icons.mjs';
import { channelBadge } from '../plugins-view.mjs';
import {
  sha7, versionOf, updateOf, problemsOf, attention, kindsMeta, policyItems, policySummary, findCatalogItem, leftoverIconKind, glyphOf,
} from './installed-model.mjs';

const list = (v) => (Array.isArray(v) ? v : []);

const tileFor = (doc, row, size = 'sm') => kindTile(doc, pluginIconKind(kindCounts(row || {})), { size });

function secHead(doc, title, n, id, action = null) {
  const head = h(doc, 'div', 'mk-sec-head');
  const t = h(doc, 'h2', 'section-title', title);
  t.id = id;
  head.append(t, h(doc, 'span', 'mk-count', String(n)));
  if (action) head.append(action);
  return head;
}

function actBtn(doc, act, name, label) {
  const b = button(doc, label, { size: 'sm' });
  b.dataset.act = act;
  b.dataset.name = name;
  b.dataset.focusKey = `${act}:${name}`;
  return b;
}

function rowShell(doc, tile) {
  const li = h(doc, 'li', 'mk-row');
  const main = h(doc, 'div', 'mk-row-main');
  const line = h(doc, 'div', 'mk-row-line');
  main.append(line);
  li.append(tile, main);
  return { li, main, line };
}

function verSpan(doc, row) {
  const v = versionOf(row);
  const isSha = !row?.version || row.version === sha7(row?.pinnedSha);
  return v ? h(doc, 'span', isSha ? 'mk-ver mk-sha' : 'mk-ver', v) : null;
}

export function renderInstalledHeader(doc, { updates = 0 } = {}) {
  const refresh = button(doc, null, { variant: 'quiet', cls: 'btn-icon mk-refresh' });
  refresh.setAttribute('aria-label', 'Refresh marketplaces');
  refresh.dataset.focusKey = 'refresh';
  refresh.append(icon(doc, 'refresh', 16));
  const storage = button(doc, 'Storage', { size: 'sm', variant: 'quiet', cls: 'mk-storage-open' });
  storage.dataset.focusKey = 'storage';
  if (!(updates > 0)) return [refresh, null, storage];
  const all = button(doc, null, { variant: 'primary', cls: 'mk-update-all' });
  all.dataset.focusKey = 'update-all';
  all.append(icon(doc, 'arrow-up', 14), doc.createTextNode(`Update all · ${updates}`));
  return [refresh, all, storage];
}

const POLICY = {
  missing: { tone: 'warn', chip: 'Not installed', act: 'policy-install', label: 'Install' },
  outdated: { tone: 'warn', chip: 'Outdated', act: 'policy-update', label: 'Update' },
  disabled: { tone: 'off', chip: 'Disabled', act: 'policy-on', label: 'Turn on' },
  'needs-setup': { tone: 'warn', chip: 'Needs setup', act: 'policy-setup', label: 'Set up' },
  blocked: { tone: 'bad', chip: 'Blocked', act: null, label: null },
};

export function renderPolicyCard(doc, items, { plugins = [], catalog = [] } = {}) {
  const open = list(items).filter((i) => Object.hasOwn(POLICY, i?.state));
  if (!open.length) return null;
  const card = h(doc, 'section', 'card mk-policy');
  card.setAttribute('aria-label', 'Team policy');
  const head = h(doc, 'div', 'mk-policy-head');
  const setup = button(doc, 'Set up…', { size: 'sm', variant: 'quiet', cls: 'mk-policy-setup' });
  setup.dataset.focusKey = 'policy-checklist';
  const id = h(doc, 'div', 'mk-policy-id');
  id.append(h(doc, 'b', 'mk-policy-title', 'Team policy'), h(doc, 'span', 'mk-meta', policySummary(open)));
  head.append(glyphTile(doc, 'shield', 'none', { size: 'sm' }), id, setup);
  const rows = h(doc, 'ul', 'mk-rows');
  const installed = new Map(list(plugins).map((p) => [p?.name, p]));
  for (const item of open) {
    const p = POLICY[item.state];
    const row = installed.get(item.name);
    const hit = row ? null : findCatalogItem(catalog, item.name, item.marketplace);
    const tile = row ? tileFor(doc, row) : kindTile(doc, hit?.iconKind || 'none', { size: 'sm' });
    const { li, line } = rowShell(doc, tile);
    li.classList.add('mk-policy-row');
    li.dataset.name = item.name;
    li.dataset.state = item.state;
    line.append(h(doc, 'span', 'mk-pname', item.name));
    if (item.minVersion) line.append(h(doc, 'span', 'mk-ver', `≥ ${item.minVersion}`));
    line.append(chip(doc, p.tone, p.chip));
    if (p.act && !(item.state === 'outdated' && row?.linked)) li.append(actBtn(doc, p.act, item.name, p.label));
    rows.append(li);
  }
  card.append(head, rows);
  return card;
}

export function renderAttention(doc, items, { channelStatus = [] } = {}) {
  const all = list(items);
  if (!all.length) return null;
  const sec = h(doc, 'section', 'mk-attention');
  sec.setAttribute('aria-labelledby', 'mk-h-attn');
  const rows = h(doc, 'ul', 'mk-rows card');
  for (const { reason, row } of all) {
    const name = row.name;
    const { li, main, line } = rowShell(doc, tileFor(doc, row));
    li.dataset.name = name;
    li.dataset.reason = reason;
    line.append(h(doc, 'span', 'mk-pname', name));
    let btn;
    if (reason === 'update') {
      const u = updateOf(row);
      line.append(h(doc, 'span', 'mk-ver', `${u.from} → ${u.to}`), chip(doc, 'upd', `Update ${u.to}`, { icon: 'arrow-up' }));
      btn = u.review ? actBtn(doc, 'review', name, 'Review') : actBtn(doc, 'update', name, 'Update');
    } else if (reason === 'setup') {
      line.append(...[verSpan(doc, row), chip(doc, 'warn', 'Needs setup')].filter(Boolean));
      for (const c of list(channelStatus)) if (c?.plugin === name) line.append(channelBadge(doc, c));
      btn = actBtn(doc, 'setup', name, 'Set up');
    } else if (reason === 'unlisted') {
      line.append(...[verSpan(doc, row)].filter(Boolean), chip(doc, 'warn', 'No longer listed'));
      const ul = h(doc, 'ul', 'mk-lines');
      ul.append(h(doc, 'li', null, `${row.marketplaceState?.marketplaceName || row.marketplaceName || 'Its marketplace'} no longer lists this plugin.`));
      main.append(ul);
      btn = actBtn(doc, 'remove', name, 'Remove');
    } else {
      const { chips, lines } = problemsOf(row);
      line.append(...[verSpan(doc, row)].filter(Boolean), ...chips.map((c) => chip(doc, c.tone, c.label, c.key === 'ignored' ? { icon: 'alert' } : {})));
      if (lines.length) {
        const ul = h(doc, 'ul', 'mk-lines');
        for (const text of lines) ul.append(h(doc, 'li', null, text));
        main.append(ul);
      }
      btn = actBtn(doc, 'health', name, 'Check health');
    }
    li.append(btn);
    rows.append(li);
  }
  const gone = all.filter((i) => i.reason === 'unlisted').length;
  let removeAll = null;
  if (gone >= 2) {
    removeAll = button(doc, `Remove all ${gone}`, { size: 'sm', variant: 'quiet', cls: 'mk-remove-all' });
    removeAll.dataset.act = 'remove-all';
    removeAll.dataset.focusKey = 'remove-all';
  }
  sec.append(secHead(doc, 'Needs attention', all.length, 'mk-h-attn', removeAll), rows);
  return sec;
}

function rowMeta(doc, row) {
  const parts = kindsMeta(row).map((m) => {
    if (m.kind !== 'mcpServers') return doc.createTextNode(m.text);
    const a = h(doc, 'a', null, m.text);
    a.setAttribute('href', '#connectors/servers');
    return a;
  });
  if (row.marketplaceName) parts.push(doc.createTextNode(String(row.marketplaceName)));
  if (!parts.length) return null;
  const meta = h(doc, 'div', 'mk-meta');
  parts.forEach((p, i) => { if (i) meta.append(doc.createTextNode(' · ')); meta.append(p); });
  return meta;
}

export function renderAllInstalled(doc, plugins) {
  const all = list(plugins).filter(Boolean).slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const sec = h(doc, 'section', 'mk-all');
  sec.setAttribute('aria-labelledby', 'mk-h-all');
  const rows = h(doc, 'ul', 'mk-rows card');
  for (const row of all) {
    const name = row.name;
    const { li, main, line } = rowShell(doc, tileFor(doc, row));
    li.dataset.name = name;
    const nameBtn = button(doc, name, { cls: 'mk-name' });
    nameBtn.dataset.name = name;
    nameBtn.dataset.focusKey = `name:${name}`;
    line.append(...[nameBtn, verSpan(doc, row)].filter(Boolean));
    if (row.linked) {
      const linked = chip(doc, 'n', 'linked', { icon: 'link' });
      linked.classList.add('mk-linked');
      line.append(linked);
    }
    if (row.marketplaceState?.state === 'marketplace-removed') {
      const c = chip(doc, 'n', 'Marketplace removed');
      c.classList.add('mk-orphan-chip');
      c.title = `Its marketplace (${row.marketplaceState.marketplace}) was removed.`;
      line.append(c);
    }
    const notes = list(row.notes);
    if (notes.length) {
      const c = chip(doc, 'n', `${notes.length} manifest note${notes.length === 1 ? '' : 's'}`);
      c.classList.add('mk-notes-chip');
      c.title = notes.map(noteText).join('\n');
      line.append(c);
    }
    const meta = rowMeta(doc, row);
    if (meta) main.append(meta);
    const sw = h(doc, 'label', 'mk-switch');
    const input = h(doc, 'input', 'sw-input mk-enable');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.checked = row.enabled !== false;
    input.dataset.name = name;
    input.dataset.focusKey = `enable:${name}`;
    input.setAttribute('aria-label', `Enable ${name}`);
    sw.append(input, h(doc, 'span', 'switch'));
    const more = button(doc, null, { size: 'sm', variant: 'quiet', cls: 'btn-icon mk-more' });
    more.dataset.name = name;
    more.dataset.focusKey = `more:${name}`;
    more.setAttribute('aria-label', `More actions for ${name}`);
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    more.append(icon(doc, 'more', 14));
    li.append(sw, more);
    rows.append(li);
  }
  sec.append(secHead(doc, 'All installed', all.length, 'mk-h-all'), rows);
  return sec;
}

export function renderLeftover(doc, orphans, { catalog = [] } = {}) {
  const all = list(orphans).filter((o) => o?.name);
  if (!all.length) return null;
  const sec = h(doc, 'section', 'mk-leftover');
  sec.setAttribute('aria-labelledby', 'mk-h-left');
  const title = h(doc, 'h3', 'subsection-title', 'Leftover data');
  title.id = 'mk-h-left';
  const rows = h(doc, 'ul', 'mk-rows card');
  for (const o of all) {
    const { li, main, line } = rowShell(doc, glyphTile(doc, glyphOf(leftoverIconKind(catalog, o.name)), 'none', { size: 'sm' }));
    li.classList.add('mk-orphan');
    li.dataset.name = o.name;
    line.append(h(doc, 'span', 'mk-pname', o.name));
    main.append(h(doc, 'span', 'mk-meta', 'Removed · settings and secrets remain'));
    const purge = actBtn(doc, 'purge', o.name, 'Purge');
    purge.classList.add('btn-quiet', 'mk-purge');
    li.append(purge);
    rows.append(li);
  }
  sec.append(title, rows);
  return sec;
}

export function renderNothingInstalled(doc, { total = 0 } = {}) {
  const box = h(doc, 'div', 'mk-empty');
  box.append(glyphTile(doc, 'bag', 'n', { size: 'lg' }), h(doc, 'h3', 'mk-empty-title', 'Nothing installed yet'));
  if (total > 0) {
    const a = h(doc, 'a', 'btn btn-primary mk-browse-all', `Browse ${total} plugin${total === 1 ? '' : 's'}`);
    a.setAttribute('href', '#marketplace/browse');
    box.append(a);
  }
  return box;
}

export function renderInstalledTab(doc, state) {
  const plugins = list(state?.plugins);
  const catalog = list(state?.catalog);
  const root = h(doc, 'div', 'mk-installed');
  const policy = renderPolicyCard(doc, policyItems(state?.policy, plugins), { plugins, catalog });
  if (policy) root.append(policy);
  if (plugins.length) {
    const attn = renderAttention(doc, attention(plugins), { channelStatus: list(state?.channelStatus) });
    if (attn) root.append(attn);
    root.append(renderAllInstalled(doc, plugins));
  } else {
    root.append(renderNothingInstalled(doc, { total: catalog.length }));
  }
  const left = renderLeftover(doc, state?.orphans, { catalog });
  if (left) root.append(left);
  return root;
}
