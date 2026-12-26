const MCP_RULE_RE = /^mcp__(.+?)(__.+)?$/;

export function expandMcpDenyRules(rules, { catalog = [], copies = [] } = {}) {
  const out = [...rules];
  const seen = new Set(out);
  for (const rule of rules) {
    const m = MCP_RULE_RE.exec(rule);
    if (!m) continue;
    const [, seg, tail = ''] = m;
    const ids = new Set(catalog.filter((e) => e.base === seg || e.name === seg).map((e) => e.id));
    for (const c of copies) {
      if (!ids.has(c.serverId) && c.copy !== seg) continue;
      const r = `mcp__${c.name}${tail}`;
      if (!seen.has(r)) { seen.add(r); out.push(r); }
    }
  }
  return out;
}
