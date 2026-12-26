import { listModels, assertSlotModels } from '../config.mjs';

export async function canonicaliseModelIds(pairs, pending = []) {
  const list = pairs.filter((v) => v && v.model);
  if (!list.length) return;
  const models = await listModels('');
  for (const value of list) {
    const lc = value.model.toLowerCase();
    const hit = models.find((m) => m?.id?.toLowerCase() === lc) || pending.find((p) => p.id.toLowerCase() === lc);
    if (hit) value.model = hit.id;
  }
}

export async function checkAskModelsPatch(patch, { pending = [] } = {}) {
  const items = Object.entries(patch).filter(([, value]) => value).map(([engine, value]) => ({ id: `askModels.${engine}`, engine, value }));
  await assertSlotModels(items, { pending });
  await canonicaliseModelIds(items.map((i) => i.value), pending);
  return patch;
}
