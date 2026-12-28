import { loopbackBridge } from './bridge-client.mjs';

export function defaultTabDeps({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const bridge = loopbackBridge({ env, cfgVar: 'WORCA_ASK_TABS', tokenVar: 'ASK_TABS_TOKEN', header: 'x-worca-ask-tabs', fetchImpl });
  if (!bridge) return {};
  const { cfg } = bridge;
  const call = (op) => (input) => bridge.call(op, { input });
  if (cfg.tabs !== true && cfg.design !== true) return {};
  return { tabs: { ...(cfg.tabs === true ? { open: call('open'), screenshot: call('screenshot'), read: call('read') } : {}),
    ...(cfg.design === true ? { startDesign: call('startDesign') } : {}) } };
}
