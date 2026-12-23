// src/core/engines/model-efforts.mjs — the efforts the catalogue gives a model id, for the adapters that keep a pick
// within them (codex-endpoint.mjs codexModelEfforts, gemini.mjs geminiEffortFor).
import { listGlobalModels } from '../settings.mjs';
import { listPluginModels } from '../plugin-models.mjs';
import { policyCatalogModels } from '../policy/cache.mjs';
import { effortsOn } from '../../shared/connections.mjs';

/** The efforts of model `id` as `engine` offers them (connections.mjs effortsOn), from the first catalogue layer that has
 *  the id (user global → plugin → team policy); null when none lists it or a layer cannot be read. `[]`: the model takes
 *  none. A built-in is in no layer. Never throws. */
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
