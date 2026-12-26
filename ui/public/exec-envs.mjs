export const FALLBACK_EXEC_ENVS = Object.freeze([
  Object.freeze({ name: 'local', label: 'Local', title: 'Local' }),
  Object.freeze({ name: 'e2b', label: 'E2B sandbox', title: 'E2B' }),
]);
let list = FALLBACK_EXEC_ENVS;
const valid = (e) => e && typeof e.name === 'string' && typeof e.label === 'string';
export function setExecEnvListForTests(items) { list = items === null ? FALLBACK_EXEC_ENVS : setExecEnvList(items); }
export function setExecEnvList(items) {
  if (Array.isArray(items) && items.some((e) => e?.name === 'local') && items.every(valid)) list = Object.freeze(items.map((e) => ({ title: e.label, ...e })));
  return list;
}
export const execEnvKnown = (name) => list.some((e) => e.name === name);
export const execEnvLabel = (name) => list.find((e) => e.name === name)?.label || String(name);
export const execEnvTitleWithArticle = (name) => { const t = execEnvTitle(name); return `${/^[aeiou]/i.test(t) ? 'an' : 'a'} ${t}`; };
export const execEnvTitle = (name) => list.find((e) => e.name === name)?.title || String(name);
export function fillExecEnvSelect(select) {
  if (!select) return;
  const doc = select.ownerDocument; const keep = select.dataset.want || select.value;
  select.replaceChildren(...list.map((e) => { const o = doc.createElement('option'); o.value = e.name; o.textContent = e.label; return o; }));
  select.value = execEnvKnown(keep) ? keep : 'local';
}
export function setExecEnvSelectValue(select, value) {
  if (!select) return;
  const v = typeof value === 'string' && value ? value : 'local';
  select.dataset.want = v;
  if (![...select.options].some((o) => o.value === v)) fillExecEnvSelect(select); else select.value = v;
}
export async function loadExecEnvs(fetchFn = (u) => fetch(u)) {
  try { const r = await fetchFn('/api/exec-envs'); if (r.ok) setExecEnvList((await r.json())?.execEnvs); } catch {}
  return list;
}
