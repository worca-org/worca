const MCP_TOOL_RE = /^mcp__(.+?)__(.+)$/;

export function parseMcpToolName(name) {
  const m = MCP_TOOL_RE.exec(String(name ?? ''));
  return m ? { server: m[1], tool: m[2] } : null;
}

export const MCP_TOOL_NAME_400_RE = /tools\.\d{1,6}\.(?:[A-Za-z_]{1,40}\.)?name\b.{0,120}?at most (64|128)/;
export const MCP_TOOL_NAME_TOO_LONG = 'an MCP tool name is too long for this model';
