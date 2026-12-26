import { join } from 'node:path';
import { openArtifactUnder } from '../runs/artifact-index.mjs';
import { sendRange } from '../stream-handle.mjs';
import { mockEnabled } from '../claude-runner.mjs';
import { assertSlotModels as realAssertSlotModels, listModels as realListModels } from '../config.mjs';
import { effortsForEngine } from '../model-env.mjs';
import { normalizeDesignPick } from '../settings.mjs';
import { effortsOn, runsOn } from '../../shared/connections.mjs';
import { roundUsd } from '../cost-budget.mjs';
import { requireFlag } from '../flags.mjs';
import { actorOf, isSharedIdentity, resolveIdentity } from '../identity.mjs';
import { listProjects } from '../projects.mjs';
import { soundState } from '../sound.mjs';
import { engineLabel } from '../../shared/engine-switch.mjs';
import { DesignRefusal, projectDirFor } from './build.mjs';
import { attachDesignToThread, chatSpendUsd, createDesignThread, designBuildModels, designIdForThread } from './chat-thread.mjs';
import { clearActiveDesign } from '../ask/store.mjs';
import { designEngineFor, designEngineGate, resolveDesignEngine } from './engines.mjs';
import { registerDesignExportRoutes } from './export-routes.mjs';
import { filmExports } from './film-mp4.mjs';
import { AGENT_ID_RE, BUILD_ID_RE, DESIGN_ID_RE, DesignError } from './ids.mjs';
import { designWorkDir } from './paths.mjs';
import { PICTURE_TYPES, readKeptPicture } from './pictures.mjs';
import { validatePlan } from './plan.mjs';
import { createDesignBuilds, RESTORE_RUNNING, ROUND_STARTING } from './registry.mjs';
import { SOUND_DIR, soundTracks } from './sound.mjs';
import { designDenyRules, designModelPick, designRoleRefusal } from './spawn-options.mjs';
import {
  createDesign, deleteDesign, DESIGN_MODEL_ROLES, designsWithUnknownCost, getBuild, getDesign, getPicture, latestBuild,
  listAgents, listDesigns, listPictures, updateDesign,
} from './store.mjs';
import { thumbUrl } from './thumb.mjs';
import { readRegularTextSync } from '../regular-file.mjs';

const P = '/api/design';
const ONE = `${P}/:id`;
const BUILD = `${ONE}/builds/:bid`;

export const DESIGN_ROUTES = Object.freeze([
  ['GET', P], ['POST', P], ['GET', `${P}/limits`], ['GET', `${P}/models`],
  ['GET', ONE], ['PATCH', ONE], ['DELETE', ONE], ['GET', `${ONE}/models`],
  ['GET', `${ONE}/pictures`], ['GET', `${ONE}/pictures/:pictureId`],
  ['GET', `${ONE}/sound`], ['GET', `${ONE}/sound/files/:name`], ['POST', `${ONE}/sound/ask`],
  ['POST', `${BUILD}/stop`], ['POST', `${BUILD}/agents/:aid/stop`], ['POST', `${BUILD}/answer`], ['POST', `${BUILD}/continue`],
  ['POST', `${ONE}/versions/:n/restore`],
].map(([method, path]) => Object.freeze({ method, path })));

const STORE_STATUS = Object.freeze({ BAD_REQUEST: 400, NOT_FOUND: 404, CONFLICT: 409 });
const VERSION_RE = /^[1-9]\d*$/;
const VERSION_GONE = 'That version is no longer kept';
const PICTURE_ID_RE = /^[1-9]\d{0,14}$/;
const NO_PICTURE = 'picture not found';
const NO_SOUND_FILE = 'sound file not found';
const SOUND_TYPES = Object.freeze({ mp3: 'audio/mpeg', wav: 'audio/wav' });

const messageOf = (err) => (err && typeof err.message === 'string' ? err.message : String(err));

function errorReply(err) {
  const error = messageOf(err);
  if (err && Number.isInteger(err.status) && err.status >= 400 && err.status <= 599) {
    const code = typeof err.code === 'string' && err.code ? err.code : null;
    return { status: err.status, body: { error, ...(code ? { code } : {}) } };
  }
  if (err instanceof DesignError && STORE_STATUS[err.code]) return { status: STORE_STATUS[err.code], body: { error } };
  return { status: 500, body: { error } };
}

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    const { status, body } = errorReply(err);
    res.status(status).json(body);
  }
};

function viewerOf(req) {
  const who = resolveIdentity(req);
  return isSharedIdentity(who.source) ? who.name : null;
}

