export const LOOK_SOURCES = Object.freeze(['brief', 'project', 'skill', 'worca']);

export const LOOK_LINE = 'Look source: <brief|project|skill|worca> — <why>';

const MAX_READ = 64 * 1024;
const MAX_WHY = 300;
const LABEL = /^\s*(?:[-*+]\s+|#{1,6}\s+)?(?:\*\*|__|\*|_)?look source(?:\*\*|__|\*|_)?\s*:(?:\*\*|__|\*|_)?(.*)$/i;
const WORD = /^\s*[*_`]*([^\s*_`:—–-]*)[*_`]*(.*)$/;
const WHY = /^\s*[—–:-]\s*(.*)$/;

export function readLookSource(text, { hasProject = true } = {}) {
  const refuse = (error) => ({ ok: false, errors: [error] });
  if (typeof text !== 'string') return refuse(`brand.md was not written: its first line is "${LOOK_LINE}"`);
  const lines = [];
  for (const line of text.slice(0, MAX_READ).split(/\r?\n/)) {
    const m = LABEL.exec(line);
    if (m) lines.push(m[1]);
  }
  if (lines.length === 0) return refuse(`brand.md has no "Look source:" line: write "${LOOK_LINE}" as its first line`);
  if (lines.length > 1) return refuse(`brand.md has ${lines.length} "Look source:" lines: keep one`);
  const [, word, rest] = WORD.exec(lines[0]);
  const source = word.toLowerCase();
  if (!LOOK_SOURCES.includes(source)) {
    return refuse(`brand.md: Look source must be brief, project, skill or worca, found ${JSON.stringify(word)}`);
  }
  const why = WHY.exec(rest)?.[1].trim().slice(0, MAX_WHY).trim() ?? '';
  if (why === '') return refuse('brand.md: the Look source line says why after the dash');
  if (source === 'project' && !hasProject) {
    return refuse('brand.md: Look source is project, but your task has no Project line: name the brief, a skill or worca');
  }
  return { ok: true, source, why };
}
