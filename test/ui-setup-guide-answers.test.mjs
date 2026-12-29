import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEST_PASS_MS, proxyKey, initialAnswers, rolePatch, diffRows, buildApplyBody, nextGate, stepOfField, setupStepForSignIn, safeHttpUrl, askEngineOf } from '../ui/public/setup-assistant/answers.mjs';
import { checkRows } from './helpers/rows.mjs';

const SETTINGS = { uiLevel: 'simple', pipelineCostLimitUsd: 5, totalCostLimitUsd: null, costLimitResetPeriod: 'monthly',
  autoGeneratePrDescription: true, smartNaming: { suggestTitle: true, suggestBranch: true }, runEngine: null, modelRoles: {}, askEngine: null, askModels: {} };
const PROXY_OFF = { settings: { enabled: false }, login: null, state: 'off' };
const PROXY_ON = { settings: { enabled: true, upstream: 'http://proxy.acme.example:8080', auth: 'auto', noProxy: [] }, login: { domain: 'ACME', user: 'jdoe' }, state: 'ready' };
const PROVIDERS = { copilot: { connected: false, accountType: 'individual', login: null },
  openai: { configured: false, baseUrl: '' }, anthropic: { configured: false, baseUrl: '' }, broker: { enabled: false } };
const BROKER = (state, keyPage = 'https://keys.acme.example/') => ({ ...PROVIDERS, broker: { enabled: true, keyPage, providers: { copilot: { slot: 'cp', state } } } });
const builtin = (id, label, engine = 'claude', extra = {}) => ({ id, label, engine, custom: false, ...extra });
const CATALOG = [builtin('claude-opus-5-5', 'Opus 5.5'), builtin('claude-sonnet-5-5', 'Sonnet 5.5'), builtin('claude-haiku-5-5', 'Haiku 5.5'),
  builtin('gpt-5.5', 'GPT-5.5', 'codex'), builtin('gpt-5.5-mini', 'GPT-5.5 mini', 'codex', { hidden: true })];
const check = (id, state, extra = {}) => ({ id, label: id, state, line: `${id} line`, ...extra });
const DETECT_PROXY = { checks: [check('claude', 'ok'), check('proxyEnv', 'ok', { facts: { host: 'proxy.acme.example:8080' } }), check('direct', 'no')] };
const saved = ({ settings = SETTINGS, proxy = PROXY_OFF, providers = PROVIDERS, catalog = CATALOG } = {}) => ({ settings, proxy, providers, catalog });

