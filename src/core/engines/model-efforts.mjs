import { listGlobalModels } from '../settings.mjs';
import { listPluginModels } from '../plugin-models.mjs';
import { policyCatalogModels } from '../policy/cache.mjs';
import { effortsOn } from '../../shared/connections.mjs';

export function catalogueEfforts(id, engine) {
  const key = typeof id === 'string' ? id.trim().toLowerCase() : '';
  if (!key) return null;
  const hit = (m) => m && typeof m.id === 'string' && m.id.toLowerCase() === key;
  try {
    const own = listGlobalModels().find(hit) || listPluginModels().find(hit) || policyCatalogModels().find(hit);
    return own ? effortsOn(own, engine) : null;
  } catch {
    return null;
  }
}
