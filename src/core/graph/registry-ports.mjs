import { portsFnFor } from '../../shared/graph/ports.mjs';
import { indexByKey } from '../../shared/graph/agent-meta.mjs';

export function registryPortsFn(registry, scripts = {}) {
  const list = Array.isArray(registry) ? registry : Object.values(registry || {});
  const scriptList = Array.isArray(scripts) ? scripts : Object.values(scripts || {});
  return portsFnFor(indexByKey(list), indexByKey(scriptList));
}
