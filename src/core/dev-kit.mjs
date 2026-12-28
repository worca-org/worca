import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { envFlag } from './model-env.mjs';
import { readPartsManifest } from './public-assets.mjs';

export async function loadDevKit({ kitDir, deps = {}, log = (line) => console.error(line) } = {}) {
  if (!envFlag('WORCA_KIT')) return null;
  const file = path.join(kitDir, 'server.mjs');
  if (!fs.existsSync(file)) return null;
  try {
    const mod = await import(pathToFileURL(file).href);
    return mod.createKit(deps);
  } catch (err) {
    log(`[kit] not loaded: ${err && err.message ? err.message : err}`);
    return null;
  }
}

export function stylePartsOf(publicDir) {
  const manifest = readPartsManifest(publicDir);
  return (manifest ? manifest.css : []).map((rel) => ({ file: `ui/public/${rel}`, text: fs.readFileSync(path.join(publicDir, rel), 'utf8') }));
}
