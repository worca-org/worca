import { BlockList, isIP, isIPv4 } from 'node:net';

export function parseAddressList(v) {
  const list = []; const bad = [];
  for (const item of String(v || '').split(/[\s,]+/).filter(Boolean)) {
    const [addr, bits, extra] = item.split('/');
    const family = isIP(addr);
    const max = family === 4 ? 32 : 128;
    const ok = family && extra === undefined && (bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= max));
    (ok ? list : bad).push(item);
  }
  return { list, bad };
}

export function peerAddress(req) {
  const peer = String(req?.socket?.remoteAddress || '');
  return /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(peer) ? peer.slice(7) : peer;
}

export function createTrustedPeerCheck(list) {
  const trusted = new BlockList();
  for (const entry of list || []) {
    const [addr, bits] = entry.split('/');
    const type = isIPv4(addr) ? 'ipv4' : 'ipv6';
    if (bits === undefined) trusted.addAddress(addr, type); else trusted.addSubnet(addr, Number(bits), type);
  }
  return (req) => {
    const peer = peerAddress(req);
    return !!peer && trusted.check(peer, isIPv4(peer) ? 'ipv4' : 'ipv6');
  };
}

export function identityHeaderTrust(env = process.env) {
  const header = String(env.WORCA_IDENTITY_HEADER || '').trim().toLowerCase();
  if (!header) return { header: null, trusted: () => false, errors: [] };
  const { list, bad } = parseAddressList(env.WORCA_IDENTITY_TRUSTED_PROXIES);
  const errors = [];
  if (bad.length) errors.push(`WORCA_IDENTITY_TRUSTED_PROXIES has entries that are not an IP address or CIDR: ${bad.join(', ')}`);
  else if (!list.length) errors.push('WORCA_IDENTITY_HEADER needs WORCA_IDENTITY_TRUSTED_PROXIES: the address (or CIDR) the identity proxy connects from; the header from any other peer is ignored');
  return { header, trusted: createTrustedPeerCheck(list), errors };
}
