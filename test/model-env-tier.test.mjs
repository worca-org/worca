import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { withTierModelEnv, withPinnedTierModels, TIER_MODEL_ENV_KEYS, isReservedModelEnvKey, withProviderModesOff, PROVIDER_MODE_ENV_KEYS } from '../src/core/model-env.mjs';
import { resolveModelEnv } from '../src/core/config.mjs';
import { addGlobalModel } from '../src/core/settings.mjs';
import { _resetForTests } from '../src/core/db.mjs';
import { CLAUDE_TIER_PINS } from '../src/core/engines/claude.mjs';
import { CLAUDE_ROLE_DEFAULTS } from '../src/core/role-defaults.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const dirs = [];
const prevEnv = {
  HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, WORCA_HOME: process.env.WORCA_HOME,
  WORCA_TEST_ALLOW_HOME_FALLBACK: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK,
};
before(async () => {
  const home = tmpDir('worca-cc-tier-home-');
  const whome = tmpDir('worca-cc-tier-whome-');
  dirs.push(home, whome);
  _resetForTests();
  process.env.HOME = home; process.env.USERPROFILE = home;
  process.env.WORCA_HOME = whome;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
});
after(async () => {
  _resetForTests();
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_HOME', 'WORCA_TEST_ALLOW_HOME_FALLBACK']) {
    if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  }
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

const allTier = (wire) => Object.fromEntries(TIER_MODEL_ENV_KEYS.map((k) => [k, wire]));
const modesOff = () => ({ CLAUDE_CODE_USE_VERTEX: '0', CLAUDE_CODE_USE_BEDROCK: '0', CLAUDE_CODE_USE_FOUNDRY: '0' });

test('TIER_MODEL_ENV_KEYS and PROVIDER_MODE_ENV_KEYS: exact key sets, none reserved', async () => {
  await checkRows([
    { name: 'TIER_MODEL_ENV_KEYS: the four DEFAULT tiers + the legacy small-fast key, none reserved', run: () => {
      assert.deepEqual([...TIER_MODEL_ENV_KEYS], [
        'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL',
        'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL',
        'ANTHROPIC_SMALL_FAST_MODEL',
      ]);
      for (const k of TIER_MODEL_ENV_KEYS) assert.equal(isReservedModelEnvKey(k), false, k);
    } },
    { name: 'PROVIDER_MODE_ENV_KEYS: the Vertex / Bedrock / Foundry transport switches, none reserved', run: () => {
      assert.deepEqual([...PROVIDER_MODE_ENV_KEYS], ['CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_FOUNDRY']);
      for (const k of PROVIDER_MODE_ENV_KEYS) assert.equal(isReservedModelEnvKey(k), false, k);
    } },
  ]);
});

test('withTierModelEnv: tier keys = catalog id (wire id wins), explicit keys kept, non-routed/undefined/no-id pass through', async () => {
  await checkRows([
    { name: 'withTierModelEnv: routed env gets every unset tier key = the catalog id', run: () => {
      const env = { ANTHROPIC_BASE_URL: 'https://gw', ANTHROPIC_AUTH_TOKEN: 't' };
      const out = withTierModelEnv(env, 'my-model');
      assert.deepEqual(out, { ...env, ...allTier('my-model') });
      assert.deepEqual(env, { ANTHROPIC_BASE_URL: 'https://gw', ANTHROPIC_AUTH_TOKEN: 't' }, 'input untouched');
    } },
    { name: 'withTierModelEnv: ANTHROPIC_MODEL (the wire id, #374) outranks the catalog id', run: () => {
      const out = withTierModelEnv({ ANTHROPIC_BASE_URL: 'https://gw', ANTHROPIC_MODEL: 'wire-7' }, 'catalog-id');
      assert.deepEqual(out, { ANTHROPIC_BASE_URL: 'https://gw', ANTHROPIC_MODEL: 'wire-7', ...allTier('wire-7') });
    } },
    { name: 'withTierModelEnv: an explicit tier key is never overwritten', run: () => {
      const out = withTierModelEnv({ ANTHROPIC_BASE_URL: 'https://gw', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'small-one' }, 'big-one');
      assert.equal(out.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'small-one');
      assert.equal(out.ANTHROPIC_DEFAULT_OPUS_MODEL, 'big-one');
    } },
    { name: 'withTierModelEnv: non-routed env, undefined env, and no wire id all pass through untouched', run: () => {
      const plain = { ANTHROPIC_AUTH_TOKEN: 't' };
      assert.equal(withTierModelEnv(plain, 'x'), plain);
      assert.equal(withTierModelEnv(undefined, 'x'), undefined);
      const routedNoId = { ANTHROPIC_BASE_URL: 'https://gw' };
      assert.deepEqual(withTierModelEnv(routedNoId, ''), routedNoId);
      assert.deepEqual(withTierModelEnv(routedNoId, undefined), routedNoId);
    } },
  ]);
});

test('withProviderModesOff: routed env turns unset transports off, explicit keys kept, non-routed/undefined pass through', async () => {
  await checkRows([
    { name: 'withProviderModesOff: routed env turns every unset cloud transport off', run: () => {
      const env = { ANTHROPIC_BASE_URL: 'https://gw', ANTHROPIC_AUTH_TOKEN: 't' };
      assert.deepEqual(withProviderModesOff(env), { ...env, ...modesOff() });
      assert.deepEqual(env, { ANTHROPIC_BASE_URL: 'https://gw', ANTHROPIC_AUTH_TOKEN: 't' }, 'input untouched');
    } },
    { name: 'withProviderModesOff: a transport key the entry sets itself is never overwritten', run: () => {
      const out = withProviderModesOff({ ANTHROPIC_BASE_URL: 'https://gw', CLAUDE_CODE_USE_BEDROCK: '1' });
      assert.equal(out.CLAUDE_CODE_USE_BEDROCK, '1');
      assert.equal(out.CLAUDE_CODE_USE_VERTEX, '0');
    } },
    { name: 'withProviderModesOff: non-routed and undefined env pass through untouched', run: () => {
      const plain = { ANTHROPIC_AUTH_TOKEN: 't' };
      assert.equal(withProviderModesOff(plain), plain);
      assert.equal(withProviderModesOff(undefined), undefined);
    } },
  ]);
});

test('resolveModelEnv: an endpoint-routed GLOBAL entry carries the tier keys; a plain one does not', async () => {
  await addGlobalModel({ id: 'Routed-Model', env: { ANTHROPIC_BASE_URL: 'https://gw/v1', ANTHROPIC_AUTH_TOKEN: 'tok' } });
  await addGlobalModel({ id: 'unrouted-model', env: { ANTHROPIC_AUTH_TOKEN: 'tok' } });
  await addGlobalModel({ id: 'wire-model', env: { ANTHROPIC_BASE_URL: 'https://gw/v1', ANTHROPIC_MODEL: 'gw-wire', ANTHROPIC_DEFAULT_SONNET_MODEL: 'gw-sonnet' } });
  assert.deepEqual(resolveModelEnv('routed-model'), {
    ANTHROPIC_BASE_URL: 'https://gw/v1', ANTHROPIC_AUTH_TOKEN: 'tok', ...allTier('Routed-Model'), ...modesOff(),
  });
  assert.deepEqual(resolveModelEnv('unrouted-model'), { ANTHROPIC_AUTH_TOKEN: 'tok' });
  assert.deepEqual(resolveModelEnv('wire-model'), {
    ANTHROPIC_BASE_URL: 'https://gw/v1', ANTHROPIC_MODEL: 'gw-wire', ...allTier('gw-wire'), ANTHROPIC_DEFAULT_SONNET_MODEL: 'gw-sonnet', ...modesOff(),
  });
});

test('withPinnedTierModels: the CLI aliases run worca\'s own tier models unless any layer already set them', async () => {
  const pins = { opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5' };
  const pinned = { ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-5', ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-5-5', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-5-5' };
  await checkRows([
    { name: 'withPinnedTierModels: a first-party env gets all three tier keys, input untouched', run: () => {
      const env = { PATH: '/bin' };
      assert.deepEqual(withPinnedTierModels(env, pins), { PATH: '/bin', ...pinned });
      assert.deepEqual(env, { PATH: '/bin' });
    } },
    { name: 'withPinnedTierModels: a tier key already set (ambient, routed entry) is kept', run: () => {
      const out = withPinnedTierModels({ ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-5-6' }, pins);
      assert.equal(out.ANTHROPIC_DEFAULT_SONNET_MODEL, 'claude-sonnet-5-6');
      assert.equal(out.ANTHROPIC_DEFAULT_OPUS_MODEL, 'claude-opus-5-5');
    } },
    { name: 'withPinnedTierModels: a routed entry\'s withTierModelEnv keys all survive', run: () => {
      const routed = withTierModelEnv({ ANTHROPIC_BASE_URL: 'https://gw' }, 'glm-4.7');
      assert.deepEqual(withPinnedTierModels(routed, pins), routed);
    } },
    { name: 'withPinnedTierModels: the legacy ANTHROPIC_SMALL_FAST_MODEL keeps the haiku tier its own', run: () => {
      const out = withPinnedTierModels({ ANTHROPIC_SMALL_FAST_MODEL: 'my-haiku' }, pins);
      assert.equal('ANTHROPIC_DEFAULT_HAIKU_MODEL' in out, false);
      assert.equal(out.ANTHROPIC_DEFAULT_SONNET_MODEL, 'claude-sonnet-5-5');
    } },
    { name: 'withPinnedTierModels: a cloud transport on pins nothing; one turned off ("0", "false") still pins', run: () => {
      for (const k of PROVIDER_MODE_ENV_KEYS) {
        const env = { [k]: '1' };
        assert.equal(withPinnedTierModels(env, pins), env, k);
      }
      assert.deepEqual(withPinnedTierModels({ CLAUDE_CODE_USE_BEDROCK: '0', CLAUDE_CODE_USE_VERTEX: 'false' }, pins),
        { CLAUDE_CODE_USE_BEDROCK: '0', CLAUDE_CODE_USE_VERTEX: 'false', ...pinned });
    } },
    { name: 'CLAUDE_TIER_PINS: the Deep / Everyday / Quick role defaults', run: () => {
      assert.deepEqual({ ...CLAUDE_TIER_PINS }, { opus: CLAUDE_ROLE_DEFAULTS.deep.model, sonnet: CLAUDE_ROLE_DEFAULTS.everyday.model, haiku: CLAUDE_ROLE_DEFAULTS.quick.model });
    } },
  ]);
});
