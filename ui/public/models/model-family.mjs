import { runsOn } from '../../../src/shared/connections.mjs';

export function familyKey(m) {
  const engine = m.engine || 'claude';
  if (engine === 'copilot' && m.id.startsWith('copilot/')) {
    return `copilot:${(m.id.slice('copilot/'.length).match(/^[a-z]+(?:-[a-z]+)*/) || ['other'])[0]}`;
  }
  const fam = (m.id.match(/^claude-(opus|fable|mythos|sonnet|haiku)-/) || [])[1];
  if (fam) return `claude:${fam}`;
  const codexFam = engine === 'codex' && (m.id.match(/^gpt-[\d.]+-([a-z][a-z0-9-]*)$/) || [])[1];
  if (codexFam) return `codex:${codexFam}`;
  if (m.custom === 'plugin' && m.plugin) return `plugin:${m.plugin}`;
  return 'other';
}

export function splitModels(list, { current = '', engine = null, blocked = 'drop' } = {}) {
  const asRow = blocked === 'row';
  const out = asRow ? (m) => ({ ...m }) : (m) => m;
  const primary = [];
  const rest = [];
  const seen = new Set();
  for (const m of list || []) {
    if (!m || typeof m.id !== 'string') continue;
    const picked = m.id === current;
    if (!picked) {
      if (engine && !runsOn(m, engine)) continue;
      if (m.hidden) continue;
      if (m.needsSignIn) {
        if (asRow) rest.push({ ...m, blocked: true, hint: m.signInReason === 'no_key' ? 'Needs key' : 'Needs sign-in' });
        continue;
      }
    }
    if (m.custom === 'global' && !(asRow && picked)) { primary.push(out(m)); continue; }
    const fam = familyKey(m);
    if (seen.has(fam) && !picked) rest.push(out(m));
    else { seen.add(fam); primary.push(out(m)); }
  }
  return { primary, rest };
}
