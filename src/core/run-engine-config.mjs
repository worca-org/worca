import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { updateRunManifest } from './run-manifest.mjs';
import {
  ENGINE_PROJECT_FILES, ALL_PROJECT_FILES, projectFileState, removableEntry, worcaOwnsProjectFile,
} from './engines/project-files.mjs';

export async function registerEngineConfig(host) {
  const cwd = host.runCwd || null;
  if (!cwd || (cwd === host.projectDir && host.workMode !== 'none')) return;
  const own = [...new Set(host._harnessPlan().engines.flatMap((e) => ENGINE_PROJECT_FILES[e] || []))];
  const paths = [...own, ...ALL_PROJECT_FILES.filter((p) => !own.includes(p) && existsSync(join(cwd, p)) && worcaOwnsProjectFile(cwd, p))];
  if (!paths.length) return;
  const scope = (host.runRoot && cwd === host.runRoot) ? 'runRoot'
    : ([...host.workDirs.entries()].find(([, d]) => d === cwd)?.[0] ?? null);
  if (!scope) return;
  const map = { ...(host.injectedPaths || {}) };
  map[scope] = [...(map[scope] || []).filter((e) => e?.kind !== 'engineConfig'), ...paths.map((path) => ({ path, kind: 'engineConfig', source: null }))];
  host.injectedPaths = map;
  if (host.runRoot) await updateRunManifest(host.runRoot, { injectedPaths: map }).catch(() => {});
}

export function injectedFor(host, key, dir = null) {
  const entries = host.injectedPaths?.[key] ?? [];
  if (!Array.isArray(entries)) return [];
  const base = dir || (key === 'runRoot' ? host.runRoot : host.workDirs?.get(key)) || null;
  return entries.filter((e) => (!base || removableEntry(base, e)) && !(e?.path && base && host._leadsElsewhere(key, e, base)));
}

export function engineConfigState(host, dir, { ignoreAbort = false } = {}) {
  return projectFileState((args) => host._git(args, { cwd: dir, ignoreAbort }), dir);
}