test('pure helpers: proxyKey, initialAnswers, buildApplyBody, rolePatch, diffRows, nextGate, safeHttpUrl, small helpers', async () => {
  const n = { host: 'proxy.acme.example', port: '8080', auth: 'auto', noProxy: '' };
  await checkRows([
    { name: 'proxyKey: same values, same key; any one changed (the account too), another key', run: () => {
      assert.equal(proxyKey(n), proxyKey({ ...n }));
      for (const change of [{ host: 'p2.acme.example' }, { port: '8081' }, { auth: 'basic' }, { noProxy: '.corp' }, { domain: 'ACME' }, { user: 'jdoe' }]) assert.notEqual(proxyKey({ ...n, ...change }), proxyKey(n));
    } },
    { name: 'initialAnswers: a re-run keeps the saved proxy over detection; a first start fills a blank from HTTPS_PROXY; fix › models (and the old access) turns Copilot on', run: () => {
      const rerun = initialAnswers({ saved: saved({ proxy: PROXY_ON }), detect: { checks: [check('proxyEnv', 'ok', { facts: { host: 'other.example:3128' } })] }, entry: 'rerun' });
      assert.equal(rerun.network.host, 'proxy.acme.example');
      const first = initialAnswers({ saved: saved(), detect: DETECT_PROXY, entry: 'first' });
      assert.equal(first.network.mode, 'proxy'); assert.equal(first.network.host, 'proxy.acme.example'); assert.equal(first.network.port, '8080');
      assert.equal(first.found.proxy, 'proxy.acme.example:8080');
      assert.equal(initialAnswers({ saved: saved(), entry: 'fix', step: 'models' }).access.copilot, true);
      assert.equal(initialAnswers({ saved: saved(), entry: 'fix', step: 'access' }).access.copilot, true, 'the old id aliases');
      assert.equal(initialAnswers({ saved: saved(), entry: 'fix', step: 'roles' }).access.copilot, false);
    } },
    { name: 'initialAnswers: a saved proxy address that does not parse leaves host and port blank', run: () => {
      const s = saved({ proxy: { ...PROXY_ON, settings: { ...PROXY_ON.settings, upstream: 'http://proxy acme:8080' } } });
      const { mode, host, port } = initialAnswers({ saved: s, entry: 'rerun' }).network;
      assert.deepEqual({ mode, host, port }, { mode: 'proxy', host: '', port: '' });
    } },
    { name: 'buildApplyBody: nothing changed → {}; only the per-run limit → { work: { pipelineCostLimitUsd: 7 } }; a blank key never rides', run: () => {
      const s = saved(); const a = initialAnswers({ saved: s, entry: 'rerun' });
      assert.deepEqual(buildApplyBody(s, a), {});
      a.work.pipelineCostLimitUsd = 7;
      assert.deepEqual(buildApplyBody(s, a), { work: { pipelineCostLimitUsd: 7 } });
      for (const key of ['', '   ']) {
        const b = initialAnswers({ saved: s, entry: 'rerun' }); b.access.openai = true; b.access.openaiUrl = 'https://llm.acme.example/v1'; b.access.openaiKey = key;
        assert.equal(buildApplyBody(s, b).access.openai.apiKey, undefined);
      }
    } },
    { name: 'rolePatch: a cleared saved role is null; unchanged roles → {} and no models group', run: () => {
      const roles = { claude: { quick: { model: 'claude-haiku-5-5', effort: 'low' } } };
      assert.deepEqual(rolePatch(roles, { claude: { quick: null } }), { claude: { quick: null } });
      assert.deepEqual(rolePatch(roles, structuredClone(roles)), {});
      const s = saved({ settings: { ...SETTINGS, modelRoles: roles } });
      assert.equal(buildApplyBody(s, initialAnswers({ saved: s, entry: 'rerun' })).models, undefined);
    } },
    { name: 'diffRows: the cost-limit change marks exactly one row, Preferences', run: () => {
      const s = saved(); const a = initialAnswers({ saved: s, entry: 'rerun' }); a.work.pipelineCostLimitUsd = 7;
      assert.deepEqual(diffRows(s, a).filter((r) => r.changed).map((r) => r.step), ['prefs']);
    } },
    { name: 'nextGate(network): a fresh pass for exactly the shown values, under TEST_PASS_MS; the saved proxy needs one too', run: () => {
      const s = saved({ proxy: PROXY_ON }); const a = initialAnswers({ saved: s, entry: 'rerun' }); const now = 5_000_000;
      const gate = (answers, tested, t = now) => nextGate('network', answers, { saved: s, tested, now: t });
      assert.equal(gate(a, null).ok, false);
      const tested = { key: proxyKey(a.network), at: now };
      assert.equal(gate(a, tested).ok, true);
      assert.equal(gate(a, { ...tested, at: now - TEST_PASS_MS }).ok, false);
      for (const change of [{ host: 'p2.acme.example' }, { port: '8081' }, { auth: 'basic' }, { noProxy: '.corp' }]) {
        assert.equal(gate({ ...a, network: { ...a.network, ...change } }, tested).ok, false, JSON.stringify(change));
      }
    } },
    { name: 'nextGate(review): nothing changed is Finish on a re-run, a fix and a first start, and a stop for an unknown entry', run: () => {
      const s = saved(); const a = initialAnswers({ saved: s, entry: 'rerun' });
      const gate = (entry) => { const { ok, finish } = nextGate('review', a, { saved: s, entry }); return { ok, finish }; };
      for (const entry of ['rerun', 'fix', 'first']) assert.deepEqual(gate(entry), { ok: true, finish: true }, entry);
      assert.equal(gate('other').ok, false);
    } },
    { name: 'buildApplyBody with the broker on: importModels alone, never signIn', run: () => {
      const s = saved({ providers: BROKER('set') }); const a = initialAnswers({ saved: s, entry: 'rerun' });
      assert.equal(a.access.copilot, true);
      assert.equal(buildApplyBody(s, a).access, undefined, 'nothing to import: no copilot block');
      a.access.importModels = ['gpt-6-sol'];
      assert.deepEqual(buildApplyBody(s, a).access, { copilot: { importModels: ['gpt-6-sol'] } });
      assert.equal(diffRows(s, a).find((r) => r.step === 'models').changed, true);
      a.access.copilotAccount = 'business';
      assert.deepEqual(buildApplyBody(s, a).access.copilot, { importModels: ['gpt-6-sol'] }, 'the Plan control is hidden: accountType never rides');
      const stale = saved({ providers: BROKER('missing') }); const b = initialAnswers({ saved: stale, entry: 'rerun' });
      b.access.copilot = true; b.access.copilotConnected = true;
      assert.equal(buildApplyBody(stale, b).access, undefined, 'a stale connected answer against a saved missing sign-in sends no signIn');
    } },
    { name: 'nextGate(models): a connected Copilot passes with no consent step; the apply body never carries acknowledgeTerms', run: () => {
      const s = saved({ providers: { ...PROVIDERS, copilot: { ...PROVIDERS.copilot, connected: true } } });
      const a = initialAnswers({ saved: s, entry: 'rerun' });
      assert.equal(a.access.copilot, true); assert.equal('copilotAck' in a.access, false);
      assert.equal(nextGate('models', a, { saved: s }).ok, true);
      a.access.copilotAccount = 'business';
      assert.equal('acknowledgeTerms' in buildApplyBody(s, a).access.copilot, false);
    } },
    { name: 'Chat model: answers start from askModels[askEngine]; unchanged → no models group; a pick or a clear rides as models.askModels', run: () => {
      assert.equal(askEngineOf({}), 'claude'); assert.equal(askEngineOf({ askEngine: 'codex' }), 'codex'); assert.equal(askEngineOf({ askEngine: 'nope' }), 'claude');
      const s = saved({ settings: { ...SETTINGS, askEngine: 'codex', askModels: { codex: { model: 'gpt-5.5', effort: 'high' } } } });
      const a = initialAnswers({ saved: s, entry: 'rerun' });
      assert.deepEqual(a.models.askModel, { model: 'gpt-5.5', effort: 'high' });
      assert.equal(buildApplyBody(s, a).models, undefined);
      a.models.askModel = null;
      assert.deepEqual(buildApplyBody(s, a).models, { askModels: { codex: null } });
      a.models.askModel = { model: 'gpt-5.5-mini' };
      assert.deepEqual(buildApplyBody(s, a).models, { askModels: { codex: { model: 'gpt-5.5-mini' } } });
      const none = saved();
      assert.equal(initialAnswers({ saved: none, entry: 'rerun' }).models.askModel, null);
    } },
    { name: 'safeHttpUrl: http(s) only', run: () => {
      assert.equal(safeHttpUrl('https://keys.acme.example/'), 'https://keys.acme.example/');
      assert.equal(safeHttpUrl('http://localhost:4317/x'), 'http://localhost:4317/x');
      for (const bad of ['javascript:x', ' javascript:alert(1)', 'data:text/html,x', '//evil.example', '']) assert.equal(safeHttpUrl(bad), null, bad);
    } },
    { name: 'stepOfField and setupStepForSignIn: the step that holds the field, or none', run: () => {
      assert.equal(stepOfField('work.pipelineCostLimitUsd'), 'prefs');
      assert.equal(stepOfField('network.networkProxy'), 'network');
      assert.equal(stepOfField('nope'), 'review');
      assert.equal(setupStepForSignIn({ dataset: { provider: 'copilot' } }), 'models');
      assert.equal(setupStepForSignIn({ dataset: { provider: 'openai' } }), null);
    } },
  ]);
});
