import { htmlToMarkdown as htmlToPlainMarkdown, safeHref } from '../lib/html-md.mjs';

export { safeHref };
const isPersonHref = (u) => /\/secure\/ViewProfile|\/jira\/people\/|\/people\//i.test(String(u || ''));

export function htmlToMarkdown(html) {
  return htmlToPlainMarkdown(html, { personHref: isPersonHref });
}

const escapeWiki = (s) => String(s).replace(/[[\]{}|\\]/g, (ch) => `\\${ch}`);
export const wikiLink = (title, url) => {
  const h = safeHref(url);
  const t = String(title || url || '').replace(/[[\]|]/g, ' ').trim();
  return h ? `[${t || h}|${h.replace(/[\]|]/g, encodeURIComponent)}]` : escapeWiki(title || url || '');
};

export function markdownToWiki(md) {
  const inline = (s) => String(s).split(/(`[^`]+`)/).map((part) => {
    if (/^`[^`]+`$/.test(part)) return `{{${part.slice(1, -1).replace(/[{}]/g, (ch) => `\\${ch}`)}}}`;
    return escapeWiki(part).replace(/\*\*([^*]+)\*\*/g, '*$1*');
  }).join('');
  const out = [];
  for (const line of String(md || '').split(/\r?\n/)) {
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    const li = /^\s*(?:([-*])|\d+[.)])\s+(.*)$/.exec(line);
    if (h) out.push(`h${h[1].length}. ${inline(h[2])}`);
    else if (li) out.push(`${li[1] ? '*' : '#'} ${inline(li[2])}`);
    else out.push(inline(line));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function plainWiki(text) {
  return String(text || '')
    .replace(/\[~[^\]\n]*\]/g, 'someone')
    .replace(/\[([^|\]\n]*)\|([^\]\n]*)\]/g, (_, t, rest) => {
      const u = rest.split('|')[0];
      const label = t.trim();
      if (isPersonHref(u) || /^\s*~/.test(u)) return label || 'someone';
      const href = safeHref(u);
      return href ? (label ? `${label} (${href})` : href) : label;
    })
    .trim();
}
