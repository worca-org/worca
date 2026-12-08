// src/core/gitea-flavour.mjs
// What each host in WORCA_GITEA_HOSTS runs, as this process knows it: 'gitea', 'forgejo', or nothing yet. Memory only
// and no imports, so forge.mjs can ask. gitea-hosts.mjs fills it from <worcaHome>/gitea-hosts.json and from the probe.
const known = new Map();
let loader = null;   // gitea-hosts.mjs sets it: reads the file, once, on the first question
let loaded = false;

function ensure() {
  if (loaded || !loader) return;
  loaded = true;
  try { for (const [host, flavour] of loader()) if (!known.has(host)) known.set(host, flavour); } catch { /* no file yet */ }
}
/** 'gitea' | 'forgejo' | null (not identified). */
export function flavourOf(host) { ensure(); return known.get(String(host || '').toLowerCase()) || null; }
export function setFlavour(host, flavour) { ensure(); known.set(String(host).toLowerCase(), flavour); }
export function setFlavourLoader(fn) { loader = fn; loaded = false; }
export const _testing = {
  /** The flavours this process knows, with no file read: { host: 'gitea' | 'forgejo' }. */
  remember(map) { loaded = true; known.clear(); for (const [h, f] of Object.entries(map)) known.set(h.toLowerCase(), f); },
  reset() { known.clear(); loaded = false; },
};
