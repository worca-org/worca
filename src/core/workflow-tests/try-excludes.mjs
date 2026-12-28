import { join } from 'node:path';
import { writeFileAtomic } from '../fs-atomic.mjs';
import { readRegularText } from '../regular-file.mjs';

export const TRY_EXCLUDES_FILE = 'try-excludes.json';

const paths = (v) => (Array.isArray(v) ? v.filter((p) => typeof p === 'string' && p) : null);

export async function writeTryExcludes(pipelineDir, { setup = null, plugins = null } = {}) {
  if (!pipelineDir) return;
  const rec = { setup: paths(setup), plugins: paths(plugins) };
  await writeFileAtomic(join(pipelineDir, TRY_EXCLUDES_FILE), `${JSON.stringify(rec, null, 2)}\n`).catch(() => {});
}

export async function readTryExcludes(pipelineDir) {
  if (!pipelineDir) return null;
  try {
    const v = JSON.parse(await readRegularText(join(pipelineDir, TRY_EXCLUDES_FILE)));
    return v && typeof v === 'object' ? { setup: paths(v.setup), plugins: paths(v.plugins) } : null;
  } catch { return null; }
}
