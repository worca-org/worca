import { spawn, spawnSync } from 'node:child_process';
import { McpStoreError, recordTest, toolNameOf } from './store.mjs';
import { flagEnabled } from '../flags.mjs';
import { keepListEnv } from './keep-list.mjs';
import { copyName } from './identity.mjs';
import { materializeCopy, skipReasonText } from './registry.mjs';
import { viewContext, setMembers, membershipKeys } from './views.mjs';
import { createRedactor } from '../redact.mjs';
import { streamTail } from '../ask/redact.mjs';
import { crashLine } from '../../shared/error-text.mjs';
import { agentSpawn, killAgentGroup } from '../agent-user.mjs';
import { agentIdentityFor } from '../agent-pool.mjs';
import { currentOwner } from '../billing.mjs';
import { MCP_STARTUP_MS, mcpStartupMs } from './timeouts.mjs';

export const TEST_TIMEOUT_MS = MCP_STARTUP_MS.test;
const MAX_TOOLS = 10000;
const REF_RE = /\$\{(MCPSECRET_[0-9A-F]{8})\}/g;
const own = (o, k) => !!o && Object.hasOwn(o, k);
const SCHEMA_MAX = 20000;
export function toolRecord(x) {
  const out = { name: String((x && x.name) ?? '') };
  if (x && typeof x.description === 'string' && x.description) out.description = x.description.slice(0, 2000);
  if (x && x.inputSchema && typeof x.inputSchema === 'object' && JSON.stringify(x.inputSchema).length <= SCHEMA_MAX) out.inputSchema = x.inputSchema;
  if (x && x.annotations && typeof x.annotations === 'object') out.annotations = x.annotations;
  return out;
}

export function materializeForTest(ctx, setId, serverId) {
  const live = setMembers(ctx, setId);
  if (!live) throw new McpStoreError(404, 'set not found');
  const m = live.members.find((x) => x.serverId === serverId);
  if (!m) throw new McpStoreError(404, 'not a member of this set');
  const refuse = (reason) => {
    const text = skipReasonText({ serverId, reason }, ctx.catalog);
    return reason.startsWith('missing:') ? new McpStoreError(400, `fill in ${text.replace(/ not set$/, '')}`) : new McpStoreError(409, text);
  };
  const entry = ctx.catalog.find((x) => x.id === serverId);
  if (!entry) throw refuse('missing-server');
  if (!entry.pluginEnabled) throw refuse('plugin-disabled');
  if (live.set.group === 'team' && m.consent === null) throw new McpStoreError(409, 'turn it on from the team checklist');
  const copy = copyName(entry.base, live.set.slug);
  const secrets = ctx.snapshot.secrets[setId]?.[serverId] || {};
  const mat = materializeCopy({ entry, values: m.values, secrets, copy, name: copy }, ctx);
  if (mat.reason) throw refuse(mat.reason);
  return { entry: mat.server, env: mat.env, secretValues: mat.secretValues, fingerprint: mat.fingerprint };
}

function expand(entry, env) {
  const fill = (s) => (typeof s === 'string' ? s.replace(REF_RE, (m, n) => (own(env, n) ? env[n] : m)) : s);
  const map = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, fill(v)]));
  return entry.command
    ? { command: entry.command, args: entry.args.map(fill), env: map(entry.env) }
    : { type: entry.type, url: fill(entry.url), headers: map(entry.headers) };
}

const loadSdk = () => Promise.all([
  import('@modelcontextprotocol/sdk/client/index.js'), import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
  import('@modelcontextprotocol/sdk/client/sse.js'), import('@modelcontextprotocol/sdk/shared/stdio.js'),
]);

function childTransport(child, stderr, { ReadBuffer, serializeMessage }) {
  const buf = new ReadBuffer();
  const t = {
    async start() {
      if (!child.stdout) await new Promise((_, reject) => { child.once('error', () => reject(new Error('the server could not start'))); });
      child.stdout.on('data', (chunk) => {
        try { buf.append(chunk); } catch (err) {
          stderr.add(`\n${err.message}\n`);
          child.stdout.destroy();
          t.onclose?.();
          return;
        }
        for (;;) {
          let msg;
          try { msg = buf.readMessage(); } catch (err) { t.onerror?.(err); continue; }
          if (msg === null) break;
          t.onmessage?.(msg);
        }
      });
      child.stderr.setEncoding?.('utf8');
      child.stderr.on('data', (c) => stderr.add(String(c)));
      child.stdin.on('error', (err) => { stderr.add(`\n${err.message}\n`); t.onclose?.(); });
      child.on('close', () => t.onclose?.());
    },
    async send(message) { child.stdin.write(serializeMessage(message)); },
    async close() { child.stdin.end(); t.onclose?.(); },
  };
  return t;
}

