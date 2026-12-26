const CRITERION_ID_RE = /^R-[a-z]{1,8}-[1-9]\d*$/;
export const CRITERIA_MAX_PER_PREFIX = 6;

const ITEM_RE = /^\s*-\s+(?:\*\*(R-[a-z]{1,8}-\d+)\*\*|\[[ xX]\]\s+(R-[a-z]{1,8}-\d+))\s*(?!\s)(.*)$/;
const FENCE_RE = /^\s*(```|~~~)/;
const oneLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

function* walk(markdown) {
  let fenced = false;
  for (const line of String(markdown ?? '').split('\n')) {
    if (FENCE_RE.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    yield line;
  }
}

export function criteriaList(markdown) {
  const out = [];
  const seen = new Set();
  for (const line of walk(markdown)) {
    const m = ITEM_RE.exec(line);
    const id = m && (m[1] || m[2]);
    if (!id || !CRITERION_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, text: oneLine(m[3]) });
  }
  return out;
}

export const criterionIds = (markdown) => criteriaList(markdown).map((c) => c.id);
