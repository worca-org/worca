import { addGlobalModel } from '../../src/core/settings.mjs';
import { bridgedModelInfo } from '../../src/core/config.mjs';
import { tmpDir } from './tmp.mjs';

export async function withEnv(vars, fn) {
  const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

let gwHome = null;
export function withGw(fn) {
  gwHome ||= tmpDir('worca-cc-mcp-gw-');
  return withEnv({ HOME: gwHome, USERPROFILE: gwHome, WORCA_TEST_ALLOW_HOME_FALLBACK: '1' }, async () => {
    if (!bridgedModelInfo('gw-gpt')) await addGlobalModel({ id: 'gw-gpt', upstream: { provider: 'openai', api: 'openai-chat', model: 'gpt-x', baseUrl: 'http://127.0.0.1:9/v1' } });
    return fn();
  });
}
