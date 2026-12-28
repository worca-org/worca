export const DOCS_BASE = 'https://github.com/worca-org/worca/blob/dev/docs/';

export function docsUrl(page, anchor = '') {
  const file = String(page || '').replace(/\.md$/, '');
  return `${DOCS_BASE}${file}.md${anchor ? `#${String(anchor).replace(/^#/, '')}` : ''}`;
}

export function docsLink(doc, page, text, { anchor = '', className = 'docs-link' } = {}) {
  const a = doc.createElement('a');
  a.href = docsUrl(page, anchor);
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  if (className) a.className = className;
  a.textContent = text;
  return a;
}
