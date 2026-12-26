import { existsSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFileAtomic } from './fs-atomic.mjs';
import { inRealFolder } from './real-folder.mjs';

export function isValidAssetName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9._-]+$/.test(name) && name !== '.' && name !== '..';
}

export function collectRequiredAssets(registry, agentKeys) {
  const out = new Set();
  for (const key of agentKeys || []) {
    for (const asset of registry?.[key]?.requiresAssets || []) out.add(asset);
  }
  return [...out].sort();
}

export const APP_ROOT_MARKER = '.worca-app-root';

export async function stageAssets(names, { root, target, pluginDirs = [] }) {
  const staged = [];
  for (const name of names || []) {
    if (!isValidAssetName(name)) throw new Error(`requiresAssets: "${name}" is not a valid asset name`);
    const candidates = [join(root, 'assets', name), ...pluginDirs.map((p) => join(p.dir, name))];
    const src = candidates.find((dir) => existsSync(dir));
    if (!src) {
      throw new Error(`requiresAssets: asset "${name}" not found at ${candidates.join(' or ')}`);
    }
    await cp(src, join(target, name), { recursive: true, force: true });
    await inRealFolder(target, join(target, name), (dir) => writeFileAtomic(dir.at(APP_ROOT_MARKER), String(root) + '\n'), { create: false });
    staged.push(name);
  }
  return staged;
}
