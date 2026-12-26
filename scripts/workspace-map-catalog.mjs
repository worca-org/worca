import { join, dirname } from 'node:path';
import { buildCatalog, usageBriefs, usageBriefPath } from '../src/core/workspace-map/catalog.mjs';
import { failedExtract } from '../src/core/workspace-map/extract.mjs';
import { outPath, readJsonInput, writeJson, writeText, workspaceOf, isObj, checkerFor, briefHead } from './workspace-map-io.mjs';

export default async function ({ inputs, outputs, ctx, log }) {
  const catalogPath = outPath(outputs, 'catalog');
  const briefPath = outPath(outputs, 'brief');
  const checker = checkerFor('usage', catalogPath);
  const ws = workspaceOf(ctx);
  const degrade = async (why, level = 'warn') => {
    log(level, why);
    await writeJson(catalogPath, {
      version: 1, workspace: { name: ws?.name || 'Workspace' }, members: {}, entries: [], aliasIndex: {}, ambiguousAliases: {},
      'consumes': {}, candidates: {}, rejected: [], briefs: {}, errors: [why],
    });
    await writeText(briefPath, `${briefHead('Workspace usage brief', 'catalog', catalogPath, checker)}\nNo member brief could be written: ${why}\n`);
    return { summary: `catalog degraded — ${why}` };
  };
  if (!ws) return degrade('this run spans no workspace (ctx.workspace is null)');
  try {
    const notes = [];
    let extract = await readJsonInput(inputs?.extract);
    if (!isObj(extract) || !isObj(extract.members)) {
      notes.push('extract.json is missing or unreadable');
      extract = failedExtract({ name: ws.name || 'Workspace', members: ws.members, error: notes[0] });
    }
    const survey = await readJsonInput(inputs?.survey);
    if (survey === null) notes.push('survey.json is missing or unreadable (every gap member counts as survey failed)');
    for (const note of notes) log('warn', note);
    const catalog = await buildCatalog({ extract, survey });
    catalog.briefs = Object.fromEntries(Object.keys(isObj(catalog.members) ? catalog.members : {}).map((k) => [k, usageBriefPath(k)]));
    await writeJson(catalogPath, catalog);
    const { index, files } = usageBriefs(catalog, { catalogPath, checkerCmd: checker });
    let written = 0;
    for (const [key, text] of Object.entries(isObj(files) ? files : {})) {
      await writeText(join(dirname(briefPath), ...usageBriefPath(key).split('/')), String(text));
      written += 1;
    }
    await writeText(briefPath, String(index));
    const entries = Array.isArray(catalog?.entries) ? catalog.entries.length : 0;
    const candidates = Object.values(isObj(catalog?.candidates) ? catalog.candidates : {})
      .reduce((n, list) => n + (Array.isArray(list) ? list.length : 0), 0);
    return { summary: `catalog: ${entries} entries, ${candidates} candidates, ${written} usage briefs${notes.length ? ` — ${notes.join('; ')}` : ''}` };
  } catch (err) {
    return degrade(`workspaceMapCatalog failed: ${err?.message || err}`, 'error');
  }
}
