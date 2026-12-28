import { MAX_SECTIONS } from './ids.mjs';
import { isBoardKind, isDeckKind, isDocKind, isFilmKind } from './kinds.mjs';

const KIT_RULE = 'Read only CONTRACT.md in the kit; the rest is runtime.';

const DECK_LEAD = `One section is one slide, listed in the order they are shown. The crew works in plan order. shell.html holds the three markers and nothing of the slides: worca wraps them in the stage. Canvas {w:1920,h:1080}. No estHeight. job is at most 24 chars and appears on the slide's tile. Ids /^[a-z][a-z0-9-]{0,31}$/, at most ${MAX_SECTIONS} sections. ${KIT_RULE}`;
const FILM_LEAD = `One section is one scene, listed in the order they play. Give each a "duration" in seconds; the film is their sum. Canvas {w:1920,h:1080,fps:60}. No estHeight. shell.html holds the three markers and nothing of the scenes: worca wraps them in the stage. job is at most 24 chars and appears on the scene's tile and the timeline. Ids /^[a-z][a-z0-9-]{0,31}$/, at most ${MAX_SECTIONS} sections. tokens.css and global.css follow the film rules too: no @keyframes, animation, transition or will-change. ${KIT_RULE}`;

const DECK_BUILDER = `This section is one slide on a fixed 1920×1080 canvas. Root element: <section data-section="<id>" data-label="<job>">. Body text at least 36px, title at least 56px, nothing under 20px, contrast at least 4.5:1, at most 30 words on a live slide. Nothing reaches past the slide's edges: a shape that bleeds off one sits in a wrapper with position:absolute, inset:0 and overflow:hidden, so the slide never grows. Reveals use data-step, motion uses data-deck-anim, and a tagged element has no own animation, transform or clip-path. ${KIT_RULE}`;
const FILM_BUILDER = `This section is one scene on a fixed 1920×1080 canvas. Root element: <div data-section="<id>" data-scene>. index.html is the scene's composed state. script.js runs once with (root, S). Build everything on S.tl and S.onFrame, with S.dur as your length. The film seeks in any order: never setTimeout, setInterval, requestAnimationFrame, Date, performance.now, Math.random, fetch, await, gsap.from, CSS animations or transitions, will-change, video or audio. Initial states with S.tl.set(el, {…}, 0), then .to(). ${KIT_RULE}`;

const DOC_KIT_RULE = 'Read CONTRACT.md in the kit, and its worca-look/ files when the look is worca\'s.';
const DOC_LEAD = `One section is one part of the document: an <h2> and what it covers, listed in reading order. The crew works in plan order. shell.html holds the title block (title, subtitle, date, authors) above <!--worca:sections-->, and no slots: worca places the sections in plan order and, with "toc", puts the contents list it makes from their headings first. "page" is "A4" or "Letter": the size the brief names, else "A4". "toc" is true unless the document is too short to need a contents list; "numbered" numbers the headings. Parts are html and css: a document runs no script, and there is no global.js. \`estHeight\` in px on every section. Write no \`canvas\`: worca sets it from "page". job is at most 24 chars. Ids /^[a-z][a-z0-9-]{0,31}$/, at most ${MAX_SECTIONS} sections. ${DOC_KIT_RULE}`;
const DOC_BUILDER = `This section is one part of a document, read on screen and printed. Root element: <section data-section="<id>">. Every <h2> and <h3> has an id that starts with your section id and a hyphen: worca's contents list links to it. Open with one <h2>; an <h3> never comes before it. Charts and diagrams are static inline <svg> with a viewBox and real text labels, coloured from the chart tokens: no script, no canvas, no picture of a chart. A figure, a table row and a callout never break across a printed page. Real content: plausible names, numbers and sources, never lorem ipsum. Numbers in a table or a chart label get font-variant-numeric: tabular-nums. ${DOC_KIT_RULE}`;
const DOC_SHELL_RULE = 'Shell rules: a `<head>` element, then exactly one `<!--worca:head-->` inside `<head>`, one `<!--worca:sections-->` in `<body>` and one `<!--worca:foot-->` at the end of `<body>`. No slots and nothing of the sections: the title block goes above `<!--worca:sections-->`, where worca places the sections in plan order. The assembler refuses a shell that breaks these rules (BAD_SHELL) at the end of a paid round.';
const DOC_SHAPE = '{"v":1,"kind":"document","title":"…","page":"A4","toc":true,"numbered":false,"notes":"…","sections":[{"id":"summary","job":"Summary","brief":"…","parts":["html","css"],"estHeight":900}]}';

