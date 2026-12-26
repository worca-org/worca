import { loopbackBridge } from './bridge-client.mjs';

export function defaultCommandDeps({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const bridge = loopbackBridge({ env, cfgVar: 'WORCA_ASK_COMMANDS', tokenVar: 'ASK_COMMAND_TOKEN', header: 'x-worca-ask-command', fetchImpl });
  if (!bridge) return {};
  const call = (op) => (input) => bridge.call(op, { input });
  return { commands: { run: call('run'), read: call('read'), wait: call('wait'), stop: call('stop'), list: call('list') } };
}
