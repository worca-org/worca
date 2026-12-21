// plugins/jira-source/connector/markup.mjs
// Jira's rendered HTML (renderedFields: description, comments) → plain markdown, and the host's result summary
// (markdown) → Jira wiki markup for a comment; `plainWiki` for a site that renders nothing.
// The HTML converter itself is ../lib/html-md.mjs, the copy every tracker plugin carries; Jira adds one rule to it:
// a link to a person is their name only.
import { htmlToMarkdown as htmlToPlainMarkdown, safeHref } from '../lib/html-md.mjs';

export { safeHref };
/** A6.1 (D8, D15): a link to a person (a profile, a mention): Cloud's and Data Center's profile pages, Cloud's people pages. */
const isPersonHref = (u) => /\/secure\/ViewProfile|\/jira\/people\/|\/people\//i.test(String(u || ''));

/** Jira's rendered HTML as markdown; a link to a person (a profile, a mention) is their name only, so no account id
 *  leaves the connector. */
export function htmlToMarkdown(html) {
  return htmlToPlainMarkdown(html, { personHref: isPersonHref });
}

// Characters wiki markup reads as syntax inside plain text: links [..], macros {..}, table cells |.
const escapeWiki = (s) => String(s).replace(/[[\]{}|\\]/g, (ch) => `\\${ch}`);
/** A link as wiki markup; any scheme but http(s) is shown as escaped text, never as a link. */
export const wikiLink = (title, url) => {
  const h = safeHref(url);
  const t = String(title || url || '').replace(/[[\]|]/g, ' ').trim();
  return h ? `[${t || h}|${h.replace(/[\]|]/g, encodeURIComponent)}]` : escapeWiki(title || url || '');
};

/**
 * The host's result summary (multi-line markdown: a ### heading, **bold**, `code`, "- " lists; sources.mjs
 * buildResultSummary) → Jira wiki markup, which a v2 comment body renders on Cloud and Data Center alike.
 * Text is escaped first, so "[major]" stays text instead of becoming a broken link.
 */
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

/** A6.1 (D8, D15): Jira wiki text as plain text, used when a site renders nothing. A mention ([~accountid:…] on Cloud, [~name] on
 *  Data Center) becomes "someone" (the wiki text holds no display name); a link [text|url] becomes "text (url)" for http(s) only, else
 *  its text alone (so [Ann|~accountid:…] is "Ann"); a link to a person's profile is its text alone too (or "someone"), as the
 *  rendered path does, and a link's tip ([text|url|tip]) is dropped. Nothing else is converted: the text stays as Jira holds it. */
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
