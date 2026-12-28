import { listEngines } from './index.mjs';
import { engineLabel, CHAT_ENGINE_NAMES } from '../../shared/engine-switch.mjs';
import { noticeLine } from '../../shared/cli-finding.mjs';
import { cliChecksApply, checkCli, cliTarget, usesOf, findingFromSpawnError, enginesInUse, withoutConfiguredPaths } from '../cli-check.mjs';
import { chatEngineNotInstalled } from './chat.mjs';
import { readShellFile, testShellFile, shellCheckApplies, shellFinding, shellTestEnv } from '../shell-file-check.mjs';
import { envFlag } from '../model-env.mjs';
import { remoteModeOf } from '../remote-access.mjs';
import { cachedReadiness, storeReadiness, readinessEpoch } from './ready-cache.mjs';
import { probeClaudeAuth } from '../preflight.mjs';
import { configuredClaudeBin, explainUnspawnableCli } from '../cli-resolve.mjs';
import { CLAUDE_CLI } from './cli-specs.mjs';
import { brokerEngineRefusal } from '../broker-client.mjs';
import { listExecBackends } from '../exec-env/registry.mjs';
import { engineCredential } from '../exec-env/policy.mjs';
import { REMOTE_ENGINES } from '../../shared/exec-env.mjs';

async function claudeSignIn({ force = false } = {}) {
  const bin = configuredClaudeBin();
  const hint = explainUnspawnableCli(bin, CLAUDE_CLI);
  if (hint) return { refusal: hint, cause: 'cli' };
  const a = await probeClaudeAuth({ bin, force });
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

const forcedChecks = new Map();

function sharedCheck(check, args) {
  if (forcedChecks.has(check)) return forcedChecks.get(check);
  const flight = Promise.resolve().then(() => check(args)).finally(() => forcedChecks.delete(check));
  forcedChecks.set(check, flight);
  return flight;
}

export async function engineReadiness({ force = false, now = Date.now(), mock = envFlag('WORCA_MOCK', 'ORCH_MOCK'), preflights = {},
  backends = listExecBackends, env = process.env, cliCheck = checkCli, usedEngines = enginesInUse, inUse = null, testEngine = null } = {}) {
  let used = null;
  const isUsed = inUse || ((name) => (used ??= usedEngines()).includes(name));
  const withUse = (rows) => rows.map((r) => (r.finding ? { ...r, inUse: isUsed(r.name) } : r));
  const clean = (reason) => (reason ? withoutConfiguredPaths(reason, env) : reason);
  const hit = force ? null : cachedReadiness(now);
  if (hit) return withUse(hit);
  const epoch = readinessEpoch();
  const list = await Promise.all(listEngines().filter((e) => e.name !== 'mock').map(async (e) => {
    const refusal = brokerEngineRefusal(e.name);
    if (refusal) return { name: e.name, label: engineLabel(e.name), ready: false, reason: clean(refusal), broker: true };
    const check = preflights[e.name] || (e.name === 'claude' ? claudeSignIn : e.preflight);
    if (mock || typeof check !== 'function') return { name: e.name, label: engineLabel(e.name), ready: true, reason: null };
    const own = force && (!testEngine || e.name === testEngine);
    const args = e.name === 'claude' ? { force: own } : {};
    const run = () => (own ? sharedCheck(check, args) : Promise.resolve().then(() => check(args))).catch((err) => ({ warning: String(err?.message || err) }));
    let r;
    if (cliChecksApply({ env }) && (e.name === testEngine || isUsed(e.name))) {
      const [finding, signIn] = await Promise.all([cliCheck(e.name, { force: own, now }).catch(() => null), run()]);
      if (finding) {
        const reason = noticeLine(finding, { label: engineLabel(e.name), command: cliTarget(e.name).command, surface: 'notice' });
        return { name: e.name, label: engineLabel(e.name), ready: false, reason: clean(reason), cause: finding.state === 'missing' ? 'missing' : 'cli', finding, command: cliTarget(e.name).command };
      }
      r = signIn;
    } else r = await run();
    const sandbox = sandboxSignIn(e.name, { backends, env });
    return { name: e.name, label: engineLabel(e.name), ready: !r?.refusal, reason: clean(r?.refusal || r?.warning || null),
      ...(r?.refusal && r.cause ? { cause: r.cause } : {}), ...(sandbox ? { sandbox } : {}) };
  }));
  storeReadiness(list, now, epoch);
  return withUse(list);
}

export async function engineSetupStatus(name, { force = false, env = process.env, remoteMode = remoteModeOf(env), notInstalled = chatEngineNotInstalled, readiness = engineReadiness,
  cliCheck = checkCli, shellRead = readShellFile, shellApplies = shellCheckApplies } = {}) {
  if (!CHAT_ENGINE_NAMES.includes(name)) return null;
  const { command } = cliTarget(name, env);
  const uses = usesOf(name, env);
  const shell = name === 'claude' && shellApplies({ env, remoteMode }) ? shellRead({ env }) : null;
  if (notInstalled(name)) {
    const found = cliChecksApply({ env, remoteMode }) ? await cliCheck(name, { force, env }).catch(() => null) : null;
    const finding = found || findingFromSpawnError(name, { code: 'ENOENT' }, { env });
    const missing = noticeLine(finding, { label: engineLabel(name), command, surface: 'notice' });
    return { name, bin: command, installed: false, missing, ready: false, reason: null, finding, uses, shell };
  }
  const row = (await readiness({ force, ...(force ? { testEngine: name } : {}) })).find((e) => e.name === name) || null;
  const finding = row?.finding ?? (row?.cause === 'signin' ? { engine: name, state: 'signin', reason: 'signed-out' } : null);
  return { name, bin: command, installed: true, missing: null, ready: row ? row.ready === true : null, reason: row?.reason || null,
    ...(row?.broker ? { broker: true } : {}), finding, uses, shell };
}

export async function engineCheckAgain(name, { shellTest = testShellFile, ...opts } = {}) {
  const status = await engineSetupStatus(name, { ...opts, force: true });
  if (!status || !status.shell) return status;
  const env = opts.env ?? shellTestEnv();
  const result = await shellTest({ env });
  const shell = result ? { file: result.file, replaces: result.replaces, tested: result.tested, fails: result.fails } : status.shell;
  return { ...status, shell, finding: status.finding ?? shellFinding(result) };
}
