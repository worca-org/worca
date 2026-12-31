const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function planTable(plan, results) {
  if (!plan?.cases?.length || !Array.isArray(results)) return '';
  const rows = plan.cases.map((c, i) => {
    const r = results.find((x) => x.case === i + 1) ?? {};
    return `<tr><td>${esc(c.kind)}</td><td>${esc(c.what)}<small>Right would be: ${esc(c.right)}</small></td><td><b>${esc(r.result ?? 'not reached')}</b><small>${esc(r.saw ?? '')}</small></td></tr>`;
  });
  return `<h2>What it planned, and what came out</h2><p>${esc(plan.area)}</p><table><tr><th>Kind</th><th>Case</th><th>Result</th></tr>${rows.join('')}</table><h2>Pictures</h2>`;
}

export function picturesPage(pictures, { head, plan, results }) {
  const rows = pictures.map((p, i) => `<figure id="p${i + 1}"><figcaption>${esc(p.caption)}<small>${p.side === 'base' ? 'Before this pull request' : 'This pull request'}</small></figcaption><img alt="${esc(p.caption)}" src="data:image/png;base64,${p.data}"></figure>`);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>Browser pictures ${esc(head.slice(0, 7))}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:1080px;margin:32px auto;padding:0 16px;color:#1f2328;background:#fff}figure{margin:0 0 40px}figcaption{margin-bottom:8px;font-weight:600}small{display:block;font-weight:400;color:#59636e}img{max-width:100%;border:1px solid #d1d9e0}h2{font-size:20px;margin:32px 0 12px}table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:8px 12px 8px 0;border-bottom:1px solid #d1d9e0}</style>
<h1>What the review saw in the browser</h1>${planTable(plan, results)}${rows.join('\n')}</html>\n`;
}
