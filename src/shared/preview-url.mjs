export function isLoopbackName(host) {
  const h = String(host || '').toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || h === '0.0.0.0' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

export function classifyUrl(text) {
  const raw = String(text || '').trim();
  if (!raw) return { error: 'Type an address.' };
  let s = /^:\d{1,5}(?:[/?#]|$)/.test(raw) ? `localhost${raw}` : raw;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `${isLoopbackName(s.split(/[/?#]/)[0].replace(/:\d+$/, '')) ? 'http' : 'https'}://${s}`;
  let u;
  try { u = new URL(s); } catch { return { error: `"${raw.slice(0, 80)}" is not an address.` }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: 'Only http and https addresses open here.' };
  if (u.username || u.password) return { error: 'An address with a user name or password does not open here.' };
  if (!isLoopbackName(u.hostname)) return { kind: 'external', url: u.href };
  if (u.protocol === 'https:') return { error: 'Worca previews local servers over http: use http://.' };
  const port = Number(u.port || 80);
  const path = `${u.pathname}${u.search}${u.hash}`;
  return { kind: 'local', port, path, url: `http://localhost:${port}${path}` };
}

// Why: Show the assistant this, never the raw tab.url: its query and fragment often carry a sign-in or session token.
export function tabAddress(url) {
  if (typeof url !== 'string' || !url) return url ?? null;
  try {
    const u = new URL(url);
    const extra = u.search || u.hash ? '?…' : '';
    return `${u.origin}${u.pathname}${extra}`;
  } catch { return url.replace(/[?#].*$/s, '?…'); }
}
