export function matchesFilter(name, query) {
  const hay = String(name).toLowerCase();
  return String(query).toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

export function applyFilter(doc, query) {
  let shown = 0;
  for (const s of doc.querySelectorAll('[data-kit-name]')) {
    const show = matchesFilter(s.getAttribute('data-kit-name'), query);
    s.hidden = !show;
    if (show) shown += 1;
  }
  return shown;
}

export function showOnly(doc, id) {
  let shown = 0;
  for (const s of doc.querySelectorAll('[data-kit-name]')) { s.hidden = s.id !== id; if (!s.hidden) shown += 1; }
  for (const d of doc.querySelectorAll('.kit-divider')) d.hidden = true;
  return shown;
}

export function fitFrames(frames) {
  for (const f of frames) f.style.height = '0px';
  const heights = frames.map((f) => f.contentDocument?.documentElement?.scrollHeight ?? 0);
  const tallest = Math.max(0, ...heights);
  for (const f of frames) f.style.height = `${tallest}px`;
}

export function startPage(doc = document, frames = [...doc.querySelectorAll('iframe')], win = doc.defaultView) {
  const input = doc.querySelector('#kit-filter');
  const nav = doc.querySelector('.kit-tabs');
  const groupTabs = [...doc.querySelectorAll('[data-kit-group-tab]')];
  const itemTabs = [...doc.querySelectorAll('[data-kit-tab]')];
  const groupOf = (tab) => tab.closest('[data-kit-items]')?.getAttribute('data-kit-items');
  const fromHash = () => itemTabs.find((t) => `#${t.dataset.kitTab}` === win?.location?.hash) ?? null;
  let current = fromHash() ?? itemTabs[0] ?? null;
  const select = (tab) => {
    current = tab;
    const group = groupOf(tab);
    for (const g of groupTabs) g.setAttribute('aria-selected', String(g.dataset.kitGroupTab === group));
    for (const row of doc.querySelectorAll('[data-kit-items]')) row.hidden = row.getAttribute('data-kit-items') !== group;
    for (const t of itemTabs) t.setAttribute('aria-selected', String(t === tab));
  };
  const refresh = () => {
    const query = input?.value ?? '';
    const filtering = query.trim() !== '' || !current;
    if (nav) nav.toggleAttribute('data-filtering', filtering && Boolean(current));
    for (const f of frames) {
      const d = f.contentDocument;
      if (!d) continue;
      if (filtering) { applyFilter(d, query); for (const v of d.querySelectorAll('.kit-divider')) v.hidden = false; } else showOnly(d, current.dataset.kitTab);
    }
    fitFrames(frames);
  };
  const open = (tab, { push = true } = {}) => {
    if (!tab) return;
    select(tab);
    if (input) input.value = '';
    if (push && win?.history?.replaceState) win.history.replaceState(null, '', `#${tab.dataset.kitTab}`);
    refresh();
  };
  for (const g of groupTabs) g.addEventListener('click', () => open(itemTabs.find((t) => groupOf(t) === g.dataset.kitGroupTab)));
  for (const t of itemTabs) t.addEventListener('click', () => open(t));
  win?.addEventListener?.('hashchange', () => { const t = fromHash(); if (t && t !== current) open(t, { push: false }); });
  if (current) select(current);
  input?.addEventListener('input', refresh);
  for (const f of frames) {
    f.addEventListener('load', () => {
      refresh();
      const RO = f.contentWindow?.ResizeObserver;
      if (RO && f.contentDocument?.body) new RO(() => fitFrames(frames)).observe(f.contentDocument.body);
    });
  }
  refresh();
}

if (typeof document !== 'undefined' && document.querySelector('#kit-filter')) startPage(document);
