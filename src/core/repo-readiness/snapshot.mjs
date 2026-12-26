import { resolve } from 'node:path';
import { evaluateReadiness, readinessEnabled } from './evaluate.mjs';
import { updateRunManifest } from '../run-manifest.mjs';
import { readinessIgnore } from '../settings.mjs';

export const SNAPSHOT_TIMEOUT_MS = 1500;

const RANK = { ready: 0, partial: 1, 'not-ready': 2, unknown: 3 };

export async function writeReadinessSnapshot({ runRoot, projectDir, projectKey, engine, ignore, folder = false, timeoutMs = SNAPSHOT_TIMEOUT_MS } = {}) {
  try {
    const dir = projectDir && resolve(projectDir);
    if (!dir || !runRoot || !readinessEnabled()) return null;
    const skip = ignore ?? readinessIgnore({ projectDir: dir, projectKey });
    const base = await evaluateReadiness({ dir, projectKey, ignore: skip, timeoutMs, folder });
    const tool = base?.engines?.[engine];
    if (!tool) return null;
    const level = [tool.level, base.repository.level].reduce((a, b) => (RANK[b] > RANK[a] ? b : a));
    const readiness = { catalogVersion: base.catalogVersion, engine, level, failing: [...base.repository.failing, ...tool.failing] };
    await updateRunManifest(runRoot, { readiness });
    return readiness;
  } catch {
    return null;
  }
}
