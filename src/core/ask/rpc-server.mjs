import { createRequire } from 'node:module';
import { redactAskText } from './redact.mjs';
import { AskToolError, MCP_CONTENT } from './tools.mjs';

const SUPPORTED_PROTOCOLS = Object.freeze(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);
const DEFAULT_PROTOCOL = '2025-06-18';
const PKG_VERSION = createRequire(import.meta.url)('../../../package.json').version;

export function createRpcServer({ tools, write, log = (s) => process.stderr.write(`${s}\n`), serverVersion = PKG_VERSION }) {
  const send = (msg) => write(`${JSON.stringify(msg)}\n`);
  const result = (id, res) => send({ jsonrpc: '2.0', id, result: res });
  const error = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });
  const toolNames = () => new Set(tools.list().map((t) => t.name));

  async function handle(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return error(null, -32600, 'Invalid Request');
    const { id, method, params } = msg;
    const isNotification = id === undefined || id === null;
    if (typeof method !== 'string') return isNotification ? undefined : error(id, -32600, 'Invalid Request');
    if (isNotification) return undefined;
    switch (method) {
      case 'initialize': {
        const requested = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        return result(id, {
          protocolVersion: SUPPORTED_PROTOCOLS.includes(requested) ? requested : DEFAULT_PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: 'worca', version: serverVersion },
        });
      }
      case 'ping':
        return result(id, {});
      case 'tools/list':
        return result(id, { tools: tools.list() });
      case 'tools/call': {
        const name = params && typeof params.name === 'string' ? params.name : '';
        const args = params && params.arguments !== undefined ? params.arguments : {};
        if (!name || !toolNames().has(name)) return error(id, -32602, `Invalid params: unknown tool ${JSON.stringify(name)}`);
        if (args === null || typeof args !== 'object' || Array.isArray(args)) return error(id, -32602, 'Invalid params: arguments must be an object');
        try {
          const out = await tools.call(name, args);
          const extra = out && typeof out === 'object' && Array.isArray(out[MCP_CONTENT]) ? out[MCP_CONTENT] : null;
          const body = extra ? Object.fromEntries(Object.entries(out).filter(([k]) => k !== MCP_CONTENT)) : out;
          return result(id, { content: [{ type: 'text', text: JSON.stringify(body ?? null) }, ...(extra || [])] });
        } catch (err) {
          const message = err && err.message ? err.message : String(err);
          if (!(err instanceof AskToolError)) log(`[ask-mcp] ${name} failed: ${redactAskText(err && err.stack ? err.stack : message)}`);
          return result(id, { content: [{ type: 'text', text: `error: ${message}` }], isError: true });
        }
      }
      default:
        return error(id, -32601, `Method not found: ${method}`);
    }
  }

  let chain = Promise.resolve();
  return {
    feed(line) {
      const trimmed = String(line).trim();
      if (!trimmed) return chain;
      let msg;
      try { msg = JSON.parse(trimmed); } catch {
        chain = chain.then(() => error(null, -32700, 'Parse error'));
        return chain;
      }
      for (const m of Array.isArray(msg) ? msg : [msg]) {
        chain = chain.then(() => handle(m)).catch((e) => log(`[ask-mcp] handler crashed: ${redactAskText(e && e.stack ? e.stack : e)}`));
      }
      return chain;
    },
    idle: () => chain,
  };
}
