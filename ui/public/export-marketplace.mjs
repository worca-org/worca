const VERB = { opened: 'created', updated: 'updated' };

export function fillMarketplaceSelect(select, targets, { doc = document, keep = '', emptyText = '' } = {}) {
  select.replaceChildren();
  if (!targets.length) {
    const o = doc.createElement('option');
    o.value = ''; o.disabled = true; o.selected = true;
    o.textContent = emptyText || 'No GitHub or Azure DevOps marketplace. Add one on the Marketplace page';
    select.appendChild(o);
    return 0;
  }
  for (const t of targets) {
    const o = doc.createElement('option');
    o.value = t.id;
    o.textContent = `${t.name}: ${t.repo}${t.ref ? ` (${t.ref})` : ''}`;
    select.appendChild(o);
  }
  select.value = targets.some((t) => t.id === keep) ? keep : targets[0].id;
  return targets.length;
}

export function renderMarketplaceSkipped(el, skipped, { doc = document } = {}) {
  el.replaceChildren();
  el.classList.toggle('hidden', !skipped.length);
  if (!skipped.length) return 0;
  el.appendChild(doc.createTextNode('Registered but cannot take a pull request: '));
  skipped.forEach((s, i) => {
    if (i) el.appendChild(doc.createTextNode('; '));
    const b = doc.createElement('b');
    b.textContent = s.name || s.id;
    el.append(b, ` (${s.reason})`);
  });
  return skipped.length;
}

export function marketplaceLoadError(detail) {
  return `Could not load marketplaces${detail ? `: ${detail}` : ''}`;
}

export function syncMarketplaceButtons({ plan, apply }, { busy = false, targets = 0 } = {}) {
  const off = busy || targets === 0;
  plan.disabled = off;
  apply.disabled = off;
}

export function marketplaceExportBody({ marketplaceId, pluginName, draft }) {
  return { destination: 'marketplace', marketplaceId, ...(pluginName ? { pluginName } : {}), ...(draft ? { draft: true } : {}) };
}

export function requestTicket(seq, body) {
  return { seq, body: JSON.stringify(body) };
}
export function ticketIsCurrent(ticket, seq, body) {
  return ticket.seq === seq && ticket.body === JSON.stringify(body);
}

export function marketplaceNameProblem({ raw, name }) {
  if (raw && !name) return 'Plugin name needs at least one letter or digit.';
  return name && !/^[a-z]/.test(name) ? 'Plugin name must start with a letter.' : '';
}

function link(doc, url) {
  const text = url == null ? '' : String(url);
  if (!/^https?:\/\//i.test(text)) return text;
  const a = doc.createElement('a');
  a.href = text; a.textContent = text; a.target = '_blank'; a.rel = 'noopener';
  return a;
}

export function marketplacePlanExtras(r, { doc = document } = {}) {
  const frag = doc.createDocumentFragment();
  if (r.index && r.index.added) {
    const row = doc.createElement('div');
    row.className = 'export-row';
    const tag = doc.createElement('span');
    tag.className = 'export-tag export-update';
    tag.textContent = 'index';
    const code = doc.createElement('code');
    code.textContent = `worca-cc-marketplace.json + "${r.subdir}"`;
    row.append(tag, ' ', code);
    frag.appendChild(row);
  }
  if (r.status === 'dry-run' && r.body) {
    const det = doc.createElement('details');
    det.className = 'export-pr-preview';
    const sum = doc.createElement('summary');
    sum.textContent = `Pull request: ${r.title}${r.pushTo === 'fork' ? ' (from your fork)' : ''}`;
    const pre = doc.createElement('pre');
    pre.textContent = r.body;
    det.append(sum, pre);
    frag.appendChild(det);
  }
  return frag;
}

export function marketplaceDoneView(r, { doc = document } = {}) {
  const lines = [['Marketplace', `${r.marketplace.name} (${r.marketplace.repo})`]];
  const warnings = (r.warnings || []).map((w) => ['Warning', w]);
  const v = r.newVersion ? ` v${r.newVersion}` : '';
  if (r.status === 'unchanged') {
    lines.push(['Plugin', `${r.name} (${r.versionText})`], ['Branch', r.base], ...warnings);
    return { title: 'No changes', lines, next: `${r.marketplace.name} already has this export of "${r.name}". No PR was created.` };
  }
  const from = r.pushTo === 'fork' && r.fork ? ` (from ${r.fork.repo})` : '';
  lines.push(['Pull request', link(doc, r.prUrl)]);
  if (r.status === 'up-to-date') {
    lines.push(['Branch', `${r.branch} → ${r.base}${from}`], ...warnings);
    return { title: `No changes: the open pull request already has "${r.name}"${v}`, lines, next: 'The open pull request is unchanged. After it merges, Refresh on the Marketplace page lists the plugin and Install works.' };
  }
  lines.push(['Version', r.versionText], ['Branch', `${r.branch} → ${r.base}${from}`]);
  const n = r.files.created.length + r.files.updated.length;
  lines.push(['Files', `${n} changed${r.index.added ? ', listed in worca-cc-marketplace.json' : ''}`]);
  if (r.draft) lines.push(['Draft', 'yes']);
  lines.push(...warnings);
  return { title: `PR ${VERB[r.status] || r.status} for plugin "${r.name}"${v}`, lines, next: 'After it merges, Refresh on the Marketplace page lists the plugin and Install works.' };
}
