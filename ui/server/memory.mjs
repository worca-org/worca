import { withProofShown, scanFacts } from '../../src/core/memory/hindsight.mjs';
import { addLine, changeBack, changeLine, forgetLine, readList, textForAgents } from '../../src/core/memory/list.mjs';
import { listProjects } from '../../src/core/project-registry.mjs';
import { PROJECT_KEY_RE } from '../../src/core/store.mjs';
import { HINDSIGHT_WORKFLOW_ID } from '../../src/shared/hindsight.mjs';
import { MEMORY_MAX_LINES } from '../../src/shared/memory-list.mjs';
import { isNoProjectKey } from '../../src/shared/no-project.mjs';

const EVERYWHERE = 'everywhere';
const FIX_FILE = '<run folder>/memory-fix/<agent>.json';
const CHARS_PER_TOKEN = 4;
const CONFLICTS = new Set(['stale', 'gone', 'busy']);
const NOT_FOUND = { status: 404, body: { error: 'project not found', code: 'NOT_FOUND' } };

const answer = (status, body) => ({ status, body });
const refusal = ({ refused, say }, list) => answer(CONFLICTS.has(refused) ? 409 : 422, { error: say, code: refused, list });

function listToShow(where) {
  try { return readList(where); } catch (err) {
    if (err.refused !== 'damaged') throw err;
    return { lines: [], removed: [], max: MEMORY_MAX_LINES, left: [], damaged: err.path };
  }
}

const withoutKeys = (left) => left.map(({ text, why }) => (why === 'secret' ? { why } : { text, why }));
const forPage = async (list) => list && { ...list, lines: await withProofShown(list.lines), left: withoutKeys(list.left) };

function linesOf(where) {
  const { lines, damaged } = listToShow(where);
  return damaged && !lines.length ? null : lines.length;
}

function whatAgentsGet(keys, lists) {
  const text = textForAgents(keys, { reader: 'agent', fixFile: FIX_FILE });
  const lines = lists.reduce((sum, list) => sum + list.lines.length, 0);
  return { text, size: { lines, tokens: Math.round(text.length / CHARS_PER_TOKEN) } };
}

export function createMemory(ctx) {
function emitMemoryChanged(scope) {
  if (scope !== EVERYWHERE && !PROJECT_KEY_RE.test(String(scope ?? ''))) return false;
  try { ctx.broadcast({ type: 'memory-changed', scope }); return true; } catch { return false; }
}

const askMemoryMutation = ({ scope } = {}) => emitMemoryChanged(scope);

const realProjects = async () => (await listProjects()).filter(({ key }) => !isNoProjectKey(key));
const projectOf = async (key) => (await realProjects()).find((project) => project.key === key) ?? null;

function liveScan(key) {
  const entry = ctx.liveScanRun(key);
  if (!entry) return null;
  return { runId: entry.pipelineId ?? null, counts: entry.orch.state?.scan ?? null, size: entry.orch.opts?.scanRuns };
}

async function memoryEverywhere() {
  const everywhere = listToShow(EVERYWHERE);
  const projects = (await realProjects()).map(({ key, name }) => ({ key, name, lines: linesOf(key) }));
  return answer(200, { lists: { everywhere: await forPage(everywhere) }, ...whatAgentsGet([], [everywhere]), projects });
}

async function memoryOfProject(key) {
  if (!await projectOf(key)) return NOT_FOUND;
  const [project, everywhere] = [listToShow(key), listToShow(EVERYWHERE)];
  return answer(200, {
    project: key,
    lists: { project: await forPage(project), everywhere: await forPage(everywhere) },
    ...whatAgentsGet([key], [project, everywhere]),
    hindsight: scanFacts(key, { list: project, live: liveScan(key) }),
  });
}

async function memoryForPage(key) {
  try { return await (key === undefined ? memoryEverywhere() : memoryOfProject(key)); } catch (err) {
    if (!err.refused) throw err;
    return refusal(err, null);
  }
}

const EDITS = {
  add: (scope, { text, instead }) => addLine(scope, { text, from: 'you', instead: instead ?? null }),
  change: (scope, { text, rev }, id) => changeLine(scope, id, { text, rev }),
  forget: (scope, { rev }, id) => forgetLine(scope, id, { rev }),
  back: (scope, { rev }, id) => changeBack(scope, id, { rev }),
};

async function editMemory(edit, body, id) {
  const { project, where } = body ?? {};
  if (where !== 'project' && where !== EVERYWHERE) return answer(400, { error: 'where must be "project" or "everywhere"' });
  if (where === 'project' && !await projectOf(project)) return NOT_FOUND;
  const scope = where === 'project' ? project : EVERYWHERE;
  const result = await EDITS[edit](scope, body, id);
  if (result.refused) return refusal(result, await forPage(result.list));
  emitMemoryChanged(scope);
  const list = await forPage(result.list);
  return answer(200, { list, line: list.lines.find((line) => line.id === result.line?.id) ?? null, undo: result.undo });
}

async function startMemoryScan({ project, scanRuns } = {}, { caller }) {
  const found = await projectOf(project);
  if (!found) return NOT_FOUND;
  const started = await ctx.startRun({ workflowId: HINDSIGHT_WORKFLOW_ID, projectDir: found.path, ...(scanRuns == null ? {} : { scanRuns }) }, { caller });
  if (started.body?.code !== 'SCAN_RUNNING' || started.body.pipelineId) return started;
  return { ...started, body: { ...started.body, pipelineId: ctx.runs.get(started.body.runId)?.pipelineId ?? null } };
}

return { emitMemoryChanged, askMemoryMutation, memoryForPage, editMemory, startMemoryScan };
}
