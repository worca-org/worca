export const MCP_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENV_REF_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;
const MCP_SECRET_REF = /^MCPSECRET_/;

export const shWord = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

export function hasMcpRef(v) {
  ENV_REF_RE.lastIndex = 0;
  return typeof v === 'string' && ENV_REF_RE.test(v);
}

export function expandMcpRefs(servers, from = {}) {
  const fill = (v, { argv = false } = {}) => (typeof v === 'string'
    ? v.replace(ENV_REF_RE, (ref, n, dflt) => (argv && MCP_SECRET_REF.test(n) ? ref : typeof from[n] === 'string' ? from[n] : (dflt ?? '')))
    : v);
  const out = {};
  for (const [name, srv] of Object.entries(servers && typeof servers === 'object' ? servers : {})) {
    if (!srv || typeof srv !== 'object') { out[name] = srv; continue; }
    const next = { ...srv };
    if (typeof srv.command === 'string') next.command = fill(srv.command, { argv: true });
    if (Array.isArray(srv.args)) next.args = srv.args.map((a) => fill(a, { argv: true }));
    if (srv.env && typeof srv.env === 'object') next.env = Object.fromEntries(Object.entries(srv.env).map(([k, v]) => [k, fill(v)]));
    out[name] = next;
  }
  return out;
}

export function mcpWrappers(servers, engine) {
  const scripts = {};
  const env = {};
  let i = 0;
  for (const [name, srv] of Object.entries(servers && typeof servers === 'object' ? servers : {})) {
    if (!MCP_NAME_RE.test(name) || !srv || typeof srv.command !== 'string') continue;
    i += 1;
    const lines = ['#!/bin/sh', `# worca: MCP server ${name} for ${engine}`];
    for (const [k, v] of Object.entries(srv.env && typeof srv.env === 'object' ? srv.env : {})) {
      if (!ENV_NAME_RE.test(k) || typeof v !== 'string') continue;
      const carrier = `WORCAMCP${i}_${k}`;
      env[carrier] = v;
      lines.push(`${k}="$${carrier}"; export ${k}; unset ${carrier}`);
    }
    if (typeof srv.cwd === 'string' && srv.cwd) lines.push(`cd ${shWord(srv.cwd)} || exit 1`);
    lines.push(`exec ${[srv.command, ...(Array.isArray(srv.args) ? srv.args : [])].map(shWord).join(' ')}`);
    scripts[name] = `${lines.join('\n')}\n`;
  }
  return { scripts, env };
}
