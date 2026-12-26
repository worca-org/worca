export const MCP_STARTUP_MS = Object.freeze({ ask: 60_000, pipeline: 120_000, test: 120_000 });

const MAX_TIMER_MS = 2_147_483_647;

export function mcpStartupMs(surface, env = process.env) {
  const mine = env.MCP_TIMEOUT;
  return /^\d+$/.test(mine ?? '') && Number(mine) >= 1000 ? Math.min(Number(mine), MAX_TIMER_MS) : MCP_STARTUP_MS[surface];
}
