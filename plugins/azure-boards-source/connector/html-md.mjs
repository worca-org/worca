// plugins/azure-boards-source/connector/html-md.mjs
// Azure work item HTML (description, repro steps, comments) → plain markdown, and the host's result summary → the
// HTML an Azure DevOps comment renders. The HTML → markdown half is ../lib/html-md.mjs, the copy every tracker plugin
// carries, so a work item keeps its nested lists, tables and code blocks as a Jira issue does; Azure passes no
// person rule, so every http(s) link stays a link.
export { htmlToMarkdown, safeHref } from '../lib/html-md.mjs';

export const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

/**
 * The host's result summary (multi-line markdown: a ### heading, **bold**, `code`, "- " lists; sources.mjs
 * buildResultSummary) → the small HTML subset an Azure DevOps comment renders. Everything is escaped first.
 * "- "/"* " lines become <ul>, "1. "/"1) " lines <ol> (s2); a change of list kind closes the open list.
 */
export function markdownToHtml(md) {
  const inline = (s) => escapeHtml(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  const out = [];
  let para = [];
  let list = null;                                   // { tag: 'ul'|'ol', items: string[] }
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
