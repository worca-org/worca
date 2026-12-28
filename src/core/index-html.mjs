import { FLAGS } from '../shared/flags/registry.mjs';
import { flagsAttr, flagGateCss } from '../shared/flags/resolve.mjs';
import { escapeHtml } from '../shared/html.mjs';

export const INDEX_THEME_ANCHOR = '<html lang="en" data-theme="system">';
export const FLAG_GATES_ANCHOR = '<style id="flag-gates"></style>';
export const SHELL_CSP = "script-src 'self' 'wasm-unsafe-eval'; base-uri 'none'; frame-ancestors 'none'";

export function renderIndexHtml(html, theme, level, flags, { git, modules = [] } = {}) {
  if (!html.includes(INDEX_THEME_ANCHOR)) throw new Error('index.html theme anchor missing');
  const lvl = level ? ` data-level="${level}"` : '';
  const gitAttr = typeof git === 'boolean' ? ` data-git="${git ? 'on' : 'off'}"` : '';
  if (modules.length) html = html.replace('</head>', () => `<script src="/shell/fetch-ahead.js" data-modules="${escapeHtml(modules.join(' '))}" async></script></head>`);
  if (!flags) return html.replace(INDEX_THEME_ANCHOR, `<html lang="en" data-theme="${theme}"${lvl}${gitAttr}>`);
  if (!html.includes(FLAG_GATES_ANCHOR)) throw new Error('index.html flag-gates anchor missing');
  return html
    .replace(INDEX_THEME_ANCHOR, `<html lang="en" data-theme="${theme}"${lvl} data-flags="${flagsAttr(FLAGS, flags)}"${gitAttr}>`)
    .replace(FLAG_GATES_ANCHOR, `<style id="flag-gates">${flagGateCss(FLAGS, flags)}</style>`);
}
