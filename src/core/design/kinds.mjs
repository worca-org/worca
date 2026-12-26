import { DECK_KINDS, isBoardKind, isDeckKind } from '../../shared/design-names.mjs';
import { documentCss } from './doc-kind.mjs';

export { DECK_KINDS, isBoardKind, isDeckKind };

const KIT_FOLDERS = new Map([['web', 'web'], ['presentation', 'deck'], ['pitch', 'deck'], ['video', 'video'], ['document', 'document']]);
const KIT_SCRIPTS = new Map([
  ['deck', Object.freeze(['deck-stage.js', 'deck-pipeline.js', 'deck-enhance.js'])],
  ['video', Object.freeze(['gsap.min.js', 'film.js'])],
]);

export function isFilmKind(kind) {
  return kind === 'video';
}

export function isDocKind(kind) {
  return kind === 'document';
}

export function usesSlots(kind) {
  return kind === 'web';
}

export function stagesKitEachDrive(kind) {
  return isBoardKind(kind) || isDocKind(kind);
}

export function kitFolder(kind) {
  return KIT_FOLDERS.get(kind) ?? null;
}

export function kitScriptNames(kind) {
  return [...(KIT_SCRIPTS.get(kitFolder(kind)) ?? [])];
}

const DECK_HEAD = '<style>deck-stage:not(:defined){visibility:hidden}</style>';

export const FILM_BASE_CSS = 'html,body{margin:0;height:100%;overflow:hidden;background:#000}'
  + '[data-film]{position:absolute;left:0;top:0;width:1920px;height:1080px;overflow:hidden;transform-origin:0 0;background:#000;visibility:hidden}'
  + '[data-scene]{position:absolute;inset:0;width:1920px;height:1080px;overflow:hidden;box-sizing:border-box}'
  + '[data-film-bar]{position:fixed;left:0;right:0;bottom:0;height:6px;background:rgba(255,255,255,.18);cursor:pointer}'
  + '[data-film-bar] i{display:block;height:100%;width:0;background:#fff}';

export function kindHead({ kind, mode, plan } = {}) {
  if (mode === 'build') return '';
  if (isDeckKind(kind)) return DECK_HEAD;
  if (isFilmKind(kind)) return `<style>${FILM_BASE_CSS}</style>`;
  if (isDocKind(kind)) return `<style data-worca-doc>${documentCss({ page: plan?.page, numbered: plan?.numbered === true, title: plan?.title })}</style>`;
  return '';
}

export function thumbStillCss(kind) {
  if (isDeckKind(kind)) return 'deck-stage:not(:defined){visibility:visible!important;display:block}';
  if (isFilmKind(kind)) return '[data-film]{visibility:visible!important}[data-scene]~[data-scene]{display:none!important}';
  return '';
}

export function wrapFills({ kind, mode, fills, toc = '' } = {}) {
  if (mode === 'build') {
    if (isDeckKind(kind)) return `<deck-stage data-worca-board width="1920" height="1080">${fills}<!--worca:sections--></deck-stage>`;
    if (isFilmKind(kind)) return `<div data-film data-worca-board>${fills}<!--worca:sections--></div>`;
    if (isDocKind(kind)) return `${fills}<!--worca:sections-->`;
    return fills;
  }
  if (isDeckKind(kind)) return `<deck-stage width="1920" height="1080"${mode === 'run' ? ' no-rail' : ''}>\n${fills}\n</deck-stage>`;
  if (isFilmKind(kind)) return `<div data-film>\n${fills}\n</div>`;
  if (isDocKind(kind)) return `${toc}${fills}`;
  return fills;
}

const JSON_LT = '\\u003c';

export function filmPlanScript({ plan, mode, embedded = false } = {}) {
  const canvas = plan?.canvas ?? {};
  const sections = Array.isArray(plan?.sections) ? plan.sections.filter((s) => typeof s?.id === 'string') : [];
  const json = JSON.stringify({
    w: canvas.w, h: canvas.h, fps: canvas.fps, embedded: mode === 'run' || embedded === true,
    scenes: sections.map(({ id, duration }) => ({ id, duration })),
  });
  return `window.FILM_PLAN=${json.replace(/</g, () => JSON_LT)};`;
}

export const BOARD_SCALE = 'transform';

const S = 'var(--worca-board-s,.178)';
const SCALES = new Map([
  ['transform', `transform:scale(${S})!important;transform-origin:0 0!important;zoom:1!important`],
  ['zoom', `zoom:${S}!important;transform:none!important`],
]);

export function boardCss(scale = BOARD_SCALE) {
  const scaling = SCALES.get(scale);
  if (!scaling) throw new TypeError(`boardCss: unknown scale ${String(scale)}`);
  return [
    'html,body{margin:0;min-height:100%;overflow-x:hidden;background:var(--worca-board-bg,#101217)}',
    '[data-worca-board]{display:grid!important;position:static!important;box-sizing:border-box;width:auto!important;height:auto!important;'
      + 'visibility:visible!important;opacity:1!important;'
      + 'padding:var(--worca-board-pad,16px) var(--worca-board-pad,16px) var(--worca-board-pad-b,76px);gap:var(--worca-board-gap,12px);'
      + `justify-content:center;align-content:start;grid-template-columns:repeat(var(--worca-board-cols,3),calc(1920px*${S}));`
      + `grid-auto-rows:calc(1080px*${S})}`,
    '[data-worca-board]>*{box-sizing:border-box!important;width:1920px!important;height:1080px!important;margin:0!important;'
      + 'position:relative!important;inset:auto!important;overflow:hidden!important;justify-self:start;align-self:start;'
      + `opacity:1!important;visibility:visible!important;border-radius:calc(var(--worca-board-r,8px)/${S});${scaling}}`,
    '[data-worca-board]>[data-worca-slot]{background:#0B0D11}',
    '[data-worca-board] [data-step],[data-worca-board] [data-deck-anim]{opacity:1!important;visibility:visible!important;animation:none!important}',
    '[data-worca-board] [data-deck-caption]{display:none!important}',
  ].join('\n');
}
