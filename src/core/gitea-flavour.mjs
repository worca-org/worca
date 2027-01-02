const known = new Map();
let loader = null;
let loaded = false;

function ensure() {
  if (loaded || !loader) return;
  loaded = true;
  try { for (const [host, flavour] of loader()) if (!known.has(host)) known.set(host, flavour); } catch {}
}
export function flavourOf(host) { ensure(); return known.get(String(host || '').toLowerCase()) || null; }
export function setFlavour(host, flavour) { ensure(); known.set(String(host).toLowerCase(), flavour); }
export function setFlavourLoader(fn) { loader = fn; loaded = false; }
export const _testing = {
  remember(map) { loaded = true; known.clear(); for (const [h, f] of Object.entries(map)) known.set(h.toLowerCase(), f); },
  reset() { known.clear(); loaded = false; },
};
