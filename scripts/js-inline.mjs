export default async function (api) {
  const source = String(api?.params?.source ?? '');
  if (!source.trim()) throw new Error('the js card has no source');
  const mod = await import(`data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`);
  if (typeof mod.default !== 'function') throw new Error('the source must `export default async function (api) { … }`');
  return await mod.default(api);
}
