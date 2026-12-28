import * as skClone from '../../../src/core/clone-project.mjs';
import { createKeyedQueue } from '../../../src/core/keyed-queue.mjs';
import * as skStore from '../../../src/core/mcp/store.mjs';
import { McpStoreError } from '../../../src/core/mcp/store.mjs';
import * as skViews from '../../../src/core/mcp/views.mjs';
import * as skCatalog from '../../../src/core/skills-registry/catalog.mjs';
import * as skIds from '../../../src/core/skills-registry/ids.mjs';
import * as skImport from '../../../src/core/skills-registry/import.mjs';
import * as skInspect from '../../../src/core/skills-registry/inspect.mjs';
import * as skLibrary from '../../../src/core/skills-registry/library.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { isObj } from '../../../src/shared/is.mjs';
import { badRequest, sendError } from '../http.mjs';

const SKILL_MD_UNREACHABLE = new Set(['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM', 'EISDIR']);

export function register(app, ctx) {
const SKILL_FOLDER_IMPORTS = ctx.DEPLOYMENT !== 'hosted';
const SKILL_STAGE_RE = /^[0-9a-f]{16}$/;
const SKILL_SOURCE_KINDS = ['dir', 'paste', 'home', 'git'];
const skillStageDir = (stage) => skLibrary.stageDirOf(stage);
const skillUpdateBases = new Map();
const skillUpdates = createKeyedQueue();
const SKILL_HOSTED_GIT = 'a hosted Worca imports skills from an https:// git URL only';
const SKILL_HOSTED_GIT_SHAPE = 'a hosted Worca imports skills from a URL naming one repository, like https://github.com/owner/repo (no port, credentials, query or encoded characters)';
const SKILL_HOSTED_GIT_PATH_RE = /^\/([A-Za-z0-9][A-Za-z0-9._-]*)\/([A-Za-z0-9][A-Za-z0-9._-]*?)(?:\.git)?\/?$/;
function hostedGitRefusal(url) {
  const s = String(url ?? '');
  if (!/^https:\/\//i.test(s)) return SKILL_HOSTED_GIT;
  let u;
  try { u = new URL(s); } catch { return SKILL_HOSTED_GIT_SHAPE; }
  const typed = s.slice('https://'.length);
  const host = typed.slice(0, typed.search(/\/|$/)).toLowerCase();
  const m = SKILL_HOSTED_GIT_PATH_RE.exec(typed.slice(host.length));
  if (!m || host !== u.hostname) return SKILL_HOSTED_GIT_SHAPE;
  const [, owner, repo] = m;
  return skClone.cloneAllowed(skClone.parseCloneAllow(process.env.WORCA_CLONE_ALLOW), { host, owner, repo })
    ? null : `${host}/${owner}/${repo} is not in WORCA_CLONE_ALLOW`;
}

function sendSkillsError(res, err) {
  if (err instanceof skLibrary.SkillLibraryError || err instanceof McpStoreError) {
    return res.status(err.status || 400).json({ error: err.message,
      ...(Array.isArray(err.candidates) ? { candidates: err.candidates } : {}), ...(Array.isArray(err.problems) ? { problems: err.problems } : {}),
      ...(err.code === 'GIT_MISSING' ? { code: err.code } : {}) });
  }
  sendError(res, err);
}
function skillStage(res, stage) {
  if (typeof stage !== 'string' || !SKILL_STAGE_RE.test(stage)) { badRequest(res, 'stage must be the id the preview returned'); return null; }
  return stage;
}
function librarySkillName(req, res) {
  const parsed = skIds.parseSkillId(req.params.id);
  if (!parsed) { badRequest(res, 'invalid skill id'); return null; }
  if (parsed.source !== 'library') { badRequest(res, 'a plugin skill comes and goes with its plugin'); return null; }
  return parsed.name;
}
const SKILL_LIBRARY_NEWER = 'the skill library needs a newer Worca';
const SKILL_LIBRARY_DAMAGED = 'the skill library file skills/library.json is damaged; fix it or remove it';
async function librarySkillsOr409(res) {
  const lib = await skLibrary.readSkillLibrary();
  if (lib.newer || lib.damaged) { res.status(409).json({ error: lib.newer ? SKILL_LIBRARY_NEWER : SKILL_LIBRARY_DAMAGED }); return null; }
  return lib.skills;
}
const skillOriginView = (o) => (!o ? null : o.kind === 'git' ? { kind: 'git', url: o.url, ref: o.ref ?? null, subdir: o.subdir ?? null }
  : o.kind === 'home' ? { kind: 'home', name: o.name } : { kind: o.kind });
async function stageProblems(dir, name) {
  return (await skInspect.inspectSkillDir(dir, { name })).problems || [];
}

app.get('/api/skills', async (_req, res) => {
  try {
    const body = await skViews.buildSkillCatalogView(await skViews.viewContext());
    const { newer, damaged, skills: lib } = await skLibrary.readSkillLibrary();
    res.json({ ...body, folderImports: SKILL_FOLDER_IMPORTS, library: { newer, damaged }, skills: body.skills.map(({ dir: _dir, ...s }) => ({
      ...s, origin: s.source === 'library' && Object.hasOwn(lib, s.name) ? skillOriginView(lib[s.name].origin) : null })) });
  } catch (err) { sendSkillsError(res, err); }
});

app.get('/api/skills/home', async (_req, res) => {
  try { res.json({ skills: SKILL_FOLDER_IMPORTS ? await skImport.listHomeSkills() : [], folderImports: SKILL_FOLDER_IMPORTS }); }
  catch (err) { sendSkillsError(res, err); }
});
app.get('/api/skills/:id/skill-md', async (req, res) => {
  if (!skIds.SKILL_ID_RE.test(req.params.id)) return badRequest(res, 'invalid skill id');
  let fh = null;
  try {
    const entry = (await skCatalog.loadSkillCatalog()).find((e) => e.id === req.params.id);
    if (!entry) return res.status(404).json({ error: 'skill not found' });
    const root = await fsp.realpath(entry.dir);
    const real = await fsp.realpath(path.join(entry.dir, 'SKILL.md'));
    if (!real.startsWith(root + path.sep)) return res.status(404).json({ error: 'SKILL.md not found' });
    // Why: A link swapped in after the realpath would show an outside file; a FIFO would hang the open.
    fh = await fsp.open(real, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0) | (fs.constants.O_NOFOLLOW ?? 0));
    const st = await fh.stat();
    if (!st.isFile()) return res.status(404).json({ error: 'SKILL.md not found' });
    const tooBig = () => res.status(413).json({ error: 'SKILL.md is larger than 1 MB' });
    if (st.size > skInspect.SKILL_LIMITS.fileBytes) return tooBig();
    const buf = await fh.readFile();
    if (buf.length > skInspect.SKILL_LIMITS.fileBytes) return tooBig();
    res.json({ id: entry.id, bytes: buf.length, text: buf.toString('utf8') });
  } catch (err) {
    if (SKILL_MD_UNREACHABLE.has(err?.code)) return res.status(404).json({ error: 'SKILL.md not found' });
    sendSkillsError(res, err);
  } finally {
    await fh?.close().catch(() => {});
  }
});

app.post('/api/skills/import/preview', async (req, res) => {
  const source = req.body?.source;
  if (!isObj(source) || !SKILL_SOURCE_KINDS.includes(source.kind)) {
    return badRequest(res, 'source must be { kind: "dir" | "paste" | "home" | "git", … }');
  }
  if (!SKILL_FOLDER_IMPORTS && (source.kind === 'dir' || source.kind === 'home')) {
    return badRequest(res, 'folder imports need a local Worca: use a git URL or paste the SKILL.md');
  }
  const hostedGit = !SKILL_FOLDER_IMPORTS && source.kind === 'git' ? hostedGitRefusal(source.url) : null;
  if (hostedGit) return badRequest(res, hostedGit);
  try {
    const { stage, name, inspection } = await skImport.stageImport(source);
    res.json({ stage, name, inspection });
  } catch (err) { sendSkillsError(res, err); }
});

app.post('/api/skills/import', async (req, res) => {
  const stage = skillStage(res, req.body?.stage);
  if (!stage) return;
  const name = req.body?.name;
  if (!skInspect.isValidSkillFolderName(name)) {
    return badRequest(res, 'a skill name is lowercase letters, digits and single hyphens, up to 64 characters (not synced or anthropic-skills)');
  }
  try {
    const lib = await librarySkillsOr409(res);
    if (!lib) return;
    if (Object.hasOwn(lib, name)) return res.status(409).json({ error: `a skill named ${name} is already in the library` });
    const dir = skillStageDir(stage);
    if (!fs.existsSync(dir)) return res.status(404).json({ error: 'nothing staged under that id: preview again' });
    const problems = await stageProblems(dir, name);
    if (problems.length) return badRequest(res, `cannot import: ${problems.join('; ')}`);
    await skLibrary.commitImport(dir, name);
    const id = skIds.skillIdOf({ source: 'library', name });
    skViews.recordSkillUpdateCheck(id, false);
    res.json({ ok: true, id });
  } catch (err) { sendSkillsError(res, err); }
});

app.delete('/api/skills/import/:stage', async (req, res) => {
  const stage = skillStage(res, req.params.stage);
  if (!stage) return;
  try { await skImport.discardStage(stage); skillUpdateBases.delete(stage); res.json({ ok: true }); } catch (err) { sendSkillsError(res, err); }
});

app.delete('/api/skills/:id', async (req, res) => {
  const name = librarySkillName(req, res);
  if (!name) return;
  try {
    const lib = await librarySkillsOr409(res);
    if (!lib) return;
    if (!Object.hasOwn(lib, name)) return res.status(404).json({ error: 'skill not found' });
    await skLibrary.removeLibrarySkill(name, { beforeRemove: () => skStore.removeSkillEverywhere(req.params.id) });
    skViews.recordSkillUpdateCheck(req.params.id, false);
    res.json({ ok: true });
  } catch (err) { sendSkillsError(res, err); }
});

app.post('/api/skills/:id/update/preview', async (req, res) => {
  const name = librarySkillName(req, res);
  if (!name) return;
  try {
    const lib = await librarySkillsOr409(res);
    if (!lib) return;
    if (!Object.hasOwn(lib, name)) return res.status(404).json({ error: 'skill not found' });
    if (!lib[name].origin) return res.status(409).json({ error: 'a pasted skill has no origin: import it again to change it' });
    const o = lib[name].origin;
    const hostedGit = SKILL_FOLDER_IMPORTS ? null : o.kind === 'git' ? hostedGitRefusal(o.url) : SKILL_HOSTED_GIT;
    if (hostedGit) return res.status(409).json({ error: `this skill's origin cannot be fetched here: ${hostedGit}` });
    const diff = await skImport.updatePreview(name);
    skillUpdateBases.set(diff.stage, lib[name].hash ?? null);
    skViews.recordSkillUpdateCheck(req.params.id, diff.added.length + diff.removed.length + diff.changed.length > 0);
    res.json(diff);
  } catch (err) { sendSkillsError(res, err); }
});

app.post('/api/skills/:id/update', async (req, res) => {
  const name = librarySkillName(req, res);
  if (!name) return;
  const stage = skillStage(res, req.body?.stage);
  if (!stage) return;
  try {
    await skillUpdates.run(name, async () => {
      const lib = await librarySkillsOr409(res);
      if (!lib) return;
      if (!Object.hasOwn(lib, name)) return res.status(404).json({ error: 'skill not found' });
      const dir = skillStageDir(stage);
      if (!fs.existsSync(dir)) return res.status(404).json({ error: 'nothing staged under that id: check for updates again' });
      if (skillUpdateBases.has(stage) && skillUpdateBases.get(stage) !== (lib[name].hash ?? null)) {
        return res.status(409).json({ error: 'the skill changed since this update was checked: check for updates again' });
      }
      const problems = await stageProblems(dir, name);
      if (problems.length) return badRequest(res, `cannot update: ${problems.join('; ')}`);
      await skLibrary.applyUpdate(name, dir);
      skillUpdateBases.delete(stage);
      skViews.recordSkillUpdateCheck(req.params.id, false);
      res.json({ ok: true });
    });
  } catch (err) { sendSkillsError(res, err); }
});
}