export function designFor(req, res) {
  const id = req.params.id;
  const design = typeof id === 'string' && DESIGN_ID_RE.test(id) ? getDesign(id) : null;
  const viewer = viewerOf(req);
  if (!design || (viewer && design.createdBy && design.createdBy !== viewer)) {
    res.status(404).json({ error: 'design not found' });
    return null;
  }
  return design;
}

function buildOf(design, bid) {
  const row = typeof bid === 'string' && BUILD_ID_RE.test(bid) ? getBuild(bid) : null;
  if (!row || row.designId !== design.id) throw new DesignRefusal(404, 'build not found');
  return row;
}

async function checkProject(key) {
  if (key === undefined || key === null) return;
  if (typeof key !== 'string') throw new DesignRefusal(400, 'projectKey must be text');
  const k = key.trim();
  if (!k) return;
  if (!(await listProjects()).some((p) => p.key === k)) throw new DesignRefusal(400, `There is no project ${JSON.stringify(k)}`);
}

function patchOf(body) {
  const patch = {};
  if (body.title !== undefined) {
    if (body.title !== null && typeof body.title !== 'string') throw new DesignRefusal(400, 'title must be text');
    patch.title = body.title;
  }
  if (body.fast !== undefined) {
    if (typeof body.fast !== 'boolean') throw new DesignRefusal(400, 'fast must be true or false');
    patch.fast = body.fast;
  }
  if (body.pictures !== undefined) {
    if (typeof body.pictures !== 'boolean') throw new DesignRefusal(400, 'pictures must be true or false');
    patch.pictures = body.pictures;
  }
  if (body.projectKey !== undefined) patch.projectKey = body.projectKey;
  return patch;
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function ownPicks(picks) {
  const out = {};
  for (const role of DESIGN_MODEL_ROLES) if (picks?.[role]) out[role] = picks[role];
  return out;
}

async function modelOptions(engine, design, listModels) {
  const all = await listModels('');
  const models = (Array.isArray(all) ? all : [])
    .filter((m) => m && typeof m.id === 'string' && m.custom !== 'project' && runsOn(m, engine))
    .map((m) => ({ ...m, efforts: effortsOn(m, engine) }));
  const defaults = Object.fromEntries(DESIGN_MODEL_ROLES.map((role) => [role, designModelPick(role, { engine })]));
  const own = design?.models ?? {};
  const picks = Object.fromEntries(DESIGN_MODEL_ROLES.map((role) => [role, own[role] ?? null]));
  return { engine, label: engineLabel(engine), efforts: effortsForEngine(engine), models, picks, defaults };
}

function planOf(design) {
  let text;
  try { text = readRegularTextSync(join(designWorkDir(design.id), 'plan.json')); } catch { return null; }
  const check = validatePlan(text, { kind: design.kind });
  return check.ok ? check.plan : null;
}

function listedSoundFile(tracks, name) {
  if (!tracks || typeof name !== 'string') return null;
  const files = [...tracks.clips.map((c) => c.file), ...(tracks.music ? [tracks.music.file] : [])];
  return files.find((f) => f === name) ?? null;
}

async function sendSoundFile(req, res, fh, type) {
  let handed = false;
  try {
    const { size } = await fh.stat();
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
    handed = true;
    return sendRange(req, res, fh, { size, headers: { 'Content-Type': type } });
  } finally {
    if (!handed) await fh.close().catch(() => {});
  }
}

function recordOut(s) {
  const out = { ...s };
  delete out.todo;
  delete out.unbuiltAdd;
  delete out.regrow;
  return out;
}

export function registerDesignRoutes(app, { broadcast, deps } = {}) {
  const d = deps && typeof deps === 'object' ? deps : {};
  const designBuilds = d.designBuilds ?? createDesignBuilds({ broadcast });
  const gate = requireFlag('design');
  const listModels = d.listModels ?? realListModels;
  const assertSlotModels = d.assertSlotModels ?? realAssertSlotModels;
  const soundCards = d.soundCards ?? null;
  const films = d.films ?? filmExports;

  const checkModels = async (models, engine) => {
    if (models === undefined || models === null) return models;
    if (!isObj(models)) throw new DesignRefusal(400, 'models must be { lead, builder }');
    const out = {};
    const items = [];
    for (const [role, value] of Object.entries(models)) {
      if (!DESIGN_MODEL_ROLES.includes(role)) {
        throw new DesignRefusal(400, `models: unknown agent "${role}" (one of ${DESIGN_MODEL_ROLES.join(', ')})`);
      }
      let pick;
      try { pick = normalizeDesignPick(engine, value, `models.${role}`); } catch (err) { throw new DesignRefusal(400, messageOf(err)); }
      out[role] = pick;
      if (pick) items.push({ id: `models.${role}`, engine, value: pick });
    }
    try { await assertSlotModels(items); } catch (err) { throw new DesignRefusal(400, messageOf(err)); }
    return out;
  };

  const refuseWithoutCredential = async (req, design) => {
    if (mockEnabled({})) return;
    const refusal = await d.brokerStartRefusal?.(req, designBuildModels(design));
    if (refusal) throw new DesignRefusal(409, refusal, 'credential-missing');
  };

  // Why: Never take threadId from the body: it would put the design in another person's chat.
  async function create(body, by, { threadId: askingThread = null } = {}) {
    if (body.engine !== undefined && typeof body.engine !== 'string') throw new DesignRefusal(400, 'engine must be text');
    if (body.allowUnguarded !== undefined && typeof body.allowUnguarded !== 'boolean') {
      throw new DesignRefusal(400, 'allowUnguarded must be true or false');
    }
    const named = typeof body.engine === 'string' && body.engine.trim() !== '';
    if (body.allowUnguarded === true && !named) throw new DesignRefusal(400, 'allowUnguarded needs the engine it allows');
    await checkProject(body.projectKey);
    const projectKey = typeof body.projectKey === 'string' ? body.projectKey.trim() || null : null;
    const engine = resolveDesignEngine({ explicit: named ? body.engine : null, projectKey });
    const projectDir = await projectDirFor(projectKey);
    const models = ownPicks(await checkModels(body.models, engine));
    const unset = await designRoleRefusal({ engine, design: { models } });
    if (unset) throw new DesignRefusal(409, unset.message, unset.code);
    const check = designEngineGate({
      engine, allowed: body.allowUnguarded === true, project: !!projectDir, design: { models },
      rules: { deny: await designDenyRules({ projectDir }) }, models: designBuildModels({ engine, models }),
    });
    if (!check.ok) {
      const { error, code, overridable, reasons, notes } = check;
      return { ok: false, gate: { error, code, overridable, engine, label: engineLabel(engine), reasons, notes } };
    }
    const design = createDesign(
      { kind: body.kind, title: body.title, fast: body.fast, pictures: body.pictures, projectKey: body.projectKey, engine, models, originThreadId: askingThread },
      { by },
    );
    const thread = askingThread ? { id: askingThread } : createDesignThread({ design, by, titled: false });
    const linked = attachDesignToThread(design.id, thread.id);
    designBuilds.claim(design.id, { owner: by });
    return { ok: true, design: linked, threadId: thread.id };
  }

  const handlers = {
    [`GET ${P}`]: async (req, res) => {
      const designs = listDesigns({ visibleTo: viewerOf(req) });
      const unknown = designsWithUnknownCost();
      const rows = designs.map((x) => ({
        id: x.id, title: x.title, kind: x.kind, status: x.status, updatedAt: x.updatedAt,
        costUsd: roundUsd(x.costUsd + chatSpendUsd(x.threadId)), costKnown: !unknown.has(x.id),
        thumb: thumbUrl(x.id),
      }));
      res.json(rows);
      for (const x of designs) d.thumbs?.ensure(x);
    },

    [`POST ${P}`]: async (req, res) => {
      const r = await create(req.body || {}, actorOf(req));
      if (!r.ok) { res.status(409).json(r.gate); return; }
      res.status(201).json({ design: r.design, threadId: r.threadId });
    },

    [`GET ${P}/limits`]: async (req, res) => {
      res.json(designBuilds.limits());
    },

    [`GET ${P}/models`]: async (req, res) => {
      const q = req.query || {};
      const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
      const engine = resolveDesignEngine({ explicit: text(q.engine), projectKey: text(q.projectKey) });
      res.json(await modelOptions(engine, null, listModels));
    },

    [`GET ${ONE}/models`]: async (req, res) => {
      const design = designFor(req, res);
      if (!design) return;
      res.json(await modelOptions(designEngineFor(design).engine, design, listModels));
    },

    [`GET ${ONE}/pictures`]: async (req, res) => {
      const design = designFor(req, res);
      if (!design) return;
      res.json(listPictures(design.id).map(({ designId, ...row }) => row));
    },

    [`GET ${ONE}/pictures/:pictureId`]: async (req, res) => {
      const design = designFor(req, res);
      if (!design) return;
      const id = req.params.pictureId;
      const row = typeof id === 'string' && PICTURE_ID_RE.test(id) ? getPicture(design.id, Number(id)) : null;
      const ext = row?.state === 'made' && typeof row.file === 'string' ? /\.([a-z]+)$/.exec(row.file)?.[1] : undefined;
      const bytes = ext && Object.hasOwn(PICTURE_TYPES, ext) ? readKeptPicture(design.id, { id: row.id, ext }) : null;
      if (!bytes) throw new DesignRefusal(404, NO_PICTURE);
      res.set({
        'Content-Type': PICTURE_TYPES[ext],
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=31536000, immutable',
      });
      res.send(bytes);
    },

    [`GET ${ONE}/sound`]: async (req, res) => {
      const design = designFor(req, res);
      if (!design) return;
      res.json({ available: soundState().available, sound: design.sound, tracks: soundTracks(designWorkDir(design.id), planOf(design)) });
    },

    [`GET ${ONE}/sound/files/:name`]: async (req, res) => {
      const design = designFor(req, res);
      if (!design) return;
      const workDir = designWorkDir(design.id);
      const file = listedSoundFile(soundTracks(workDir, planOf(design)), req.params.name);
      const type = file ? SOUND_TYPES[file.slice(file.lastIndexOf('.') + 1)] : undefined;
      // Why: An agent can swap the file for a link after the check above: open it without following links.
      const fh = type ? await openArtifactUnder(workDir, `${SOUND_DIR}/${file}`) : null;
      if (!fh) throw new DesignRefusal(404, NO_SOUND_FILE);
      await sendSoundFile(req, res, fh, type);
    },

    [`POST ${ONE}/sound/ask`]: async (req, res) => {
      const design = designFor(req, res);
      if (!design) return;
      if (design.kind !== 'video') throw new DesignRefusal(400, 'Only a video has sound');
      if (!soundCards || !(await soundCards.available(design))) throw new DesignRefusal(409, 'Sound is not available here');
      if (!design.threadId) throw new DesignRefusal(409, 'This design has no chat');
      const opened = await soundCards.openFromGear({ design, threadId: design.threadId });
      if (!opened) throw new DesignRefusal(409, 'A sound card is already open in the chat.');
      res.status(201).json({ cardId: opened.cardId });
    },

    [`GET ${ONE}`]: async (req, res) => {
      const design = designFor(req, res);
      if (!design) return;
      const row = latestBuild(design.id);
      let build = null;
      let sections = [];
      if (row) {
        const { sections: records, ...rest } = row;
        sections = records.map(recordOut);
        build = { ...rest, costKnown: listAgents(row.id).every((a) => a.costKnown !== false) };
      }
      const versions = (await d.versions?.list(design.id)) ?? [];
      res.json({ design: { ...design, costUsd: roundUsd(design.costUsd + chatSpendUsd(design.threadId)) }, plan: planOf(design), build, sections, versions });
    },

    [`PATCH ${ONE}`]: async (req, res) => {
      const design = designFor(req, res);
      if (!design) return;
      const body = req.body || {};
      const patch = patchOf(body);
      await checkProject(patch.projectKey);
      if (body.models !== undefined) {
        const picks = await checkModels(body.models, designEngineFor(design).engine);
        const merged = picks === null ? {} : ownPicks({ ...design.models, ...picks });
        patch.models = Object.keys(merged).length ? merged : null;
      }
      const row = updateDesign(design.id, patch);
      if (typeof patch.title === 'string' && patch.title && design.threadId) d.renameThread?.(design.threadId, row.title, design.title);
      if ('fast' in patch) designBuilds.get(row.currentBuild)?.setFast(patch.fast);
      res.json(row);
    },

    [`DELETE ${ONE}`]: async (req, res) => {
      const design = designFor(req, res);
      if (!design) return;
      // Why: A restore or hand-off running now would make work/ again after the delete, with no row.
      if (designBuilds.restoring(design.id)) throw new DesignRefusal(409, RESTORE_RUNNING);
      if (designBuilds.starting(design.id)) throw new DesignRefusal(409, ROUND_STARTING);
      // Why: Wait for it: a render still writing in the design's folder would leave files after the delete.
      await films.forget(design.id);
      deleteDesign(design.id);
      await d.dropGrants?.(design.id);
      if (design.threadId) {
        clearActiveDesign(design.id);
        broadcast?.({ type: 'design-attached', threadId: design.threadId, designId: designIdForThread(design.threadId) });
      }
      res.json({ ok: true });
    },

    [`POST ${BUILD}/stop`]: async (req, res) => {
      const design = designFor(req, res);
      if (!design) return;
      const row = buildOf(design, req.params.bid);
      await designBuilds.stopBuild(row.id);
      res.json({ ok: true });
    },

    [`POST ${BUILD}/agents/:aid/stop`]: async (req, res) => {
      const design = designFor(req, res);
      if (!design) return;
      const row = buildOf(design, req.params.bid);
      const aid = req.params.aid;
      if (!AGENT_ID_RE.test(aid) || !listAgents(row.id).some((a) => a.id === aid)) throw new DesignRefusal(404, 'agent not found');
      const build = designBuilds.get(row.id);
      if (!build) throw new DesignRefusal(409, 'The build is not running');
      build.stopAgent(aid);
      res.json({ ok: true });
    },

    [`POST ${BUILD}/answer`]: async (req, res) => {
      const design = designFor(req, res);
      if (!design) return;
      const row = buildOf(design, req.params.bid);
      const body = req.body || {};
      if (typeof body.askId !== 'string' || !Array.isArray(body.answers)) {
        throw new DesignRefusal(422, 'An answer needs an askId and a list of answers');
      }
      await refuseWithoutCredential(req, design);
      const build = designBuilds.get(row.id);
      if (!build) throw new DesignRefusal(409, 'This question is no longer open');
      build.answer(body.askId, body.answers);
      res.json({ ok: true });
    },

    [`POST ${BUILD}/continue`]: async (req, res) => {
      const design = designFor(req, res);
      if (!design) return;
      const body = req.body || {};
      const { sections } = body;
      if (sections !== undefined && (!Array.isArray(sections) || sections.some((s) => typeof s !== 'string'))) {
        throw new DesignRefusal(422, 'sections must be a list of section ids');
      }
      const row = buildOf(design, req.params.bid);
      await refuseWithoutCredential(req, design);
      designBuilds.continueBuild({ designId: design.id, buildId: row.id, sections, by: actorOf(req) });
      res.status(202).json({ ok: true });
    },

    [`POST ${ONE}/versions/:n/restore`]: async (req, res) => {
      const design = designFor(req, res);
      if (!design) return;
      const n = req.params.n;
      if (!VERSION_RE.test(n) || !Number.isSafeInteger(Number(n))) throw new DesignRefusal(400, 'version must be a whole number');
      const body = req.body || {};
      if (body.round !== undefined && !(Number.isInteger(body.round) && body.round >= 1)) throw new DesignRefusal(400, 'round must be a whole number');
      if (designBuilds.live().some((b) => b.designId === design.id)) throw new DesignRefusal(409, 'A build is running: stop it first');
      if (!d.versions) throw new DesignRefusal(404, VERSION_GONE);
      let r;
      try {
        // Why: No await since the live() check: a build started in between would have its files replaced.
        r = await designBuilds.whileRestoring(design.id, () => d.versions.restore(design.id, Number(n)));
      } catch (err) {
        if (err instanceof DesignRefusal) throw err;
        if (err?.status === 404 || (err instanceof DesignError && err.code === 'NOT_FOUND')) throw new DesignRefusal(404, VERSION_GONE);
        console.error(`[worca-design] restore of ${design.id} failed: ${messageOf(err)}`);
        throw new DesignRefusal(500, 'The page was not restored: try again');
      }
      const restored = r && Number.isInteger(r.version) ? { version: r.version, restoredFrom: r.restoredFrom } : null;
      if (restored) {
        if (design.threadId) await d.postSystemNotice?.(design.threadId, body.round ? `Back to before round ${body.round}` : 'Back to an earlier version');
        broadcast?.({ type: 'design-restored', designId: design.id, ...restored, ts: Date.now() });
      }
      res.json({ ok: true, ...(restored ?? {}) });
    },
  };

  const keys = DESIGN_ROUTES.map((r) => `${r.method} ${r.path}`);
  const odd = [...keys.filter((k) => !handlers[k]), ...Object.keys(handlers).filter((k) => !keys.includes(k))];
  if (odd.length) throw new Error(`design routes: the table and the handlers differ (${odd.join(', ')})`);
  for (const { method, path } of DESIGN_ROUTES) {
    app[method.toLowerCase()](path, gate, handle(handlers[`${method} ${path}`]));
  }
  // Why: A restore rewrites work/ while the design stays done: an export now could ship a mixed page.
  const held = (id) => {
    if (designBuilds.restoring?.(id)) return RESTORE_RUNNING;
    return designBuilds.starting?.(id) ? ROUND_STARTING : null;
  };
  registerDesignExportRoutes(app, { flagGate: gate, designFor, listProjects, held, films });
  return { create };
}
