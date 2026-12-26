import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { attachmentDisposition } from '../download-filename.mjs';
import { abortError } from '../async-util.mjs';
import { sendStream } from '../stream-handle.mjs';
import { exportStem } from '../../shared/design-names.mjs';
import {
  copyDistToProject, encodeProblems, EXPORT_FORMATS, exportHtml, ExportRefusal, printDesignPdf, readExportPlan,
  requireExportable, snapshotDist, zipDist,
} from './export.mjs';
import { filmExports } from './film-mp4.mjs';
import { isFilmKind } from './kinds.mjs';
import { distDir, thumbFile } from './paths.mjs';
import { designChrome, renderQueue } from './render.mjs';
import { getDesign } from './store.mjs';
import { errText } from '../../shared/error-text.mjs';

const FORMAT_TEXT = 'format must be html, zip, pdf, mp4 or project';
const NOT_VIDEO = 'Only a video exports as MP4.';
const NO_FILM = 'That video is no longer there. Export it again.';
const OVERWRITE_TEXT = 'overwrite must be true or false';
const KEY_TEXT = 'overwrite needs the collisionsKey of the list it replaces';
const NO_PROJECT = 'That project is not available.';
const FAILED = 'Could not make the file.';
const NO_THUMB = 'thumbnail not found';


const stopError = () => abortError('the person closed the connection');

