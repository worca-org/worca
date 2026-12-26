export const MEDIA_TOOL_NEEDS = Object.freeze({
  promoCapture: Object.freeze(['chrome']),
  promoRender: Object.freeze(['chrome', 'ffmpeg']),
});

const TOOL_LABEL = Object.freeze({ chrome: 'Chrome (or Chromium / Edge)', ffmpeg: 'ffmpeg' });

const FIND_TOOLS_URL = new URL('../../../assets/promo-kit/tools/find-tools.mjs', import.meta.url);

export async function loadFindTools() {
  return import(FIND_TOOLS_URL.href);
}

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

export async function mediaToolProblems(nodeCtx, { mocked = false, tools = null, platform = process.platform } = {}) {
  const needs = new Map();
  for (const nc of Object.values(isObject(nodeCtx) ? nodeCtx : {})) {
    if (!isObject(nc) || (nc.kind !== 'agent' && nc.kind !== 'script')) continue;
    const wanted = Object.hasOwn(MEDIA_TOOL_NEEDS, nc.key) ? MEDIA_TOOL_NEEDS[nc.key] : null;
    if (!wanted) continue;
    if (mocked && (nc.kind === 'agent' || isObject(nc.mock))) continue;
    const name = (isObject(nc.meta) && typeof nc.meta.displayName === 'string' && nc.meta.displayName) || nc.key;
    for (const tool of wanted) {
      if (!needs.has(tool)) needs.set(tool, []);
      if (!needs.get(tool).includes(name)) needs.get(tool).push(name);
    }
  }
  if (!needs.size) return [];
  const { findChrome, findFfmpeg, toolHints } = tools || await loadFindTools();
  const found = { chrome: () => findChrome(), ffmpeg: () => findFfmpeg() };
  const hints = toolHints(platform) || {};
  const lines = [];
  for (const tool of ['chrome', 'ffmpeg']) {
    if (!needs.has(tool) || found[tool]()) continue;
    const who = needs.get(tool).map((n) => `"${n}"`).join(', ');
    lines.push(`${who} need${needs.get(tool).length === 1 ? 's' : ''} ${TOOL_LABEL[tool]}: none found on this machine. ${hints[tool] || ''}`.trimEnd());
  }
  return lines;
}
