import { classifyUrl, isLoopbackName } from '../../src/shared/preview-url.mjs';
import { isKnownFrameRefuser } from '../../src/shared/frame-refusers.mjs';

const portOf = (u) => Number(u.port || (u.protocol === 'https:' ? 443 : 80));

export function linkDecision(o) {
  const href = String(o.href ?? '').trim();
  if (!href || href.startsWith('#')) return { action: 'native' };
  let u;
  try { u = new URL(href, o.origin); } catch { return { action: 'inert' }; }
  if (u.protocol === 'mailto:' || u.protocol === 'tel:') return { action: 'native' };
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { action: 'inert' };
  if (!o.enabled) return { action: 'native' };
  if (o.button !== 0 || o.meta || o.ctrl || o.shift || o.alt) return { action: 'native' };
  let page = null;
  try { page = new URL(o.origin); } catch {}
  const own = !!page && (u.origin === page.origin || (u.protocol === page.protocol && isLoopbackName(u.hostname)
    && isLoopbackName(page.hostname) && portOf(u) === portOf(page)));
  if (own) return u.pathname === '/' ? { action: 'inapp', hash: u.hash && u.hash !== '#' ? u.hash : '#' } : { action: 'native' };
  const c = classifyUrl(u.href);
  if (c.error) return { action: 'native' };
  if (c.kind === 'local') {
    if (typeof o.portAllowed === 'function' && o.portAllowed(c.port) === false) return { action: 'native', notice: 'port', port: c.port };
    return { action: 'panel', url: c.url };
  }
  if (isKnownFrameRefuser(u.hostname) || (typeof o.refused === 'function' && o.refused(u.origin))) return { action: 'native' };
  return { action: 'panel', url: c.url };
}

export function linkHint(o) {
  if (!o.enabled) return null;
  const d = linkDecision({ ...o, button: 0, meta: false, ctrl: false, shift: false, alt: false });
  if (d.action === 'panel') return 'panel';
  return d.action === 'native' && /^https?:\/\//i.test(String(o.href ?? '').trim()) ? 'tab' : null;
}

export function sameAddress(a, b) {
  try { return new URL(a).href === new URL(b).href; } catch { return false; }
}

export function fileCardAction({ preview, enabled } = {}) {
  return enabled === true && preview !== 'image' ? 'panel' : 'popup';
}
