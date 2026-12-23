// The text of ui/server.mjs for source scans in tests (#919). Names only this one file, so tools/test-related.mjs
// links a test that scans the server to server.mjs and nothing else.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVER_MJS = 'ui/server.mjs';
const UI_DIR = path.dirname(fileURLToPath(new URL('../../ui/server.mjs', import.meta.url)));

/** ui/server.mjs plus its own modules (ui/server/, by name) plus, on a split tree, every route file in
 *  ui/routes/index.mjs order (feature indexes followed). `routes: false` returns ui/server.mjs alone (its own size, e.g.
 *  for the size cap). */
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
