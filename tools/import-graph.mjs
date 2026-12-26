import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { staticImports } from '../src/core/static-imports.mjs';

const REPO = fileURLToPath(new URL('../', import.meta.url));

export function importClosure(entry) {
  const modules = new Set();
  const bare = new Set();
  const walk = (file) => {
    for (const spec of staticImports(readFileSync(file, 'utf8'))) {
      if (!spec.startsWith('.')) { bare.add(spec); continue; }
      const dep = resolve(dirname(file), spec);
      const rel = relative(REPO, dep).split('\\').join('/');
      if (!modules.has(rel)) { modules.add(rel); walk(dep); }
    }
  };
  walk(resolve(REPO, entry));
  return { modules: [...modules].sort(), bare: [...bare].sort() };
}
