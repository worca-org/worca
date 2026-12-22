// ui/public/models/model-family.mjs — which models a picker shows up front and which go under More models: the one rule of
// the Chat composer's picker, the Design pickers and the Models page's. Pure, so it loads under node.
import { runsOn } from '../../../src/shared/connections.mjs';

/** The family a model belongs to; a picker lists the first of each up front. A plugin's models are one family however
 *  many it ships, a Copilot model groups by its own family (claude-sonnet, gpt, gemini, …), and whatever has no family
 *  here shares the one 'other'. */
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

/**
 * The main list and the rest, both in catalogue order: the first of each family, the person's own models
 * (`custom === 'global'`) and the current pick are up front, so its tick shows. Hidden rows are left out unless picked.
 * `engine` keeps that harness's rows only (none = every row). `blocked` says what happens to a model whose provider is not
 * signed in, unless it is the pick: 'drop' leaves it out and gives back the rows themselves; 'row' lists it under the rest
 * with a reason (`{ blocked: true, hint }`), so its rows are copies, and there the pick takes its family's slot even when
 * it is the person's own model.
 */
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
