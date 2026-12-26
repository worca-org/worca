import { parseAllow, parseHostList, hostMatches } from './egress-proxy.mjs';

const ALL_TRAFFIC = '0.0.0.0/0';
const isAddress = (entry) => /^[0-9.]+(?:\/\d{1,2})?$/.test(entry) || entry.includes(':');

export function toE2bAllow(list) {
  const out = [];
  for (const e of list || []) {
    for (const v of e.startsWith('.') ? [e.slice(1), `*${e}`] : [e]) if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

export function toE2bNetwork(allowOut, extraDeny = []) {
  return { ...(allowOut.length ? { allowOut } : {}), denyOut: [ALL_TRAFFIC, ...extraDeny.filter((d) => d !== ALL_TRAFFIC)] };
}

export function sandboxAllowList(env = process.env) {
  const listed = typeof env.WORCA_SANDBOX_EGRESS_ALLOW === 'string' ? env.WORCA_SANDBOX_EGRESS_ALLOW : env.WORCA_EGRESS_ALLOW;
  return { allow: parseAllow(listed), deny: parseHostList(env.WORCA_EGRESS_DENY).filter((d) => d !== '.invalid') };
}

export function sandboxEgress(config, env = process.env) {
  if (config?.egress !== 'allow') return null;
  const { allow, deny } = sandboxAllowList(env);
  const denyNames = deny.filter((d) => !isAddress(d));
  const denied = (host) => denyNames.some((d) => hostMatches(host, d, { subdomainsOnly: true }));
  const unheld = [];
  const allowOut = toE2bAllow(allow).filter((a) => {
    if (!a.startsWith('*.')) return !denied(a) && !deny.includes(a);
    const parent = a.slice(1);
    if (denyNames.some((d) => d === parent || (d.startsWith('.') && parent.endsWith(d)))) return false;
    for (const d of denyNames) if (hostMatches(d.replace(/^\./, ''), parent, { subdomainsOnly: true }) && !unheld.includes(d)) unheld.push(d);
    return true;
  });
  return { ...toE2bNetwork(allowOut, deny.filter(isAddress)), ...(unheld.length ? { unheldDeny: unheld } : {}) };
}

export const SANDBOX_EGRESS_HELP = 'Stops casual network access from the sandbox, not a determined agent: an allowed host name can be spoofed to reach any address, any host name opens DNS, and ssh git remotes fail (use HTTPS).';
