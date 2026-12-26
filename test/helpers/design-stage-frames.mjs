import * as M from '../../ui/public/design/stage-model.mjs';

export const DID = 'd_000000000001';
export const BID = 'b_000000000001';
export const A1 = 'a_0000000a';
export const A2 = 'a_0000000b';
export const LEAD = 'a_0000000f';

const SECTION_PATH = /^sections\/([a-z][a-z0-9-]{0,31})\/(index\.html|style\.css|script\.js)$/;
const SECTION_PARTS = { 'index.html': 'html', 'style.css': 'css', 'script.js': 'js' };
const GLOBAL_PATHS = new Set(['tokens.css', 'global.css']);
const FILE_TEXT_MAX = 262144;

let seq = 0;
const envelope = (type) => ({ type, designId: DID, buildId: BID, seq: ++seq, ts: 1 });
const capitalise = (id) => id.charAt(0).toUpperCase() + id.slice(1);

function target(path) {
  if (GLOBAL_PATHS.has(path)) return { sectionId: null, part: 'css' };
  const m = SECTION_PATH.exec(String(path));
  return m ? { sectionId: m[1], part: SECTION_PARTS[m[2]] } : { sectionId: null, part: null };
}

export const stats = (o = {}) => ({
  agentsNow: 0, agentsTotal: 1, sectionsDone: 0, sectionsPlanned: 0, failed: 0, layers: 0,
  costUsd: 0, estimatedUsd: 0, costKnown: true, elapsedMs: 0, ...o,
});

export const build = (status = 'building', o = {}) => ({
  ...envelope('design-build'), status, round: 1, kind: 'first', reason: null, waiting: 0, ...o, stats: stats(o.stats),
});

export const plan = (sections, o = {}) => ({
  ...envelope('design-plan'),
  planRev: 1,
  canvas: { w: 1440 },
  sections: sections.map((s) => (typeof s === 'string'
    ? { id: s, job: capitalise(s), status: 'planned', estHeight: 600, parts: ['html', 'css'], agentId: null, summary: '' }
    : s)),
  ...o,
});

export const agent = (id, status, o = {}) => ({
  ...envelope('design-agent'),
  agentId: id, role: 'builder', job: 'Hero', sectionId: 'hero', status, engine: 'claude', model: 'mock', tool: null,
  tokens: { in: 0, out: 0, cr: 0, cw: 0 }, costUsd: null, estimatedUsd: 0, costKnown: true, error: null,
  ...o,
});

export const section = (id, status, o = {}) => ({
  ...envelope('design-section'), sectionId: id, status, agentId: null, summary: '', ...o,
});

export const delta = (path, rev, at, text, o = {}) => {
  const { del = 0, ...rest } = o;
  return { ...envelope('design-delta'), agentId: A1, path, ...target(path), rev, splice: { at, del, text }, ...rest };
};

export const file = (path, rev, text, o = {}) => {
  const bytes = Buffer.byteLength(text, 'utf8');
  const frame = { ...envelope('design-file'), path, ...target(path), rev, sha256: '0'.repeat(64), bytes };
  if (bytes <= FILE_TEXT_MAX) frame.text = text;
  return { ...frame, ...o };
};

export const snapshot = (o = {}) => ({
  type: 'design-snapshot', designId: DID, buildId: BID, seq, ts: 1,
  build: { status: 'building', round: 1, kind: 'first', reason: null, waiting: 0, stats: stats() },
  plan: { planRev: 0, canvas: null, sections: [] },
  sections: [], agents: [], questions: [], drafts: [],
  ...o,
});

export const applied = (id, o = {}) => ({
  t: 'applied', id, rev: 1, added: 1, layers: 0, tail: null, marks: [], overflow: false, ...o,
});

export const rects = (list, o = {}) => ({
  t: 'rects', scrollX: 0, scrollY: 0, vw: 1440, vh: 900, docH: 4000,
  sections: list.map(([id, x, y, w, h]) => ({ id, rect: [x, y, w, h] })),
  ...o,
});

export function run(state, steps, now = 0) {
  const effects = [];
  let s = state;
  for (const step of steps) {
    let r;
    if (step.type !== undefined) r = M.reduceFrame(s, step, now);
    else if (step.t !== undefined) r = M.reduceBridge(s, step, now);
    else if (step.user !== undefined) r = M.reduceUser(s, step.user, now);
    else throw new TypeError(`run: a step needs .type, .t or .user: ${JSON.stringify(step)}`);
    s = r.state;
    effects.push(...r.effects);
  }
  return { state: s, effects };
}
