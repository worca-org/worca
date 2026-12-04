// src/core/automation-github.mjs — GitHub calls of Git event automations that are more than one request
// (docs/git-automations.md). `ghApi` is injected (src/core/git-info.mjs), so tests run without GitHub.

const LAST_PAGE_RE = /[?&]page=(\d+)[^>]*>;\s*rel="last"/;

/**
 * The newest `want` items of a paged, oldest-first list (an issue's comments): the first page, and when there are more,
 * the last page plus the one before it while the last holds fewer than `want`. → { ok, items } (oldest first) | the
 * failed ghApi answer.
 */
export async function newestItems(ghApi, { repo, path, accept, want = 30, perPage = 100 }) {
  const base = `${path}${path.includes('?') ? '&' : '?'}per_page=${perPage}`;
  const ask = (p) => ghApi({ repo, path: p, ...(accept ? { accept } : {}) });
  const first = await ask(base);
  if (!first.ok) return first;
  const last = Number(LAST_PAGE_RE.exec(String(first.link || ''))?.[1] || 1);
  if (last <= 1) return { ok: true, items: Array.isArray(first.json) ? first.json : [] };
  const tail = await ask(`${base}&page=${last}`);
  if (!tail.ok) return tail;
  let items = Array.isArray(tail.json) ? tail.json : [];
  if (items.length < want) {
    const prev = last - 1 === 1 ? first : await ask(`${base}&page=${last - 1}`);
    if (!prev.ok) return prev;
    items = [...(Array.isArray(prev.json) ? prev.json : []), ...items];
  }
  return { ok: true, items: items.slice(-want) };
}