const DECK_SHAPE = '{"v":1,"kind":"pitch","title":"…","canvas":{"w":1920,"h":1080},"notes":"…","sections":[{"id":"title","job":"Title","brief":"…","parts":["html","css"]}]}';
const FILM_SHAPE = '{"v":1,"kind":"video","title":"…","canvas":{"w":1920,"h":1080,"fps":60},"notes":"…","sections":[{"id":"open","job":"Open","brief":"…","parts":["html","css","js"],"duration":6}]}';
const FILM_SHAPE_SAY = FILM_SHAPE.replace('"brief":"…"', () => '"brief":"…","say":"…"');

const LEAD_LINES = new Map([
  ['presentation', Object.freeze(['This design is a presentation. Build the argument the brief asks for, one claim per slide.'])],
  ['pitch', Object.freeze(['This design is a pitch deck. The usual arc is problem, why now, product, how it works, traction, market, business model, competition, team, ask. Follow the brief where it differs.'])],
  ['video', Object.freeze(['This design is a video made of HTML and JavaScript, with no sound. Hit the length the brief names within one second.'])],
  ['document', Object.freeze(['This design is a document: a report, an analysis, an architecture document or what the brief asks for. It is read on screen and printed.'])],
]);

const seconds = (x) => Number(x.toFixed(2));
const durationOf = (s) => (Number.isFinite(s?.duration) ? s.duration : 0);

export function boardShellRule(kind) {
  if (!isBoardKind(kind)) return '';
  const unit = isFilmKind(kind) ? 'scene' : 'slide';
  return `Shell rules: a \`<head>\` element, then exactly one \`<!--worca:head-->\` inside \`<head>\`, one \`<!--worca:sections-->\` in \`<body>\` and one \`<!--worca:foot-->\` at the end of \`<body>\`. No slots and nothing of the ${unit}s: worca wraps them in the stage. The assembler refuses a shell that breaks these rules (BAD_SHELL) at the end of a paid round.`;
}

export function boardPlanShape(kind, { sound = false } = {}) {
  if (isDeckKind(kind)) return DECK_SHAPE;
  if (isFilmKind(kind)) return sound === true ? FILM_SHAPE_SAY : FILM_SHAPE;
  return '';
}

export function docShellRule() {
  return DOC_SHELL_RULE;
}

export function docPlanShape() {
  return DOC_SHAPE;
}

export function leadKindBlock(kind) {
  if (isDeckKind(kind)) return DECK_LEAD;
  if (isFilmKind(kind)) return FILM_LEAD;
  if (isDocKind(kind)) return DOC_LEAD;
  return '';
}

export function builderKindBlock(kind) {
  if (isDeckKind(kind)) return DECK_BUILDER;
  if (isFilmKind(kind)) return FILM_BUILDER;
  if (isDocKind(kind)) return DOC_BUILDER;
  return '';
}

export function leadKindLines(kind, { sound = null } = {}) {
  if (isFilmKind(kind) && sound && typeof sound === 'object') {
    return [`This design is a video made of HTML and JavaScript. worca adds a voice${sound.music === true ? ' and music' : ''}. Aim at the length the brief names.`];
  }
  return [...(LEAD_LINES.get(kind) ?? [])];
}

export function builderKindLines({ kind, plan, section, clip = null } = {}) {
  if (!(isBoardKind(kind) || isDocKind(kind)) || typeof section?.id !== 'string') return [];
  const list = Array.isArray(plan?.sections) ? plan.sections : [];
  const i = list.findIndex((s) => s?.id === section.id);
  if (i < 0) return [];
  if (isDeckKind(kind)) return [`Slide ${i + 1} of ${list.length}.`];
  if (isDocKind(kind)) return [`Part ${i + 1} of ${list.length}.`, `Printed page: ${plan.page}.`];
  const start = list.slice(0, i).reduce((t, s) => t + durationOf(s), 0);
  const own = durationOf(list[i]);
  const total = list.reduce((t, s) => t + durationOf(s), 0);
  const timing = [
    `Scene ${i + 1} of ${list.length}: ${seconds(start)}s to ${seconds(start + own)}s of a ${seconds(total)}s film.`,
    `S.dur is ${seconds(own)}.`,
  ];
  if (!clip) return timing;
  return [
    ...timing,
    `The voice speaks in this scene from ${seconds(clip.at)}s to ${seconds(clip.at + clip.seconds)}s. Each sentence and when it starts:`,
    ...(Array.isArray(clip.cues) ? clip.cues : []).map((cue) => `- ${seconds(cue.t)}s "${cue.text}"`),
    'Time what appears to these sentences. Never show a whole spoken sentence as text.',
  ];
}
