// src/core/ask/tab-deps.mjs
// The tool panel's tab tools (issue 1064 slice 3): the MCP child's half. The tabs, the preview proxy and the headless
// capture live in the worca server (src/core/tab-tools.mjs), so the classic child forwards each call to POST /api/ask/tabs
// (loopback only). The URL rides mcpServers.env (WORCA_ASK_TABS, not secret); the per-turn token rides the claude
// process env (ASK_TABS_TOKEN, buildAskSpawnOptions spawnEnv) and never touches disk. There is no relay-mode path:
// under agent isolation the server hands out no tab bridge (the preview proxy refuses agent callers).
import { loopbackBridge } from './bridge-client.mjs';

export function defaultTabDeps({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const bridge = loopbackBridge({ env, cfgVar: 'WORCA_ASK_TABS', tokenVar: 'ASK_TABS_TOKEN', header: 'x-worca-ask-tabs', fetchImpl });
  if (!bridge) return {};
  const { cfg } = bridge;
  const call = (op) => (input) => bridge.call(op, { input });
  // The tab tools only with the Tool panel flag on (cfg.tabs); start_design rides the same bridge, listed only when the
  // server said so (a plain chat, the design flag on).
  if (cfg.tabs !== true && cfg.design !== true) return {};
  return { tabs: { ...(cfg.tabs === true ? { open: call('open'), screenshot: call('screenshot'), read: call('read') } : {}),
    ...(cfg.design === true ? { startDesign: call('startDesign') } : {}) } };
}
