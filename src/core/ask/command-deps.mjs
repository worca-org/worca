// src/core/ask/command-deps.mjs
// Ask agent mode (#574): the MCP child's half of the command tools. The terminals live in the worca
// server, so the classic child forwards each call to POST /api/ask/commands (loopback only). The URL
// rides mcpServers.env (WORCA_ASK_COMMANDS, not secret); the per-turn token rides the claude process
// env (ASK_COMMAND_TOKEN, buildAskSpawnOptions spawnEnv) and never touches disk. There is no relay-mode
// path: under agent isolation agent mode is off (the terminal refuses agent callers).
import { loopbackBridge } from './bridge-client.mjs';

export function defaultCommandDeps({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const bridge = loopbackBridge({ env, cfgVar: 'WORCA_ASK_COMMANDS', tokenVar: 'ASK_COMMAND_TOKEN', header: 'x-worca-ask-command', fetchImpl });
  if (!bridge) return {};
  const call = (op) => (input) => bridge.call(op, { input });
  return { commands: { run: call('run'), read: call('read'), wait: call('wait'), stop: call('stop'), list: call('list') } };
}
