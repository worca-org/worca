import { ENGINES, ENGINE_NAMES, engineLabel } from './engine-switch.mjs';

export const REMOTE_ENGINES = Object.freeze(ENGINE_NAMES.filter((e) => ENGINES[e].sandbox));

export const remoteEnginesText = () => (REMOTE_ENGINES.length > 1 ? `${REMOTE_ENGINES.slice(0, -1).join(', ')} and ${REMOTE_ENGINES.at(-1)}` : REMOTE_ENGINES[0]);

export function remoteEngineRefusal(title, engine) {
  const e = engine || 'claude';
  if (REMOTE_ENGINES.includes(e)) return null;
  return `${title} execution runs the ${remoteEnginesText()} engine${REMOTE_ENGINES.length > 1 ? 's' : ''} only (this run uses ${e}): ${engineLabel(e)} runs locally only for now. Pick Local, or switch the engine.`;
}

export function remoteRefusesDefault({ engine = null, workspace = false, workMode = 'git' } = {}) {
  if (workspace) return 'a workspace run';
  if (workMode === 'folder') return 'a Folder project';
  if (workMode === 'none') return 'a run without a project';
  if (engine && !REMOTE_ENGINES.includes(engine)) return `the ${engine} engine`;
  return null;
}
