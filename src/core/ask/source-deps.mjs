import { listTaskSources } from '../sources.mjs';
import { callSource } from '../plugin-shim.mjs';
import { listProfileIds } from '../plugin-config.mjs';
import { resolveProfile } from '../source-bindings.mjs';
import { readWorkspace } from '../workspaces.mjs';
import { shapeSources, shapeTask } from './source-spec.mjs';

export function sourceCall({ plugin, sourceId, op, args, profile }) {
  if (op !== 'listTasks' && op !== 'getTask') throw new Error(`op "${op}" is not allowed from Chat`);
  return callSource({ plugin, sourceId, op, args, profile: profile || undefined, timeoutMs: 20000, logger: () => {} });
}

export const lookupTask = ({ plugin, sourceId, taskId, profile }) => sourceCall({ plugin, sourceId, op: 'getTask', args: { id: taskId }, profile });

function safeIds(plugin) { try { return listProfileIds(plugin); } catch { return []; } }

export function installedSources() {
  return listTaskSources().filter((s) => s.type === 'plugin')
    .map((s) => (s.multiProfile ? { ...s, profiles: safeIds(s.plugin) } : s));
}

export function defaultSourceDeps() {
  return {
    taskSourceShapes: { shapeSources, shapeTask },
    sources: {
      list: installedSources,
      async resolve({ plugin, sourceId, projectKey = null, workspaceId = null }) {
        const available = safeIds(plugin);
        if (workspaceId) {
          let memberKeys = [];
          try { memberKeys = (await readWorkspace(workspaceId))?.projectKeys || []; } catch { memberKeys = []; }
          return resolveProfile({ scopeType: 'workspace', scopeKey: workspaceId, memberKeys, plugin, sourceId, available });
        }
        if (projectKey) return resolveProfile({ scopeType: 'project', scopeKey: projectKey, plugin, sourceId, available });
        return available.length === 1 ? { profile: available[0], via: 'only' } : { profile: null, via: 'none', candidates: available };
      },
      call: sourceCall,
    },
  };
}
