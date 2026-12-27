import { listEngines } from './index.mjs';
import { engineLabel, CHAT_ENGINE_NAMES } from '../../shared/engine-switch.mjs';
import { noticeLine } from '../../shared/cli-finding.mjs';
import { cliChecksApply, checkCli, inFlightCheck, cliTarget } from '../cli-check.mjs';
import { chatEngineBin, chatEngineNotInstalled } from './chat.mjs';
import { envFlag } from '../model-env.mjs';
import { cachedReadiness, storeReadiness } from './ready-cache.mjs';
import { probeClaudeAuth } from '../preflight.mjs';
import { configuredClaudeBin, explainUnspawnableCli } from '../cli-resolve.mjs';
import { CLAUDE_CLI } from './cli-specs.mjs';
import { brokerEngineRefusal } from '../broker-client.mjs';
import { listExecBackends } from '../exec-env/registry.mjs';
import { engineCredential } from '../exec-env/policy.mjs';
import { REMOTE_ENGINES } from '../../shared/exec-env.mjs';

async function claudeSignIn() {
  const bin = configuredClaudeBin();
  const hint = explainUnspawnableCli(bin, CLAUDE_CLI);
  if (hint) return { refusal: hint, cause: 'cli' };
  const a = await probeClaudeAuth({ bin });
  return a.state === 'signed-out' ? { refusal: 'Claude Code is not signed in; run claude, then /login', cause: 'signin' } : {};
}

function sandboxSignIn(name, { backends, env }) {
  if (!REMOTE_ENGINES.includes(name)) return null;
  const titles = backends().filter((b) => { try { return b.configured(env); } catch { return false; } }).map((b) => b.title);
  if (!titles.length) return null;
  const cred = engineCredential(name, env);
  return { titles, ready: !cred.problem, reason: cred.problem || null };
}

export function engineLocks(env = process.env) {
  return listEngines().filter((e) => e.name !== 'mock')
    .map((e) => ({ name: e.name, reason: brokerEngineRefusal(e.name, env) }))
    .filter((e) => e.reason).map((e) => ({ ...e, broker: true }));
}

export async function engineReadiness({ force = false, now = Date.now(), mock = envFlag('WORCA_MOCK', 'ORCH_MOCK'), preflights = {},
  backends = listExecBackends, env = process.env, cliCheck = checkCli } = {}) {
  const hit = force ? null : cachedReadiness(now);
  if (hit) return hit;
  const list = await Promise.all(listEngines().filter((e) => e.name !== 'mock').map(async (e) => {
    const refusal = brokerEngineRefusal(e.name);
    if (refusal) return { name: e.name, label: engineLabel(e.name), ready: false, reason: refusal, broker: true };
    const check = preflights[e.name] || (e.name === 'claude' ? claudeSignIn : e.preflight);
    if (mock || typeof check !== 'function') return { name: e.name, label: engineLabel(e.name), ready: true, reason: null };
    if (cliChecksApply({ env })) {
      await inFlightCheck()?.catch(() => null);
      const finding = await cliCheck(e.name, { force }).catch(() => null);
      if (finding) {
        const reason = noticeLine(finding, { label: engineLabel(e.name), command: cliTarget(e.name).command, surface: 'notice' });
        return { name: e.name, label: engineLabel(e.name), ready: false, reason, cause: finding.state === 'missing' ? 'missing' : 'cli', finding };
      }
    }
    let r;
    try { r = await check({}); } catch (err) { r = { warning: String(err?.message || err) }; }
    const sandbox = sandboxSignIn(e.name, { backends, env });
    return { name: e.name, label: engineLabel(e.name), ready: !r?.refusal, reason: r?.refusal || r?.warning || null,
      ...(r?.refusal && r.cause ? { cause: r.cause } : {}), ...(sandbox ? { sandbox } : {}) };
  }));
  storeReadiness(list, now);
  return list;
}

export async function engineSetupStatus(name, { force = false, notInstalled = chatEngineNotInstalled, binOf = chatEngineBin, readiness = engineReadiness } = {}) {
  if (!CHAT_ENGINE_NAMES.includes(name)) return null;
  const bin = binOf(name);
  const missing = notInstalled(name);
  if (missing) return { name, bin, installed: false, missing, ready: false, reason: null };
  const row = (await readiness({ force })).find((e) => e.name === name) || null;
  return { name, bin, installed: true, missing: null, ready: row ? row.ready === true : null, reason: row?.reason || null, ...(row?.broker ? { broker: true } : {}) };
}
