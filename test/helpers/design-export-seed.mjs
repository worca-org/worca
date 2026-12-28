import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import express from 'express';
import { requireFlag } from '../../src/core/flags.mjs';
import { assembleDesign } from '../../src/core/design/assemble.mjs';
import { registerDesignExportRoutes } from '../../src/core/design/export-routes.mjs';
import { designWorkDir } from '../../src/core/design/paths.mjs';
import { designFor } from '../../src/core/design/routes.mjs';
import { createDesign, updateDesign } from '../../src/core/design/store.mjs';

export const SHELL = '<!doctype html><html><head><meta charset="utf-8"><!--worca:head--></head><body><!--worca:sections--><!--worca:foot--></body></html>';
export const PLAN = { v: 1, kind: 'web', title: 'T', canvas: { w: 1440 }, notes: '', sections: [{ id: 'hero', job: 'Hero', brief: 'b', parts: ['html'], estHeight: 100 }] };

export function seedDone(over = {}, { kind = 'web' } = {}) {
  const plan = kind === 'document' ? { ...PLAN, kind, canvas: { w: 794 }, page: 'A4', toc: true, numbered: false } : PLAN;
  const d = createDesign({ kind, title: 'Ship Radar' }, { by: 'local' }); const w = designWorkDir(d.id);
  const put = (rel, text) => { mkdirSync(dirname(join(w, rel)), { recursive: true }); writeFileSync(join(w, rel), text); };
  put('plan.json', JSON.stringify(plan)); put('shell.html', SHELL);
  put('sections/hero/index.html', '<section data-section="hero"><img src="assets/logo.png"><img src="https://x.dev/a.png"></section>');
  put('assets/logo.png', 'PNG'); put('sections/hero/assets/é a.svg', '<svg/>');
  for (const [k, v] of Object.entries(over)) put(k, v);
  assembleDesign({ workDir: w, plan, mode: 'dist' });
  return updateDesign(d.id, { status: 'done' });
}

export function exportApp(over = {}) {
  const home = process.env.WORCA_HOME;
  if (!home) throw new Error('exportApp needs a temp WORCA_HOME');
  const proj = mkdtempSync(join(home, 'proj-'));
  const app = express();
  app.use(express.json());
  registerDesignExportRoutes(app, {
    flagGate: requireFlag('design'),
    designFor,
    listProjects: async () => [{ key: 'p1', name: 'One', path: proj, exists: true }],
    ...over,
  });
  return app;
}
