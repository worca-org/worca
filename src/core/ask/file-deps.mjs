import { existsSync } from 'node:fs';
import { join, isAbsolute, resolve, relative, dirname, basename } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { isWithin, realOnDisk, realOrNullSync } from '../fs-scope.mjs';
import { DESIGN_ID_RE } from '../design/ids.mjs';
import { createAskFileReader } from './file-reader.mjs';
import { lockedChatEngine } from '../model-env.mjs';
import { ENGINES, chatEnginesTaking } from '../../shared/engine-switch.mjs';

export { AskFileError, ASK_FILE_LIMITS, createAskFileReader } from './file-reader.mjs';

const THREAD_RE = /^ask_[0-9a-f]{8}$/;
const MESSAGE_RE = /^askm_[0-9a-f]{8}$/;
const DESIGN_OUTSIDE = "outside this chat's files";
const SKILLS_OUTSIDE = "outside this chat's worktrees, attachments and memory and this turn's skills";

const normalAbs = (p) => typeof p === 'string' && isAbsolute(p) && resolve(p) === p;

function projectRootOk(home, p) {
  const fits = (hm, q) => dirname(q) === join(hm, 'projects') || (!isWithin(q, hm) && !isWithin(hm, q));
  const homes = [home, realOnDisk(home)];
  return [p, realOnDisk(p)].every((q) => homes.every((hm) => fits(hm, q)));
}

function designRootsOf(home, design) {
  if (!design || typeof design !== 'object' || Array.isArray(design)) return [];
  const w = design.workDir;
  const p = design.projectDir;
  if (!normalAbs(w) || !DESIGN_ID_RE.test(basename(dirname(w))) || w !== join(home, 'design', basename(dirname(w)), 'work')) return [];
  return normalAbs(p) && projectRootOk(home, p) ? [w, p] : [w];
}

export function askFileRoots({ home = worcaHome(), threadId, skillRoot = null, design = null } = {}) {
  if (typeof threadId !== 'string' || !THREAD_RE.test(threadId)) return [];
  const roots = [...designRootsOf(home, design), join(home, 'ask', threadId, 'wt'), join(home, 'ask', threadId, 'att'), join(home, 'ask', 'memory')];
  if (typeof skillRoot === 'string' && isAbsolute(skillRoot) && resolve(skillRoot) === skillRoot
    && dirname(skillRoot) === join(home, 'ask', threadId, 'skills') && MESSAGE_RE.test(basename(skillRoot))) roots.push(skillRoot);
  return roots;
}

function rootPins(home, roots) {
  const ask = join(home, 'ask');
  const askReal = realOrNullSync(ask);
  return roots.map((r) => (isWithin(r, ask) ? askReal && join(askReal, relative(ask, r)) : realOrNullSync(r) ?? r));
}

function designFromEnv(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export function defaultFileDeps({ threadId = null, env = process.env, signal = null } = {}) {
  if (!env || !lockedChatEngine(env.WORCA_ASK_ENGINE)) return {};
  const chat = ENGINES[env.WORCA_ASK_ENGINE].chat;
  const home = worcaHome();
  const design = designFromEnv(env.WORCA_ASK_DESIGN_ROOTS);
  const skillRoot = env.WORCA_ASK_SKILL_ROOT || null;
  const missing = new Set(designRootsOf(home, design).filter((p) => !existsSync(p)));
  const roots = askFileRoots({ home, threadId, skillRoot, design }).filter((r) => !missing.has(r));
  const outsideText = !roots.length ? undefined : designRootsOf(home, design).length ? DESIGN_OUTSIDE
    : skillRoot && roots.at(-1) === skillRoot ? SKILLS_OUTSIDE : undefined;
  return { engine: env.WORCA_ASK_ENGINE, chatImages: chat.images === true, chatPdfs: chat.pdfs === true,
    mediaElsewhere: (what) => `${chatEnginesTaking(what)} chats can`,
    files: createAskFileReader({ roots, pinned: rootPins(home, roots), ...(outsideText ? { outsideText } : {}), signal }) };
}
