// lib/html-md.mjs — a tracker's rendered HTML (a description, a comment) → plain markdown. Small and dependency-free:
// headings, paragraphs, line breaks, nested lists, bold/italic, code and code blocks, links, pictures by their alt text,
// table rows as `| a | b |` lines; every other tag is dropped.
// Each tracker plugin carries this same file in its own lib/ folder, because a plugin ships alone and imports nothing
// from another; test/chat-lib-drift.test.mjs holds the copies byte-identical: edit this copy in plugins/jira-source,
// then run `node tools/sync-plugin-lib.mjs --from plugins/jira-source`.
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
// Named, decimal (&#39;) and hex (&#x27;) entities; fromCodePoint so astral characters (emoji) survive.
const entity = (m, e) => {
  if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
};
/** The URL itself when it is http(s), else null: no javascript:/data: links in either direction. */
export const safeHref = (u) => (/^https?:\/\//i.test(String(u || '').trim()) ? String(u).trim() : null);
// Lists tag by tag, not item by item: an item's own text ends where a nested list or the next item starts, so a nested list
// never merges into its parent item; a nested item is indented two spaces a level.
function listsToMarkdown(s) {
  let depth = 0;
  return s.replace(/<(\/?)(ul|ol|li)(?=[\s>/])[^>]*>/gi, (_, close, tag) => {
    if (tag.toLowerCase() === 'li') return close ? '' : `\n${'  '.repeat(Math.max(0, depth - 1))}- `;
    if (!close) { depth += 1; return ''; }
    depth = Math.max(0, depth - 1);
    return depth ? '' : '\n\n';
  });
}

/**
 * @param {string} html
 * @param {{ personHref?: (href: string) => boolean }} [opts] `personHref` answers true for a link to a person (a profile,
 *   a mention): such a link becomes its text alone, so no account id leaves the connector. Without it every http(s)
 *   link stays a link.
 * @returns {string}
 */
export function htmlToMarkdown(html, { personHref } = {}) {
  let s = String(html || '');
  s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    // Code panels first, so the tag rules below do not touch their content (it is unescaped at the end).
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, code) => `\n\n\`\`\`\n${code.replace(/<[^>]+>/g, '')}\n\`\`\`\n\n`)
    // A picture says where it was (the file itself is one of the ticket's attachments); a table row is one line.
    .replace(/<img\b[^>]*>/gi, (tag) => { const alt = /\balt="([^"]*)"/i.exec(tag); return alt && alt[1].trim() ? `(image: ${alt[1].trim()})` : ''; })
    .replace(/<table[^>]*>/gi, '\n\n')
    .replace(/<tr(?=[\s>])[^>]*>([\s\S]*?)<\/tr>/gi, (_, row) => `| ${[...row.matchAll(/<t[hd](?=[\s>])[^>]*>([\s\S]*?)<\/t[hd]>/gi)]
      .map((c) => c[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()).join(' | ')} |\n`)
    .replace(/<\/table>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n, t) => `\n\n${'#'.repeat(Number(n))} ${t}\n\n`);
  s = listsToMarkdown(s)
    .replace(/<(b|strong)(?=[\s>])[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**')
    .replace(/<(i|em)(?=[\s>])[^>]*>([\s\S]*?)<\/\1>/gi, '_$2_')
    .replace(/<(code|tt)(?=[\s>])[^>]*>([\s\S]*?)<\/\1>/gi, '`$2`')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => {
      if (personHref && personHref(href)) return text;
      const h = safeHref(href.replace(/&amp;/g, '&'));
      return h ? `[${text}](${h})` : text;
    })
    .replace(/<\/(p|div)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, entity);
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
