import { setupSummary } from './answers.mjs';
import { icon } from '../icons.mjs';
import { markTile, modelMark } from '../models/brand-marks.mjs';
import { h } from '../dom.mjs';

export async function paintSetupSummary(doc, node, fetchJson) {
  if (!node) return;
  const get = (u) => fetchJson(u).catch(() => ({ ok: false }));
  const [settings, proxy, providers, cfg] = await Promise.all(['/api/settings', '/api/proxy/status', '/api/providers', '/api/config'].map(get));
  if (![settings, proxy, providers].every((r) => r?.ok)) { node.hidden = true; return; }
  const rows = setupSummary({ settings: settings.data, proxy: proxy.data, providers: providers.data,
    catalog: Array.isArray(cfg?.data?.models) ? cfg.data.models : [] });
  const el = (tag, cls, text) => h(doc, tag, cls, text);
  node.replaceChildren(...rows.map((r) => {
    const tile = el('div', `gs-sum-tile${r.harness || r.mode ? ' wide' : ''}`); tile.dataset.key = r.key;
    let mark;
    if (r.harness) mark = markTile(doc, { kind: 'harness', key: r.harness, label: r.value, size: 'lg' });
    else if (r.mode) mark = markTile(doc, { kind: 'glyph', key: r.mode === 'proxy' ? 'shield' : 'globe', size: 'lg' });
    else if (r.model) mark = modelMark(doc, r.model, 'lg');
    else mark = markTile(doc, { kind: 'glyph', key: 'model', size: 'lg' });
    const text = el('div', 'gs-sum-text');
    text.append(el('span', 'gs-sum-value', r.name ?? r.value), el('span', 'gs-sum-label', r.label));
    const top = el('div', 'gs-sum-top'); top.append(mark, text);
    tile.append(top);
    if (r.model) {
      const runs = rows.find((x) => x.key === 'harness')?.value || 'The harness';
      const foot = el('div', 'gs-sum-foot');
      const eff = el('span', 'gs-sum-effort');
      const g = icon(doc, 'gauge', 14); g.setAttribute('aria-hidden', 'true');
      eff.append(g, doc.createTextNode(r.effort || 'Default'));
      eff.title = r.effort ? `${r.effort} effort` : `${runs} picks the effort`;
      eff.setAttribute('aria-label', `Effort: ${r.effort || 'Default'}`);
      foot.append(eff);
      tile.append(foot);
    }
    tile.title = `${r.label}: ${r.value}`;
    return tile;
  }));
  node.hidden = false;
}
