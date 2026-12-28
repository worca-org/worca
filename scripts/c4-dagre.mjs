import { readFileSync } from 'node:fs';

let cached;
export function loadDagre() {
  if (cached !== undefined) return cached;
  try {
    const src = readFileSync(new URL('../ui/public/c4/dagre.min.js', import.meta.url), 'utf8');
    const d = new Function(`${src}\n;return dagre;`)();
    cached = d && d.graphlib && typeof d.layout === 'function' ? d : null;
  } catch { cached = null; }
  return cached;
}
