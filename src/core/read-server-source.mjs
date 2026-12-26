import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVER_MJS = 'ui/server.mjs';
const UI_DIR = path.dirname(fileURLToPath(new URL('../../ui/server.mjs', import.meta.url)));

export function readServerSource(uiDir = UI_DIR, { routes: withRoutes = true } = {}) {
  const main = fs.readFileSync(path.join(uiDir, 'server.mjs'), 'utf8');
  if (!withRoutes) return main;
  const own = path.join(uiDir, 'server');
  const modules = fs.existsSync(own) ? fs.readdirSync(own).filter((f) => f.endsWith('.mjs')).sort().map((f) => fs.readFileSync(path.join(own, f), 'utf8')) : [];
  const routes = path.join(uiDir, 'routes');
  if (!fs.existsSync(path.join(routes, 'index.mjs'))) return [main, ...modules].join('\n');
  const files = (rel) => {
    const base = path.posix.dirname(rel);
    return [...fs.readFileSync(path.join(routes, rel), 'utf8').matchAll(/from '\.\/([a-z0-9-]+(?:\/index)?\.mjs)'/g)]
      .flatMap(([, f]) => { const r = base === '.' ? f : `${base}/${f}`; return f.endsWith('/index.mjs') ? files(r) : [r]; });
  };
  return [main, ...modules, ...files('index.mjs').map((f) => fs.readFileSync(path.join(routes, f), 'utf8'))].join('\n');
}
