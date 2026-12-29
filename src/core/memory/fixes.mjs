import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { firstLine } from '../../shared/error-text.mjs';
import { isObj } from '../../shared/is.mjs';
import { redactHead } from '../ask/redact.mjs';
import { writeFileAtomic } from '../fs-atomic.mjs';
import { lockdownFor } from '../graph/agent-lockdown.mjs';
import { parseJsonOr } from '../json-file.mjs';
import { inRealFolder, notThere, removeTreeEntry } from '../real-folder.mjs';
import { PASSES, readRegularText } from '../regular-file.mjs';
import { maskKeys } from '../secret-scan.mjs';
import { fixLine, readList } from './list.mjs';

const EVERYWHERE = 'everywhere';
const FIX_FOLDER = 'memory-fix';
const NAME_MAX_CHARS = 80;
const FILE_MAX_KB = 64;
const FIXES_MAX = 20;
const OLD_SHOWN_CHARS = 160;
const NOT_A_FILE = 'The file with the fixes is not a normal file.';
const SAY = {
  EINVAL: NOT_A_FILE,
  ELOOP: NOT_A_FILE,
  EFBIG: `The file with the fixes is larger than ${FILE_MAX_KB} KB.`,
  notAList: 'The file with the fixes is not a valid list.',
  tooMany: `The file with the fixes holds more than ${FIXES_MAX} of them.`,
  noOld: 'A fix needs the line that is wrong.',
};

function fileNameOf(executionId) {
  const id = String(executionId);
  const name = id.replace(/[^\w-]+/g, '-').slice(0, NAME_MAX_CHARS);
  const hash = createHash('sha256').update(id).digest('hex').slice(0, 12);
  return `${name}-${hash}.json`;
}

export const fixFileFor = (pipelineDir, executionId) => join(pipelineDir, FIX_FOLDER, fileNameOf(executionId));

export function fixersAmong(steps, stepper) {
  const labels = new Map((stepper?.graph?.nodes || []).map(({ id, label }) => [id, label]));
  return (steps || []).filter(({ agentKey }) => agentKey && !lockdownFor(agentKey)).map(({ key, nodeId, agentKey }) => ({ executionId: key, by: labels.get(nodeId) || agentKey }));
}

export function notFixedText({ by, old, say }) {
  const line = old ? ` ("${redactHead(maskKeys(old.replace(/\s+/g, ' ').trim()), OLD_SHOWN_CHARS)}")` : '';
  return `${by} could not fix a line of the memory${line}: ${say}`;
}

async function fixesIn(path) {
  let text;
  try { text = await readRegularText(path, { maxBytes: FILE_MAX_KB * 1024 }); } catch (err) {
    if (err?.code === 'ENOENT') return null;
    const say = SAY[err?.code] ?? `The file with the fixes cannot be read (${err?.code || firstLine(err, 200)}).`;
    return PASSES.has(err?.code) ? { wait: say } : { say };
  }
  const fixes = parseJsonOr(text, null);
  if (!Array.isArray(fixes)) return { say: SAY.notAList };
  return fixes.length > FIXES_MAX ? { say: SAY.tooMany } : { fixes };
}

function holds(where, { id, rev }) {
  try { return readList(where).lines.some((line) => line.id === id && line.rev === rev); } catch { return false; }
}

const changedList = ({ line, undo }, projectKeys) => undo[0]?.where ?? projectKeys.find((key) => holds(key, line)) ?? EVERYWHERE;

async function make(fix, by, projectKeys) {
  const old = isObj(fix) && typeof fix.old === 'string' ? fix.old : '';
  if (!old.trim()) return { say: SAY.noOld };
  try {
    const out = await fixLine(projectKeys, { old, now: fix.now, why: fix.why, by });
    if (out.refused === 'busy') return { old, wait: out.say };
    return out.refused ? { old, say: out.say } : { scope: changedList(out, projectKeys) };
  } catch (err) {
    return { old, wait: firstLine(err, 200) };
  }
}

async function takeFile(folder, { executionId, by }, projectKeys, found) {
  const name = fileNameOf(executionId);
  const note = (list, say, old = null) => list.push({ executionId, by, old, say });
  const read = await fixesIn(folder.at(name));
  if (!read) return true;
  if (read.wait) { note(found.waiting, read.wait); return false; }
  if (read.say) note(found.refused, read.say);
  const { fixes = [] } = read;
  for (const [i, fix] of fixes.entries()) {
    const { scope, wait, say, old } = await make(fix, by, projectKeys);
    if (wait) {
      note(found.waiting, wait, old);
      if (i) await writeFileAtomic(folder.at(name), JSON.stringify(fixes.slice(i)));
      return false;
    }
    if (scope) found.fixed.push({ executionId, scope });
    else note(found.refused, say, old);
  }
  await removeTreeEntry(folder, name);
  return true;
}

async function takeFiles(folder, steps, projectKeys, found) {
  for (const step of steps) {
    try {
      if (!(await takeFile(folder, step, projectKeys, found))) return;
    } catch (err) {
      found.refused.push({ ...step, old: null, say: `The file with the fixes could not be put away (${err?.code || firstLine(err, 200)}).` });
    }
  }
}

async function removeFilesOfNoStep(folder, steps) {
  const known = new Set(steps.map(({ executionId }) => fileNameOf(executionId)));
  for (const name of await readdir(folder.at())) {
    if (!known.has(name)) await removeTreeEntry(folder, name).catch(() => {});
  }
}

export async function collectFixes({ pipelineDir, projectKeys, steps, leftOver = false }) {
  const found = { fixed: [], refused: [], waiting: [] };
  const folder = join(pipelineDir, FIX_FOLDER);
  try {
    await inRealFolder(pipelineDir, folder, async (real) => {
      await takeFiles(real, steps, projectKeys, found);
      if (leftOver) await removeFilesOfNoStep(real, steps);
    }, { create: false });
  } catch (err) {
    if (!notThere(err)) found.refused.push({ executionId: null, by: 'Worca', old: null, say: `The folder ${folder} cannot be read (${err?.code || firstLine(err, 200)}).` });
  }
  return found;
}
