const inline = (s) => s
  .replace(/!\[([^\]]*)\]\([^)\s]*(?:\s+"[^"]*")?\)/g, '$1')
  .replace(/\[([^\]]+)\]\([^)\s]*(?:\s+"[^"]*")?\)/g, '$1')
  .replace(/`+/g, '')
  .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '$1')
  .replace(/(^|[^\w])__(?=\S)(.+?)(?<=\S)__(?!\w)/g, '$1$2')
  .replace(/(^|[^\w*])\*(?=[^\s*])([^*\n]*?[^\s*])?\*(?![\w*])/g, (m, pre, mid) => (mid === undefined ? m : `${pre}${mid}`))
  .replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])?_(?!\w)/g, (m, pre, mid) => (mid === undefined ? m : `${pre}${mid}`))
  .replace(/\*\*/g, '');

export function plainText(text) {
  if (typeof text !== 'string') return '';
  const out = [];
  for (let line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) continue;
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) continue;
    line = line.replace(/^(\s*)(?:>(?:\s*(?=>)|\s(?=[^\d\s])))+/, '$1')
      .replace(/^(\s*)#{1,6}\s+/, '$1')
      .replace(/^(\s*)(?:[-*+]\s+(?=[^\d\s])|\d{1,3}[.)]\s+)/, '$1');
    out.push(inline(line));
  }
  return out.join('\n');
}
