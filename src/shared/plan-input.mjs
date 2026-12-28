import { acceptsPlan } from './graph/takes-plan.mjs';

export const RUN_PLAN_MAX_CHARS = 524288;
export const RUN_PLAN_CARD_TEXT_MAX = 32000;
export const RUN_PLAN_FILES_MAX = 8;
export const RUN_PLAN_PATH_MAX = 512;
export const PLAN_ONLY_REQUEST = 'Build the plan of record (your plan input) as written.';

const RUN_ID_RE = /^[0-9a-f]{8}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const TITLE_MAX = 80;
const FIRST_SENTENCE_MAX = 200;
const HEADING_RE = /^\s{0,3}#{1,6}(\s|$)/;

export function planCopyName(sha256) {
  return `worca-plan-${String(sha256).slice(0, 8)}.md`;
}

export function planTitle(text, name) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const t = line.replace(/^[\s#]+/, '').trim();
    if (t) return t.slice(0, TITLE_MAX).trimEnd();
  }
  const bare = (typeof name === 'string' ? name : '').trim().replace(/\.[^.]*$/, '');
  return bare || 'Plan';
}

export function planFirstSentence(text) {
  const para = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const blank = !line.trim();
    if (blank || HEADING_RE.test(line)) {
      if (para.length) break;
      continue;
    }
    para.push(line.trim());
  }
  const joined = para.join(' ').replace(/\s+/g, ' ');
  const m = /^.*?[.!?](?=\s|$)/.exec(joined);
  return (m ? m[0] : joined).slice(0, FIRST_SENTENCE_MAX).trimEnd();
}

export function parsePlanRef(json) {
  let v = json;
  if (typeof json === 'string') {
    try { v = JSON.parse(json); } catch { return null; }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { from, run, path, name, bytes, sha256 } = v;
  if (typeof name !== 'string' || !name) return null;
  if (!Number.isInteger(bytes) || bytes < 0) return null;
  if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256)) return null;
  const goodPath = typeof path === 'string' && !!path;
  if (from === 'run') {
    if (typeof run !== 'string' || !RUN_ID_RE.test(run) || !goodPath) return null;
    return { from, run, path, name, bytes, sha256 };
  }
  if (from === 'file') return goodPath ? { from, path, name, bytes, sha256 } : null;
  if (from === 'text') return { from, name, bytes, sha256 };
  return null;
}

export const RUN_PLAN_ERRORS = Object.freeze({
  workflowPlans: (name) => `"${name}" writes its own plan, so it cannot take one. Pick a workflow that takes a plan, or Auto.`,
  notThere: (id, path) => `The plan is not there: run ${id} has no file "${path}".`,
  archived: (id) => `Run ${id} was archived and its files are gone.`,
  otherProject: 'A plan must come from a run of the same project.',
  notEnded: (id) => `Run ${id} is still working. Its plan can be built once it has ended.`,
  tooLong: (n) => `The plan is too long (${Number(n).toLocaleString('en-US')} characters; the limit is ${RUN_PLAN_MAX_CHARS.toLocaleString('en-US')}).`,
  tooBig: `The plan file is too large to read (the limit is ${RUN_PLAN_MAX_CHARS.toLocaleString('en-US')} characters).`,
  repeat: 'A plan is built once. It cannot repeat on a schedule.',
  tracker: 'A run takes a plan or a tracker task, not both.',
  shape: 'plan must be one of { artifact: { run, path } }, { file } or { text }.',
  artifactShape: 'plan.artifact needs run, an 8-character run id, and path, the file\'s path in that run.',
  filesShape: 'plan.files goes with plan.artifact only: at most 8 file names.',
  filePath: 'A plan file must be a path inside the project, such as plans/billing-page.md.',
  empty: 'The plan is empty.',
  fileNotThere: (path) => `The plan is not there: the project has no file "${path}".`,
  notMember: (key) => `${key} is not a project of this workspace.`,
  noFile: (id, name) => `Run ${id} has no attached file "${name}".`,
  noProject: 'A run with no project takes a plan as text only.',
  withSource: 'A plan goes with prompt or promptMarkdown, not with source.',
  copyGone: 'This scheduled run lost the copy of its plan. Schedule it again.',
  cardText: 'A plan as text is at most 32,000 characters in a proposal. Name a file instead.',
});

export function workflowPlanRefusal(template) {
  if (acceptsPlan(template)) return null;
  return RUN_PLAN_ERRORS.workflowPlans(template && typeof template.name === 'string' ? template.name : '');
}

export function planInputOfCard(cardPlan) {
  const p = cardPlan && typeof cardPlan === 'object' ? cardPlan : {};
  if (p.from === 'run') {
    const files = Array.isArray(p.files) ? p.files : [];
    return { artifact: { run: p.run, path: p.path }, ...(files.length ? { files: [...files] } : {}) };
  }
  if (p.from === 'file') return { file: p.path };
  return { text: p.text };
}
