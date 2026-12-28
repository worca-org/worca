export function paintAboutInto(root, info = {}) {
  if (!root || !info || typeof info.bugsUrl !== 'string' || !info.bugsUrl) return;
  const base = info.bugsUrl.replace(/\/+$/, '');
  const bug = root.querySelector('#aboutBugLink');
  const idea = root.querySelector('#aboutIdeaLink');
  if (bug) bug.href = `${base}/new?labels=bug`;
  if (idea) idea.href = `${base}/new?labels=enhancement`;
}

const httpsUrl = (u) => (typeof u === 'string' && /^https:\/\/\S+$/.test(u) ? u : '');
const isStatus = (vs) => !!vs && typeof vs === 'object' && typeof vs.status === 'string';

export function paintVersionStatusInto(root, vs) {
  if (!root) return;
  const ok = isStatus(vs);
  const links = ok && vs.links && typeof vs.links === 'object' ? vs.links : {};
  const outdated = ok && vs.status === 'outdated' && typeof vs.latest === 'string' && !!vs.latest;
  const source = ok && vs.status === 'source';

  const badge = root.querySelector('#aboutUpdateState');
  if (badge) {
    const text = !ok ? '' : vs.status === 'up-to-date' ? 'Latest' : outdated ? `Update available: ${vs.latest}`
      : source ? 'Source build' : '';
    badge.textContent = text;
    badge.hidden = !text;
    if (text) badge.dataset.state = vs.status; else delete badge.dataset.state;
  }

  const notes = root.querySelector('#aboutReleaseNotes');
  if (notes && httpsUrl(links.releaseNotes)) notes.href = links.releaseNotes;

  const link = (sel, url, text) => {
    const a = root.querySelector(sel);
    if (!a) return false;
    const href = outdated ? httpsUrl(url) : '';
    if (href) a.href = href; else a.removeAttribute('href');
    if (href && text) a.textContent = text;
    a.hidden = !href;
    return !!href;
  };
  const shownNew = link('#aboutWhatsNew', links.whatsNew, '');
  const shownCmp = link('#aboutCompare', links.compare, typeof vs?.current === 'string' && vs.current ? `Changes since ${vs.current}` : '');
  const row = root.querySelector('#aboutUpdateLinks');
  if (row) row.hidden = !(shownNew || shownCmp);

  const sw = root.querySelector('#aboutUpdateCheck');
  if (sw && ok && typeof vs.enabled === 'boolean') sw.checked = vs.enabled;
  const btn = root.querySelector('#aboutCheckNow');
  if (btn && sw) btn.hidden = !sw.checked || source;
}

export function paintUpdateMarkerInto(root, vs) {
  const m = root && root.querySelector('#side-update');
  if (!m) return;
  const show = isStatus(vs) && vs.status === 'outdated' && typeof vs.latest === 'string' && !!vs.latest;
  m.hidden = !show;
  const label = show ? `Update available: Worca ${vs.latest}` : 'Update available';
  m.title = label;
  m.setAttribute('aria-label', label);
}
