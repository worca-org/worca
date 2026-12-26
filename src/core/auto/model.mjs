import { runsOn } from '../../shared/connections.mjs';

export const AUTO_MODEL_ENV = 'WORCA_AUTO_MODEL';

export function resolveAutoModel(models, { env = process.env, engine = 'claude', pick = null } = {}) {
  if (engine === 'claude') {
    const fromEnv = typeof env?.[AUTO_MODEL_ENV] === 'string' ? env[AUTO_MODEL_ENV].trim() : '';
    if (fromEnv) return fromEnv;
  }
  const id = typeof pick?.model === 'string' ? pick.model.trim().toLowerCase() : '';
  const hit = id ? (Array.isArray(models) ? models : []).find((m) => m && runsOn(m, engine) && String(m.id).toLowerCase() === id) : null;
  return hit ? hit.id : '';
}
