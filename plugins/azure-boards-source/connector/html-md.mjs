export { htmlToMarkdown, safeHref } from '../lib/html-md.mjs';

export const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

export function markdownToHtml(md) {
  const inline = (s) => escapeHtml(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  const out = [];
  let para = [];
  let list = null;
  const endPara = () => { if (para.length) out.push(`<p>${para.join('<br>')}</p>`); para = []; };
  const endList = () => { if (list) out.push(`<${list.tag}>${list.items.join('')}</${list.tag}>`); list = null; };
  for (const line of String(md || '').split(/\r?\n/)) {
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    const li = /^\s*(?:([-*])|\d+[.)])\s+(.*)$/.exec(line);
    if (!line.trim()) { endPara(); endList(); }
    else if (h) { endPara(); endList(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); }
    else if (li) {
      endPara();
      const tag = li[1] ? 'ul' : 'ol';
      if (list && list.tag !== tag) endList();
      (list ||= { tag, items: [] }).items.push(`<li>${inline(li[2])}</li>`);
    }
    else { endList(); para.push(inline(line)); }
  }
  endPara(); endList();
  return out.join('');
}
