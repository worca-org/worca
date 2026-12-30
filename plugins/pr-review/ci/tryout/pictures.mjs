const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function picturesPage(pictures, { head }) {
  const rows = pictures.map((p, i) => `<figure id="p${i + 1}"><figcaption>${esc(p.caption)}<small>${p.side === 'base' ? 'Before this pull request' : 'This pull request'}</small></figcaption><img alt="${esc(p.caption)}" src="data:image/png;base64,${p.data}"></figure>`);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>Browser pictures ${esc(head.slice(0, 7))}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:1080px;margin:32px auto;padding:0 16px;color:#1f2328;background:#fff}figure{margin:0 0 40px}figcaption{margin-bottom:8px;font-weight:600}small{display:block;font-weight:400;color:#59636e}img{max-width:100%;border:1px solid #d1d9e0}</style>
<h1>What the review saw in the browser</h1>${rows.join('\n')}</html>\n`;
}
