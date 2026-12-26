import { BlockList, isIP } from 'node:net';

const RANGES = [
  ['loopback', [['127.0.0.0', 8]], [['::1', 128]]],
  ['link-local', [['169.254.0.0', 16]], [['fe80::', 10]]],
  ['multicast', [['224.0.0.0', 4]], [['ff00::', 8]]],
  ['private', [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10], ['198.18.0.0', 15], ['192.0.0.0', 24]], [['fc00::', 7]]],
  ['reserved', [['0.0.0.0', 8], ['192.0.2.0', 24], ['192.88.99.0', 24], ['198.51.100.0', 24], ['203.0.113.0', 24], ['240.0.0.0', 4]],
    [['::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['fec0::', 10]]],
].map(([kind, v4, v6]) => {
  const list = new BlockList();
  for (const [net, bits] of v4) list.addSubnet(net, bits, 'ipv4');
  for (const [net, bits] of v6) list.addSubnet(net, bits, 'ipv6');
  return [kind, list];
});
const kindIn = (addr, family) => RANGES.find(([, list]) => list.check(addr, family))?.[0] ?? 'public';

const canon6 = (a) => { try { return new URL(`http://[${a}]/`).hostname.slice(1, -1); } catch { return null; } };
const v4Kind = (hi, lo) => {
  const h = parseInt(hi, 16); const l = parseInt(lo || '0', 16);
  return kindIn(`${h >> 8}.${h & 255}.${l >> 8}.${l & 255}`, 'ipv4');
};
const KEPT = new Set(['loopback', 'link-local', 'multicast']);

export function classifyAddress(addr) {
  const a = String(addr ?? '');
  const family = isIP(a);
  if (family === 4) return kindIn(a, 'ipv4');
  const [bare, zone] = a.split('%');
  const c = family === 6 ? canon6(bare) : null;
  if (!c) return 'reserved';
  const carried = /^(::ffff:|64:ff9b::)(?:([0-9a-f]{1,4}):([0-9a-f]{1,4})$)?/.exec(c);
  if (carried) {
    if (!carried[2] || zone) return 'reserved';
    const kind = v4Kind(carried[2], carried[3]);
    return carried[1] === '::ffff:' || kind === 'public' || KEPT.has(kind) ? kind : 'reserved';
  }
  const inner = /^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4})?/.exec(c) || /^::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(c);
  const kind = inner && v4Kind(inner[1], inner[2]);
  return KEPT.has(kind) ? kind : kindIn(c, 'ipv6');
}