export function registerDesignExportRoutes(app, {
  flagGate, designFor, listProjects, held = () => null, chrome = designChrome, queue = renderQueue, zip = zipDist,
  print = printDesignPdf, films = filmExports,
}) {
  function requireReady(design) {
    requireExportable(design);
    const busy = held(design.id);
    if (busy) throw new ExportRefusal(409, 'busy', busy);
  }

  async function sendHtml(res, design, signal) {
    const { name, html, problems } = await exportHtml(design, { signal });
    res.set({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Disposition': attachmentDisposition(name),
      'X-Worca-Export-Problems': encodeProblems(problems),
      'Content-Security-Policy': 'sandbox',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    res.send(html);
  }

  async function sendZip(res, design, dist, signal) {
    const stem = exportStem(design.title);
    const start = () => {
      if (res.headersSent) return;
      res.status(200).set({ 'Content-Type': 'application/zip', 'Content-Disposition': attachmentDisposition(`${stem}.zip`) });
    };
    const write = async (c) => {
      if (signal.aborted) throw stopError();
      start();
      if (!res.write(c)) await once(res, 'drain', { signal });
    };
    await zip({ dist, root: stem, write, signal });
    start();
    res.end();
  }

  async function sendPdf(res, design, signal) {
    readExportPlan(design);
    const out = await queue.run(() => {
      if (signal.aborted) throw stopError();
      const now = getDesign(design.id);
      if (!now) throw new ExportRefusal(404, 'not-found', 'design not found');
      requireReady(now);
      return print({ design: now, plan: readExportPlan(now), chrome: chrome(), signal });
    }, { front: true });
    if (signal.aborted) {
      out.cleanup();
      throw stopError();
    }
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': attachmentDisposition(out.name),
      'X-Worca-Export-Problems': encodeProblems(out.problems),
    });
    const file = createReadStream(out.file);
    // Why: Windows cannot remove a folder while a file in it is open, so the cleanup waits for close.
    file.once('close', () => out.cleanup());
    await pipeline(file, res);
  }

  async function copyToProject(res, design, dist, body) {
    const project = (await listProjects()).find((p) => p.key === body.projectKey);
    if (!project || !project.exists) throw new ExportRefusal(422, 'no-project', NO_PROJECT);
    const subdir = body.subdir === undefined ? `design/${exportStem(design.title)}` : body.subdir;
    const r = await copyDistToProject({
      dist, projectDir: project.path, subdir, overwrite: body.overwrite === true, expect: body.collisionsKey,
    });
    res.json({ ok: true, target: r.target, files: r.files, projectKey: project.key });
  }

  async function startFilm(res, design) {
    if (!isFilmKind(design.kind)) throw new ExportRefusal(422, 'not-video', NOT_VIDEO);
    const status = await films.start(design);
    res.status(status.state === 'ready' ? 200 : 202).set('Cache-Control', 'no-store').json(status);
  }

  app.get('/api/design/:id/export/mp4', flagGate, (req, res) => {
    const design = designFor(req, res);
    if (!design) return;
    res.set('Cache-Control', 'no-store').json(films.status(design.id));
  });
  app.get('/api/design/:id/export/mp4/file', flagGate, async (req, res) => {
    const design = designFor(req, res);
    if (!design) return;
    const film = films.file(design, typeof req.query?.key === 'string' ? req.query.key : undefined);
    const file = film ? createReadStream(film.path) : null;
    try {
      if (!file) throw new Error('no film');
      await once(file, 'open');
    } catch {
      file?.destroy();
      res.status(404).json({ error: NO_FILM, code: 'no-film' });
      return;
    }
    res.set({
      'Content-Type': 'video/mp4',
      'Content-Length': String(film.bytes),
      'Content-Disposition': attachmentDisposition(film.name),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    sendStream(file, res);
  });
  app.delete('/api/design/:id/export/mp4', flagGate, (req, res) => {
    const design = designFor(req, res);
    if (!design) return;
    films.stop(design.id);
    res.set('Cache-Control', 'no-store').json({ state: 'none' });
  });

  app.get('/api/design/:id/thumb', flagGate, async (req, res) => {
    const design = designFor(req, res);
    if (!design) return;
    const file = createReadStream(thumbFile(design.id));
    try {
      await once(file, 'open');
    } catch {
      res.status(404).json({ error: NO_THUMB });
      return;
    }
    res.set({
      'Content-Type': 'image/png',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=31536000, immutable',
    });
    sendStream(file, res);
  });

  app.post('/api/design/:id/export', flagGate, async (req, res) => {
    const design = designFor(req, res);
    if (!design) return;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (!EXPORT_FORMATS.includes(body.format)) {
      res.status(400).json({ error: FORMAT_TEXT });
      return;
    }
    if (body.overwrite !== undefined && typeof body.overwrite !== 'boolean') {
      res.status(400).json({ error: OVERWRITE_TEXT });
      return;
    }
    if (body.format === 'project' && body.overwrite === true && (typeof body.collisionsKey !== 'string' || !body.collisionsKey)) {
      res.status(400).json({ error: KEY_TEXT });
      return;
    }
    const ac = new AbortController();
    const { signal } = ac;
    res.on('close', () => {
      if (!res.writableFinished) ac.abort();
    });
    let snap = null;
    try {
      requireReady(design);
      if (body.format === 'html') await sendHtml(res, design, signal);
      else if (body.format === 'pdf') await sendPdf(res, design, signal);
      else if (body.format === 'mp4') await startFilm(res, design);
      else {
        snap = snapshotDist(distDir(design.id));
        if (body.format === 'zip') await sendZip(res, design, snap.dir, signal);
        else await copyToProject(res, design, snap.dir, body);
      }
    } catch (e) {
      if (signal.aborted || e?.name === 'AbortError') {
        res.destroy();
        return;
      }
      if (e instanceof ExportRefusal && !res.headersSent) {
        res.status(e.status).json({ error: e.message, code: e.code, ...e.data });
        return;
      }
      // Why: A file system error names server paths: log it, never send it to the browser.
      console.error(`[worca-design] export of ${design.id} as ${body.format} failed: ${errText(e)}`);
      if (res.headersSent) res.destroy();
      else res.status(500).json({ error: FAILED });
    } finally {
      try { snap?.cleanup(); } catch (e) { console.error(`[worca-design] export copy of ${design.id} not removed: ${errText(e)}`); }
    }
  });
}
