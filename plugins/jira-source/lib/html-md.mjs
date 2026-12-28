const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const entity = (m, e) => {
  if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
};
export const safeHref = (u) => (/^https?:\/\//i.test(String(u || '').trim()) ? String(u).trim() : null);
function listsToMarkdown(s) {
  let depth = 0;
  return s.replace(/<(\/?)(ul|ol|li)(?=[\s>/])[^>]*>/gi, (_, close, tag) => {
    if (tag.toLowerCase() === 'li') return close ? '' : `\n${'  '.repeat(Math.max(0, depth - 1))}- `;
    if (!close) { depth += 1; return ''; }
    depth = Math.max(0, depth - 1);
    return depth ? '' : '\n\n';
  });
}

export function htmlToMarkdown(html, { personHref } = {}) {
  let s = String(html || '');
  s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, code) => `\n\n\`\`\`\n${code.replace(/<[^>]+>/g, '')}\n\`\`\`\n\n`)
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
