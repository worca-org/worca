// ui/public/markdown-intake.mjs — a Markdown file added on the New feature form goes into "Describe it" (FEAT-2 D10, D11). Pure: no
// DOM; the form reads the file (File.arrayBuffer) and calls these. The text already in the box stays an exact prefix; each file is
// one block under a heading with its full name.

/** The most the server takes for a description (src/core/requirements/spec.mjs LIMITS.description; test/markdown-intake.test.mjs pins them). */
export const MAX_DESCRIPTION = 20000;

/** A Markdown file by its name: it ends .md, in any case. */
export const isMarkdownName = (name) => /\.md$/i.test(String(name ?? ''));

/** A file's bytes as text: strict UTF-8 (a BOM is dropped, CRLF becomes LF); bytes that are not UTF-8 or a NUL are not text. */
export function decodeMarkdown(buffer) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { return { ok: false, reason: 'binary' }; }
  if (text.includes('\u0000')) return { ok: false, reason: 'binary' };
  return { ok: true, text: text.replace(/\r\n?/g, '\n') };
}

/** `current` with the file as a block: `# <name>`, a blank line, the file's text. A blank line separates it from what was there. */
export function appendMarkdown(current, name, text) {
  const cur = String(current ?? '');
  const sep = cur === '' || cur.endsWith('\n\n') ? '' : cur.endsWith('\n') ? '\n' : '\n\n';
  return `${cur}${sep}# ${name}\n\n${String(text).trim()}\n`;
}