export function killProbe(child, { platform = process.platform, agent = null, kill = process.kill,
  spawnSyncImpl = spawnSync, killGroup = killAgentGroup } = {}) {
  const alive = child.exitCode == null && child.signalCode == null;
  if (platform === 'win32') {
    if (alive) spawnSyncImpl('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
    return;
  }
  try { kill(-child.pid, 'SIGKILL'); } catch {}
  if (agent && alive) killGroup(child.pid, agent);
}

export async function probe(entry, { platform = process.platform, env = process.env, agent = null, spawnImpl = spawn,
  timeoutMs = TEST_TIMEOUT_MS, kill = killProbe, redact = (s) => s, call = null } = {}) {
  const [{ Client }, { StreamableHTTPClientTransport }, { SSEClientTransport }, stdio] = await loadSdk();
  const client = new Client({ name: 'worca-test', version: '1.0.0' });
  const stderr = streamTail(20_000, redact);
  let child = null;
  let rejected = false;
  let transport;
  if (entry.command) {
    let file = entry.command;
    let args = entry.args;
    let spawnEnv = { ...keepListEnv(env, platform), ...entry.env };
    if (agent) ({ file, args, env: spawnEnv } = agentSpawn(file, args, spawnEnv, agent));
    child = spawnImpl(file, args, { env: spawnEnv, stdio: ['pipe', 'pipe', 'pipe'], detached: platform !== 'win32', windowsHide: true });
    child.on('error', (err) => stderr.add(`\n${err.message}\n`));
    transport = childTransport(child, stderr, stdio);
  } else {
    const fetchSeen = async (url, init) => {
      const r = await fetch(url, init);
      if ((r.status === 401 || r.status === 403) && (entry.type === 'sse' || init?.method === 'POST')) rejected = true;
      return r;
    };
    const Transport = entry.type === 'sse' ? SSEClientTransport : StreamableHTTPClientTransport;
    transport = new Transport(new URL(entry.url), { requestInit: { headers: entry.headers }, fetch: fetchSeen });
  }
  let timer;
  try {
    const request = { timeout: timeoutMs };
    const work = (async () => {
      await client.connect(transport, request);
      const tools = [];
      let cursor;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, request);
        tools.push(...page.tools.map(toolRecord));
        if (tools.length > MAX_TOOLS) throw new Error(`tools/list returned more than ${MAX_TOOLS} tools`);
        cursor = page.nextCursor;
      } while (cursor);
      if (!call) return tools;
      const t0 = Date.now();
      const result = await client.callTool({ name: call.name, arguments: call.arguments ?? {} }, undefined, request);
      return { tools, result, ms: Date.now() - t0 };
    })();
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs / 1000} s`)), timeoutMs);
    });
    return await Promise.race([work, timeout]);
  } catch (err) {
    if (rejected) throw Object.assign(new Error('token rejected'), { rejected: true });
    const last = crashLine(stderr.text()).slice(-2000);
    const why = err.cause?.message && !err.message.includes(err.cause.message) ? `${err.message}: ${err.cause.message}` : err.message;
    throw new Error(last ? `${why}: ${last}` : why);
  } finally {
    clearTimeout(timer);
    if (child?.pid) kill(child, { platform, agent });
    await client.close().catch(() => {});
  }
}

const inflight = new Map();
const queued = new Map();

export function testMembership(setId, serverId, { probeImpl = probe } = {}) {
  const key = `${setId}|${serverId}`;
  if (queued.has(key)) return queued.get(key);
  if (!inflight.has(key)) inflight.set(key, runTest(setId, serverId, probeImpl).finally(() => inflight.delete(key)));
  return inflight.get(key);
}

async function runTest(setId, serverId, probeImpl) {
  const m = materializeForTest(await viewContext(), setId, serverId);
  const redactor = createRedactor(m.secretValues);
  const agent = process.platform !== 'win32' ? agentIdentityFor(currentOwner()) : null;
  const at = new Date().toISOString();
  let result;
  try {
    const listed = await probeImpl(expand(m.entry, m.env), { agent, redact: redactor.text, timeoutMs: mcpStartupMs('test') });
    const defs = (Array.isArray(listed) ? listed : []).map((t) => (typeof t === 'string' ? { name: t } : t));
    result = { at, ok: true, tools: defs.map(toolNameOf), error: null, fingerprint: m.fingerprint,
      ...(flagEnabled('workflowTests') ? { toolDefs: defs } : {}) };
  } catch (err) {
    result = { at, ok: false, tools: [], error: err.rejected ? 'token rejected' : redactor.text(err.message), fingerprint: m.fingerprint };
  }
  await recordTest(setId, serverId, result);
  return result;
}

export function retestInBackground(memberships) {
  for (const k of memberships) {
    const i = k.indexOf('|');
    const run = () => { queued.delete(k); return testMembership(k.slice(0, i), k.slice(i + 1)); };
    if (inflight.has(k) && !queued.has(k)) queued.set(k, inflight.get(k).catch(() => {}).then(run));
    (queued.get(k) ?? run()).catch((err) => {
      if (!(err instanceof McpStoreError)) console.warn(`[worca] mcp: background test of ${k} failed: ${err.message}`);
    });
  }
}

export function retestAfterSave(ctx, setId, serverId, patch) {
  const was = setMembers(ctx, setId)?.members.find((m) => m.serverId === serverId);
  if (patch.enabled ?? (was ? was.enabled : true)) retestInBackground([`${setId}|${serverId}`]);
}

export async function retestServers(match) {
  try { retestInBackground(membershipKeys(await viewContext(), match)); }
  catch (err) { console.warn(`[worca] mcp: background re-test skipped: ${err.message}`); }
}

export const CALL_TEXT_MAX = 4000;   // what a Try shows of the answer
/** The text of a tools/call result, redacted, then cut to CALL_TEXT_MAX. */
function callText(result, redact) {
  const parts = Array.isArray(result?.content) ? result.content : [];
  const text = parts.map((c) => (c && c.type === 'text' && typeof c.text === 'string' ? c.text : c ? `[${c.type || 'content'}]` : '')).join('\n');
  const clean = redact(text);
  return clean.length > CALL_TEXT_MAX ? `${clean.slice(0, CALL_TEXT_MAX - 1)}…` : clean;
}

/**
 * POST /api/mcp/sets/:id/members/:serverId/call (plans/api-servers-plan.md PR 3): start one API server membership as a
 * Test does and call one of its tools once. Only an `api` server, and only a tool that is on and changes no data: a Try
 * must never write. Nothing is recorded. `probeImpl` is a test seam.
 * @returns {Promise<{ ok: boolean, tool: string, ms?: number, text?: string, rejected?: true, error?: string }>}
 */
export async function callMembershipTool(setId, serverId, tool, args = {}, { probeImpl = probe } = {}) {
  const ctx = await viewContext();
  const entry = ctx.catalog.find((x) => x.id === serverId);
  if (!entry || entry.def?.type !== 'api') throw new McpStoreError(409, 'only an API server\'s tools can be tried here');
  const t = (entry.def.tools || []).find((x) => x.name === tool);
  if (!t) throw new McpStoreError(404, `${serverId} has no tool ${tool}`);
  if (t.off) throw new McpStoreError(409, `${tool} is off`);
  if (t.changesData) throw new McpStoreError(409, `${tool} changes data, so it is not tried here`);
  const m = materializeForTest(ctx, setId, serverId);
  const redactor = createRedactor(m.secretValues);
  const agent = process.platform !== 'win32' ? agentIdentityFor(currentOwner()) : null;
  try {
    const r = await probeImpl(expand(m.entry, m.env), { agent, redact: redactor.text, timeoutMs: mcpStartupMs('test'),
      call: { name: tool, arguments: args } });
    const text = callText(r.result, redactor.text);
    const ok = r.result?.isError !== true;
    // A 401 or 403 from the API, or a refused OAuth client ID or secret: the sign-in was refused, which the wizard
    // offers to fix and test again.
    const refused = /^HTTP 40[13]\b|^sign-in failed: the token endpoint answered HTTP 40[013]\b/.test(text);
    return { ok, tool, ms: r.ms, text, ...(!ok && refused ? { rejected: true } : {}) };
  } catch (err) {
    return { ok: false, tool, error: err.rejected ? 'token rejected' : redactor.text(err.message) };
  }
}
