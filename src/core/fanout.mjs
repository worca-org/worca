export function fanoutCap() {
  const n = Number(process.env.WORCA_FANOUT_CAP);
  return Number.isFinite(n) && n > 0 ? n : 4;
}

export async function mapWithCap(items, cap, fn) {
  const list = Array.isArray(items) ? items : [];
  const results = new Array(list.length);
  if (list.length === 0) return results;
  const limit = Math.max(1, Math.min(Number(cap) || 1, list.length));
  let cursor = 0;
  const worker = async () => {
    while (cursor < list.length) {
      const i = cursor++;
      results[i] = await fn(list[i], i);
    }
  };
  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}
