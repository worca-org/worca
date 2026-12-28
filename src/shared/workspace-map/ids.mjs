const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

export function hash64(str) {
  const bytes = new TextEncoder().encode(String(str ?? ''));
  let h = FNV_OFFSET;
  for (const b of bytes) {
    h ^= BigInt(b);
    h = (h * FNV_PRIME) & MASK_64;
  }
  return h.toString(16).padStart(16, '0');
}

export function entryId(member, kind, norm) {
  return 'e_' + hash64(`${member}|${kind}|${norm}`).slice(0, 10);
}

export function edgeId(from, to, kind, norm) {
  return 'x_' + hash64(`${from}|${to}|${kind}|${norm}`).slice(0, 12);
}

export function manualEdgeId(from, to, kind, display, createdAt) {
  return 'm_' + hash64(`${from}|${to}|${kind}|${display}|${createdAt}`).slice(0, 12);
}
