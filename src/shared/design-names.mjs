export const DESIGN_KIND_LABELS = Object.freeze({ web: 'Web page', presentation: 'Presentation', pitch: 'Pitch deck', video: 'Video', document: 'Document' });
export const DECK_KINDS = Object.freeze(['presentation', 'pitch']);
export function isDeckKind(kind) {
  return DECK_KINDS.includes(kind);
}
export function isBoardKind(kind) {
  return isDeckKind(kind) || kind === 'video';
}
export const SECTION_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
// Why: The preview bridge has its own copy of this cap: raised here alone, it refuses a bigger design.
export const MAX_SECTIONS = 40;

export const OPEN_BUILD_STATUSES = Object.freeze(['planning', 'building', 'integrating', 'paused']);
export const LIVE_BUILD_STATUSES = Object.freeze(['planning', 'building', 'integrating']);
export const END_BUILD_STATUSES = Object.freeze(['done', 'stopped', 'error', 'interrupted']);
export const CONTINUABLE_BUILD_STATUSES = Object.freeze(['paused', 'interrupted', 'stopped', 'error']);

export const PDF_KINDS = Object.freeze(['presentation', 'pitch', 'document']);
export const DESIGN_FAST_LABEL = 'up to 12';
export const DESIGN_FAST_DEFAULT = true;
export const DESIGN_PICTURES_DEFAULT = true;
export const DESIGN_PICTURE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const DESIGN_ENGINE_NAMES = Object.freeze(['claude', 'codex', 'copilot', 'cursor', 'gemini', 'opencode', 'qwen']);
export const DESIGN_AGENT_LABELS = Object.freeze({ lead: 'Lead', builder: 'Builders' });

const STEM_MAX = 60;
const EDGES = /^[.\-_ ]+|[.\-_ ]+$/g;
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/;

export function exportStem(title) {
  const ascii = String(title ?? '').normalize('NFKD').replace(/[^\x20-\x7e]/g, '').toLowerCase();
  const slug = ascii.replace(/[^a-z0-9._-]+/g, '-').replace(EDGES, '');
  const stem = slug.slice(0, STEM_MAX).replace(EDGES, '') || 'file';
  return RESERVED.test(stem) ? `file-${stem}` : stem;
}

const TITLE_MAX = 60;

export function titleFromBrief(text) {
  const line = String(text ?? '').trim().split(/\r?\n/, 1)[0];
  const end = line.search(/[.!?](\s|$)/);
  let title = end >= 0 ? line.slice(0, end) : line;
  if (title.length > TITLE_MAX) {
    const space = title.lastIndexOf(' ', TITLE_MAX);
    title = space > 0 ? title.slice(0, space) : title.slice(0, TITLE_MAX);
  }
  return title.replace(/[\s,;:]+$/, '');
}
