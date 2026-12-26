import { readExampleFiles } from './store.mjs';

const DECODER = new TextDecoder('utf-8', { fatal: true });
export function exampleSourcesText(example, { readFiles = readExampleFiles } = {}) {
  const parts = [example.request || '', ...(example.answers || []).map((a) => `${a.question}\n${a.answer}`)];
  for (const f of readFiles(example.id)) { try { parts.push(DECODER.decode(f.data)); } catch {} }
  return parts.filter((p) => p !== '').join('\n\n');
}
