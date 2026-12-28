import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { COMPONENTS } from './registry.mjs';
import { LOOK_EXCEPTIONS } from './exceptions.mjs';
import { findOffenders, inlineLooks, markupIndex } from './look-rules.mjs';

const SKIP_DIRS = new Set(['node_modules', 'vendor', 'fonts', 'assets']);
const PUBLIC = 'ui/public';

function scripts(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) scripts(full, out);
    else if (/\.(?:mjs|js|html)$/.test(name)) out.push(full);
  }
  return out;
}

export function collect(root, exceptions = LOOK_EXCEPTIONS) {
  const pub = join(root, PUBLIC);
  const parts = JSON.parse(readFileSync(join(pub, 'parts.json'), 'utf8')).css;
  const sheets = parts.map((p) => ({ file: `${PUBLIC}/${p}`, text: readFileSync(join(pub, p), 'utf8') }));
  const files = scripts(pub).map((f) => ({ file: relative(root, f).split(sep).join('/'), text: readFileSync(f, 'utf8') }));
  const markup = markupIndex(files, COMPONENTS);
  const found = findOffenders({ sheets, markup, components: COMPONENTS, exceptions });
  return { ...found, local: [...found.local, ...inlineLooks(files)], sheets: sheets.length };
}
