import { brokerEnabled } from './broker-client.mjs';
import { agentIdentity } from './agent-user.mjs';
import { readEgressPolicy } from './egress-proxy.mjs';
import { sidecarConfigured } from './egress-sidecar-client.mjs';
import { detectDeployment } from './deployment.mjs';
import { secretsAtRestRow } from '../shared/secret-vault-view.mjs';

export const BOX_VAR = 'WORCA_BOX';
export const BOX_IMAGE_VAR = 'WORCA_BOX_IMAGE';
export const BOX_IMAGE_PROJECTS_VAR = 'WORCA_BOX_IMAGE_PROJECTS';
export const REBUILD_COMMAND = 'worca container build';
const SIDECAR_PROXY = 'http://egress:3128';

export function isHardenedBox(env = process.env) {
  return String(env[BOX_VAR] || '').trim().toLowerCase() === 'hardened';
}

export const HARDENED_CLONE_ONLY_TEXT = 'In the hardened box, add a project by cloning it from its remote (Clone from URL). A folder here is on the box\'s own disk, not on your machine.';

export function whereWorcaRuns(env = process.env, { remoteMode = false } = {}) {
  if (isHardenedBox(env)) return 'hardened';
  const d = detectDeployment(env, { remoteMode });
  return d === 'local' ? 'native' : d;
}

const STATUS_VALUE = Object.freeze({ on: 'On', off: 'Off', unknown: 'Unknown' });
export const WHERE_LABEL = Object.freeze({ native: 'Native install', container: 'Container', hardened: 'Hardened box', hosted: 'Hosted' });

export function parseBoxImageProjects(raw) {
  return String(raw || '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const i = s.indexOf('=');
    return i > 0 ? { key: s.slice(0, i), specHash: s.slice(i + 1) } : null;
  }).filter((p) => p && /^sha256:[0-9a-f]{64}$/.test(p.specHash));
}

export function boxImageInside({ env = process.env, specHashOf = () => null } = {}) {
  const image = String(env[BOX_IMAGE_VAR] || '').trim();
  if (!image) return null;
  const note = 'A newer base image shows only on the host.';
  const projects = parseBoxImageProjects(env[BOX_IMAGE_PROJECTS_VAR]);
  if (!projects.length) return { image, state: 'unknown', reasons: ['the image does not say which project specs it was built from'], summary: 'The image does not say which specs it was built from.', command: REBUILD_COMMAND, note };
  const reasons = [];
  for (const p of projects) {
    let now = null;
    try { now = specHashOf(p.key); } catch { now = null; }
    if (!now) reasons.push(`project ${p.key} no longer has an environment spec`);
    else if (now !== p.specHash) reasons.push(`project ${p.key} changed its environment spec`);
  }
  const summary = !reasons.length ? 'Built from the environment specs the projects have now.'
    : reasons.length === 1 ? 'A project changed its environment spec since the build.' : `${reasons.length} projects changed their environment spec since the build.`;
  return { image, state: reasons.length ? 'stale' : 'current', reasons, summary, command: REBUILD_COMMAND, note };
}

