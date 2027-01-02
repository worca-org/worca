import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { safeEmit } from './spawn.mjs';

export async function ensureDir(filePath) {
  await mkdir(dirname(filePath), { recursive: true });
}

export async function emitLog(onEvent, text) {
  safeEmit(onEvent, { type: 'assistant', text, raw: { mock: true, text } });
  await new Promise((r) => setTimeout(r, 0));
}

export async function mockGenericProducer(m, onEvent) {
  const out = m.MOCK_OUT;
  await emitLog(onEvent, '[mock] generic producer writing output artifact');
  if (!out) return '[mock] generic-producer: no MOCK_OUT given';
  const body = out.endsWith('.json')
    ? JSON.stringify({ mock: true, note: 'generic artifact' }, null, 2) + '\n'
    : '# Mock artifact\n\nDeterministic generic producer output.\n';
  await ensureDir(out);
  await writeFile(out, body, 'utf8');
  safeEmit(onEvent, { type: 'tool_use', text: `wrote ${out}`, raw: { mock: true, file: out } });
  for (const extra of String(m.MOCK_OUTS || '').split('|').filter(Boolean)) {
    await ensureDir(extra);
    await writeFile(extra, extra.endsWith('.json') ? JSON.stringify({ mock: true, note: 'generic artifact' }, null, 2) + '\n'
      : '# Mock artifact\n\nDeterministic generic producer output.\n', 'utf8');
  }
  return `[mock] generic artifact written to ${out}`;
}

export async function mockGenericApprover(m, onEvent) {
  const text = await mockGenericProducer(m, onEvent);
  if (m.MOCK_JSON) {
    await ensureDir(m.MOCK_JSON);
    await writeFile(m.MOCK_JSON, JSON.stringify({ summary: '[mock] approved', issues: [] }, null, 2) + '\n', 'utf8');
    safeEmit(onEvent, { type: 'tool_use', text: `wrote ${m.MOCK_JSON}`, raw: { mock: true, file: m.MOCK_JSON } });
  }
  return text;
}
