// src/shared/design-names.mjs
// Design P6 (L6.9, L6.12): the names the browser and the server share. It loads nothing, so the export dialog shows
// the very file name the server sends, the Library uses the same kind labels, and the stage reads a section id, a kind
// and a build status as the server does.

export const DESIGN_KIND_LABELS = Object.freeze({ web: 'Web page', presentation: 'Presentation', pitch: 'Pitch deck', video: 'Video', document: 'Document' });
export const DECK_KINDS = Object.freeze(['presentation', 'pitch']);
/** Whether `kind` is a slide deck (`presentation` or `pitch`). */
export function isDeckKind(kind) {
  return DECK_KINDS.includes(kind);
}
/** Whether `kind` builds as a board of 1920×1080 tiles: a deck or a film (`video`). */
export function isBoardKind(kind) {
  return isDeckKind(kind) || kind === 'video';
}
// A section's id names its folder, its element and its files. The preview bridge is a classic script that can load
// nothing: it keeps its own copy of this rule and of the cap below.
export const SECTION_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
// Why: The preview bridge has its own copy of this cap: raised here alone, it refuses a bigger design.
export const MAX_SECTIONS = 40;

// The build statuses by what they mean for a round. `planning` to `paused` are open, the others are its end.
/** A build in one of these is still running or can resume: `paused` is open, `interrupted` is not. */
export const OPEN_BUILD_STATUSES = Object.freeze(['planning', 'building', 'integrating', 'paused']);
/** A build in one of these has agents at work: the open ones less `paused`. */
export const LIVE_BUILD_STATUSES = Object.freeze(['planning', 'building', 'integrating']);
/** A build in one of these has ended its round. */
export const END_BUILD_STATUSES = Object.freeze(['done', 'stopped', 'error', 'interrupted']);
/** Build statuses a Continue (the Resume button) picks up; `done` too, but only with reason `partial`. */
export const CONTINUABLE_BUILD_STATUSES = Object.freeze(['paused', 'interrupted', 'stopped', 'error']);

// The kinds that print to PDF: the export menu and the server's PDF dispatcher both read this one list.
export const PDF_KINDS = Object.freeze(['presentation', 'pitch', 'document']);
// M6: the Build fast label when the switch is on.
export const DESIGN_FAST_LABEL = 'up to 12';
// Build fast on a new design: on, until the person turns it off (the start composer's switch and the store agree).
export const DESIGN_FAST_DEFAULT = true;
// Pictures on a new design (SPEC D7): on, until the person turns the switch off; it takes effect once the image
// service is set up (the gear's switch and the store agree).
export const DESIGN_PICTURES_DEFAULT = true;
// A made picture's name (SPEC D8): the kit command, the desk and the store check it alike; it names the file too.
export const DESIGN_PICTURE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
// The engines Design builds on (core/design/engines.mjs DESIGN_ENGINES, gate not `refused`, the mock left out): the
// Models page lists a Design lead and Design builders row for each.
export const DESIGN_ENGINE_NAMES = Object.freeze(['claude', 'codex', 'copilot', 'cursor', 'gemini', 'opencode', 'qwen']);
// Design's two agents, as the pills and the Models page name them.
export const DESIGN_AGENT_LABELS = Object.freeze({ lead: 'Lead', builder: 'Builders' });

const STEM_MAX = 60;
const EDGES = /^[.\-_ ]+|[.\-_ ]+$/g;
// Windows reserves these names with any extension too, and the stem also names the zip's top folder.
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/;

/**
 * One safe file stem on every OS: printable ASCII after NFKD, lower case, `[a-z0-9._-]` with runs of anything else
 * as `-`, no `.-_ ` at either end, at most 60 chars, `file` when nothing is left, and `file-` ahead of a reserved name.
 * @param {string} title
 * @returns {string}
 */
export function exportStem(title) {
  const ascii = String(title ?? '').normalize('NFKD').replace(/[^\x20-\x7e]/g, '').toLowerCase();
  const slug = ascii.replace(/[^a-z0-9._-]+/g, '-').replace(EDGES, '');
  const stem = slug.slice(0, STEM_MAX).replace(EDGES, '') || 'file';
  return RESERVED.test(stem) ? `file-${stem}` : stem;
}

const TITLE_MAX = 60;

/**
 * A new design's name from its brief, never from a model (L6.13, SPEC L30): the first line, cut at the end of its first
 * sentence; past 60 characters cut at the last space at or before the 60th, else at 60; no trailing `,;:` or space.
 * @param {unknown} text
 * @returns {string}
 */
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
