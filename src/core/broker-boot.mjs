import { brokerConfig, currentBrokerConfig, connectBroker, cachedBrokerInfo, sealedSecretFileMode } from './broker-client.mjs';
import { agentIdentity } from './agent-user.mjs';
import { secretFileRefusals } from './secret-files.mjs';
import { findLocalCredentials, credentialFiles, guardMessage } from './broker-guard.mjs';
import { listGlobalModels, readSettings } from './settings.mjs';
import { listPluginModels, pluginModelSecretStatus } from './plugin-models.mjs';
import { syncPluginSlots, currentPluginSlots } from './plugin-broker-slots.mjs';
import { envOptIn } from './model-env.mjs';

export async function checkBrokerAtBoot({ env = process.env, shared = false, log = console.log, waitMs = 60_000 } = {}) {
  const c = env === process.env ? currentBrokerConfig() : brokerConfig(env);
  if (!c) {
    const warnings = [];
    const fatal = [];
    if (shared) {
      const msg = 'several people sign in to this worca, but the credential broker is off: everyone shares the model key in worca\'s environment, and agents can read it. See docs/credential-broker.md.';
      if (envOptIn('WORCA_BROKER_REQUIRED', env)) fatal.push(`${msg} (WORCA_BROKER_REQUIRED is set)`);
      else warnings.push(msg);
    }
    return { on: false, fatal, warnings };
  }
  if (c.error) return { on: true, fatal: [c.error], warnings: [] };
  const fileRefusals = env === process.env && sealedSecretFileMode() !== null ? secretFileRefusals({ env, names: ['WORCA_BROKER_SECRET_FILE'] }) : [];
  if (fileRefusals.length) return { on: true, fatal: fileRefusals, warnings: [] };

  let info;
  try {
    info = await connectBroker({ waitMs, log });
  } catch (err) {
    return { on: true, fatal: [`${err.message}. Is the broker running at ${c.url}, and does WORCA_BROKER_SECRET match on both sides?`], warnings: [] };
  }

  const isolationWarnings = [];
  if (info.mode === 'multi' && !agentIdentity(env)) {
    const msg = 'the credential broker is in multi mode, but agents run as worca itself: they can read worca\'s broker secret from its process, then mint tokens charged to anyone or fetch a person\'s GitHub token. Run agents under their own users (docker/compose.isolation.yml; single-volume hosts such as Railway do already). See docs/credential-broker.md.';
    if (String(env.WORCA_AGENT_ISOLATION || '').trim() !== '0') return { on: true, fatal: [msg], warnings: [] };
    isolationWarnings.push(`${msg} (WORCA_AGENT_ISOLATION=0 accepts it)`);
  }

  let plugin;
  let syncError = null;
  try { plugin = await syncPluginSlots({ force: true }); }
  catch (err) { syncError = `cannot register the plugins' credential slots with the broker: ${err.message}; their models can't be used until it works`; }
  if (plugin) info = cachedBrokerInfo() || info;
  else plugin = currentPluginSlots(info);

  let models = [];
  let providers = {};
  let pluginSecrets = [];
  try { models = [...listGlobalModels(), ...listPluginModels()]; } catch {}
  try { providers = readSettings().providers || {}; } catch {}
  for (const name of new Set(models.map((m) => m.plugin).filter(Boolean))) {
    pluginSecrets.push(...pluginModelSecretStatus(name).filter((f) => f.set).map((f) => ({ plugin: name, key: f.key })));
  }
  const findings = findLocalCredentials({
    env,
    files: credentialFiles([env.HOME, env.WORCA_AGENT_HOME]),
    models,
    providers,
    brokerUrl: c.url,
    slotOrigins: (info.slots || []).filter((s) => s.auth !== 'copilot' && s.auth !== 'github-user').map((s) => s.upstream),
    brokeredModels: [...plugin.routes].filter(([, r]) => r.slot).map(([id]) => id),
    pluginSecrets,
  });
  if (findings.length) return { on: true, fatal: [guardMessage(findings, info.publicUrl)], warnings: [] };
  const warnings = [...isolationWarnings, ...plugin.problems.map((p) => `${p}; it can't be used while the credential broker is on`)];
  if (syncError) warnings.push(syncError);
  const asPerson = String(env.WORCA_GH_AS_PERSON || '').trim().toLowerCase();
  if (asPerson && !['prefer', 'required', 'off', '0'].includes(asPerson)) warnings.push(`WORCA_GH_AS_PERSON must be prefer or required (got ${JSON.stringify(asPerson)}); pushes use worca's own GitHub credential`);
  if ((asPerson === 'prefer' || asPerson === 'required') && !(info.slots || []).some((s) => s.auth === 'github-user')) {
    warnings.push(`WORCA_GH_AS_PERSON=${asPerson}, but the broker has no GitHub slot (run it in multi mode, or set WORCA_BROKER_GITHUB_CLIENT_ID on it)${asPerson === 'required' ? ': every push will fail' : ''}`);
  }
  return { on: true, fatal: [], warnings, info };
}