export function securityPosture({ env = process.env, remoteMode = false, execEnvDefault = 'local', execEnvLabel = null,
  proxy = null, specHashOf = () => null, secretVault = null } = {}) {
  const where = whereWorcaRuns(env, { remoteMode });
  const boxed = where !== 'native';
  const rows = [];
  const row = (id, label, status, detail, value, tone, title) =>
    rows.push({ id, label, status, value: value || STATUS_VALUE[status], tone, detail, ...(title ? { title } : {}) });
  const missing = where === 'hardened' ? 'attention' : 'neutral';

  row('where', 'Where Worca runs', boxed ? 'on' : 'off', {
    native: 'Directly on this machine, as your user. Agents can reach what you can.',
    container: 'In a container. Agents see only its volumes and what is mounted into it.',
    hardened: 'In the hardened box. No host folder is mounted; projects are cloned into its volume.',
    hosted: 'On a hosted server, behind an identity proxy.',
  }[where], WHERE_LABEL[where], 'neutral');

  if (brokerEnabled(env)) row('broker', 'Credential broker', 'on', 'The broker holds the model key. Worca and its agents hold none.', 'On', 'ok');
  else row('broker', 'Credential broker', 'off', 'The model key or sign-in is on this machine, where agents run.', 'Off', missing);

  const agent = agentIdentity(env);
  if (agent) row('agents', 'Agent users', 'on', "Agents run under their own user. They cannot read Worca's settings, database or environment.", 'On', 'ok', `User ${agent.user}`);
  else row('agents', 'Agent users', 'off', boxed ? "Agents run as Worca's own user." : 'Agents run as your user.', 'Off', missing);

  const policy = readEgressPolicy(env);
  const viaSidecar = [env.HTTPS_PROXY, env.https_proxy].some((v) => String(v || '').startsWith(SIDECAR_PROXY));
  if (policy.enforced) {
    row('network', 'Outbound network', 'on', policy.mode === 'block' ? "Worca's egress proxy lets through every host but the deny list."
      : "Worca's egress proxy lets through the listed hosts only.", policy.mode === 'block' ? 'Deny list' : 'Allow-list', 'ok',
    policy.mode === 'block' ? null : `${policy.allow.length} hosts`);
  } else if (where === 'hardened') row('network', 'Outbound network', 'on', 'The box has no route out. The egress sidecar lets through the listed hosts.', 'Allow-list', 'ok', 'worca container status checks it from the host');
  else if (viaSidecar) row('network', 'Outbound network', 'unknown', 'Through the egress sidecar. Whether it keeps an allow-list shows only on the host.', 'Sidecar', 'neutral', 'worca container status');
  else row('network', 'Outbound network', 'off', 'Agents can reach any host.', 'Open', 'neutral');

  const p = proxy && typeof proxy === 'object' ? proxy : null;
  if (sidecarConfigured(env) || p?.sidecar) {
    if (p && p.state === 'error') row('proxy', 'Proxy login', 'unknown', 'The egress sidecar does not answer, so Worca cannot tell. Check that it runs.', 'No answer', 'attention', p.error || null);
    else if (p && p.managed && p.state === 'needs-login') row('proxy', 'Proxy login', 'on', 'The proxy rejected the login. The operator must replace the login file.', 'Rejected', 'attention');
    else if (p && p.managed) row('proxy', 'Proxy login', 'on', 'In the egress sidecar, managed by the operator. Worca never holds it.', 'Operator', 'ok');
    else if (p && !p.upstream) row('proxy', 'Proxy login', 'on', 'No corporate proxy. The egress sidecar connects directly.', 'No proxy', 'neutral');
    else row('proxy', 'Proxy login', 'on', 'In the egress sidecar. Worca never holds it.', 'Sidecar', 'ok');
  } else if (!p) row('proxy', 'Proxy login', 'unknown', 'Not checked.', 'Unknown', 'neutral');
  else if (!p.upstream || p.state === 'off' || p.state === 'not-configured') row('proxy', 'Proxy login', 'on', 'No corporate proxy.', 'No proxy', 'neutral');
  else if (p.login) row('proxy', 'Proxy login', 'on', "On this machine, in Worca's local proxy. Agents get its address, never the login.", 'This machine', 'neutral', p.login.label || null);
  else row('proxy', 'Proxy login', 'on', 'The corporate proxy needs no saved login.', 'No login', 'neutral', p.upstream);

  const name = typeof execEnvDefault === 'string' && execEnvDefault ? execEnvDefault : 'local';
  const label = execEnvLabel || (name === 'local' ? 'Local' : name);
  const sandboxed = name !== 'local' || boxed;
  row('exec-env', 'Default execution environment', sandboxed ? 'on' : 'off',
    name !== 'local' ? "Each run's agents work in their own sandbox."
      : boxed ? `Agents run inside this ${WHERE_LABEL[where].toLowerCase()}.` : 'Agents run on this machine, not sandboxed.',
    label, name !== 'local' ? 'ok' : 'neutral');

  if (secretVault) rows.push(secretsAtRestRow({ container: !!secretVault.container, vaultOn: !!secretVault.vaultOn, settingsKeys: secretVault.settingsKeys }));

  const boxImage = where === 'native' || where === 'hosted' ? null : boxImageInside({ env, specHashOf });
  return { where, whereLabel: WHERE_LABEL[where], rows, execEnv: { name, label, sandboxed }, boxImage };
}
