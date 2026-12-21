// src/core/net-address.mjs
// What kind of address an IP address is. The guards that decide what a web fetch or a sandbox may dial ask here, so
// an address one of them refuses cannot get past the other. No worca imports, node built-ins only.
import { BlockList, isIP } from 'node:net';

// NEVER add '::ffff:0:0/96' to an IPv6 list: node's BlockList checks an IPv4 address against IPv6 rules in its
// v4-mapped form, so that rule matches ALL of IPv4. An IPv4 address carried in an IPv6 one is decoded below instead.
const RANGES = [
  ['loopback', [['127.0.0.0', 8]], [['::1', 128]]],
  ['link-local', [['169.254.0.0', 16]], [['fe80::', 10]]],
  ['multicast', [['224.0.0.0', 4]], [['ff00::', 8]]],
  ['private', [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10], ['198.18.0.0', 15], ['192.0.0.0', 24]], [['fc00::', 7]]],
  // This network, documentation, the old 6to4 relays and the unassigned block; in IPv6 the IPv4-compatible range
  // (with '::'), local NAT64, discard, Teredo, documentation, 6to4 and site-local.
  ['reserved', [['0.0.0.0', 8], ['192.0.2.0', 24], ['192.88.99.0', 24], ['198.51.100.0', 24], ['203.0.113.0', 24], ['240.0.0.0', 4]],
    [['::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['fec0::', 10]]],
].map(([kind, v4, v6]) => {
  const list = new BlockList();
  for (const [net, bits] of v4) list.addSubnet(net, bits, 'ipv4');
  for (const [net, bits] of v6) list.addSubnet(net, bits, 'ipv6');
  return [kind, list];
});
const kindIn = (addr, family) => RANGES.find(([, list]) => list.check(addr, family))?.[0] ?? 'public';

/** The WHATWG canonical form ('64:ff9b:0:0:0:0:7f00:1' -> '64:ff9b::7f00:1'), or null. */
const canon6 = (a) => { try { return new URL(`http://[${a}]/`).hostname.slice(1, -1); } catch { return null; } };
const v4Kind = (hi, lo) => {
  const h = parseInt(hi, 16); const l = parseInt(lo || '0', 16);
  return kindIn(`${h >> 8}.${h & 255}.${l >> 8}.${l & 255}`, 'ipv4');
};
// The kinds an IPv4 address keeps when an IPv6 one carries it: named in a refusal, they say what the address reaches.
const KEPT = new Set(['loopback', 'link-local', 'multicast']);

/**
 * @param {string} addr an IPv4 or IPv6 address, without brackets
 * @returns {'loopback'|'link-local'|'multicast'|'private'|'reserved'|'public'} 'reserved' for anything that is no
 *   address, so a caller that lets only 'public' through fails closed
 */
export function classifyAddress(addr) {
  const a = String(addr ?? '');
  const family = isIP(a);
  if (family === 4) return kindIn(a, 'ipv4');
  // 'fe80::1%en0': the zone names this machine's interface, not another address.
  const [bare, zone] = a.split('%');
  const c = family === 6 ? canon6(bare) : null;
  if (!c) return 'reserved';
  // v4-mapped and the NAT64 prefix: the IPv4 address is what gets dialled. Only a two-group tail is one, and an
  // IPv4 address has no zone.
  const carried = /^(::ffff:|64:ff9b::)(?:([0-9a-f]{1,4}):([0-9a-f]{1,4})$)?/.exec(c);
  if (carried) {
    if (!carried[2] || zone) return 'reserved';
    const kind = v4Kind(carried[2], carried[3]);
    return carried[1] === '::ffff:' || kind === 'public' || KEPT.has(kind) ? kind : 'reserved';
  }
  // 6to4 holds its IPv4 address in the second and third group, the IPv4-compatible form in the last two.
  const inner = /^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4})?/.exec(c) || /^::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(c);
  const kind = inner && v4Kind(inner[1], inner[2]);
  return KEPT.has(kind) ? kind : kindIn(c, 'ipv6');
}
