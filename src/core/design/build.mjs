import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { musicLabel, musicPrompt } from '../../shared/sound-services.mjs';
import { bridgeCostFor, forgetBridgeTag } from '../bridge/telemetry.mjs';
import { runClaude } from '../claude-runner.mjs';
import { bridgedModelInfo } from '../config.mjs';
import { budgetStatus, recordDesignCostDelta } from '../cost-budget.mjs';
import { chatDescriptor } from '../engines/chat.mjs';
import { VANISHED_RE } from '../engines/session-errors.mjs';
import { teamRunDiscover } from '../git-free/team-repo.mjs';
import { realOrNullSync } from '../fs-scope.mjs';
import { generatePicture, imagesReady } from '../images.mjs';
import { compose, soundReady, speak } from '../sound.mjs';
import { writeJsonAtomic } from '../json-atomic.mjs';
import { checkTeamTotalGate } from '../policy/gate.mjs';
import { listProjects } from '../projects.mjs';
import { classifyError } from '../recoverable-error.mjs';
import { createAgentStream } from './agent-stream.mjs';
import { assembleDesign, lintDesign, readConfined } from './assemble.mjs';
import { designBuildModels } from './chat-thread.mjs';
import { createAgentMeter, isListPriced, processBudgetUsd, readDesignCaps } from './cost.mjs';
import { classifyDraftPath, countLayers, createDraftStore } from './draft.mjs';
import { designEngineFor, designEngineRow } from './engines.mjs';
import { createFrameEmitter } from './frames.mjs';
import { boundedParser, scanShellSlots } from './html-scan.mjs';
import { isBoardKind, isDocKind, isFilmKind, stagesKitEachDrive } from './kinds.mjs';
import { stageDesignKit, stagePictureKit, stageWorcaLook, unstagePictureKit } from './kit.mjs';
import { readLookSource } from './look-source.mjs';
import { designCaps } from './limits.mjs';
import { CAPTURE_KIT, LOOK_KIT, crewFile, designWorkDir, ensureDesignFolders, kitDir, realSectionDir, removeSectionDir, sectionDir } from './paths.mjs';
import { PICTURE_CALL_MS, createPictureDesk, keepPicture, savePicture } from './pictures.mjs';
import { validateIntegration, validatePlan, validateRound } from './plan.mjs';
import {
  answersPrompt, builderChangePrompt, builderPrompt, continuePrompt, integratePrompt, leadChangePrompt, leadPlanPrompt,
  noMoreQuestionsPrompt, pinsBlock, planFixPrompt, reworkPrompt, roundFixPrompt,
} from './prompts.mjs';
import { ASK_ROUNDS, asksFileFor, newAskId, readAskFile, removeAskFile, validateAnswers } from './questions.mjs';
import { removeReadBundle, stageReadBundle } from './read-bundle.mjs';
import { closeBuildRow } from './recover.mjs';
import { createSemaphore } from './semaphore.mjs';
import { makeSound, readSoundManifest, removeSound } from './sound.mjs';
import { DESIGN_MAX_TURNS, designDenyRules, designSpawnOptions, resolveDesignModel } from './spawn-options.mjs';
import {
  CONTINUABLE_BUILD_STATUSES, OPEN_BUILD_STATUSES, addPicture, createAgent, createBuild, getBuild, getDesign, latestBuild, listAgents, listPictures,
  requireDesign, updateAgent, updateBuild,
} from './store.mjs';
import { createWorkWatcher } from './watch.mjs';
import { abortError } from '../async-util.mjs';
import { errText } from '../../shared/error-text.mjs';

const MAX_PLAN_ERRORS = 20;
const HALT_CLASSES = new Set(['usage_limit', 'auth', 'quota', 'model']);
const RETRY_CLASSES = new Set(['rate_limit', 'network']);
const TERMINAL_AGENT = new Set(['done', 'stopped', 'error', 'interrupted']);
const CONTINUABLE = new Set(CONTINUABLE_BUILD_STATUSES);
const UNFINISHED = new Set(['writing', 'stopped', 'failed', 'planned']);
const ERROR_MAX = 300;
const PICTURE_KIT_LINE = '.kit/picture.mjs';

const SOUND_NOT_SET_UP = 'ElevenLabs is not set up';
const SOUND_NOT_SAVED = 'the sound could not be saved';

const grownBrief = ({ from, to }) => `This scene is now ${to}s long (it was ${from}s) so its voice fits. Stretch its timeline to the new length and change nothing else.`;

const regrowPrompt = (mark) => (mark.rework
  ? reworkPrompt({ why: grownBrief(mark) })
  : [continuePrompt({ role: 'builder' }), grownBrief(mark)].join('\n'));

const unsent = (rec) => (rec.regrow && !rec.regrow.received ? rec.regrow : null);

const soundLineOf = (sound) => `Sound: voice "${sound.voice.name}"; music: ${musicLabel(sound.music).toLowerCase()}`;

function copySound(f) {
  const out = { ...f };
  if (f.voice) out.voice = { ...f.voice };
  if (f.reasons) out.reasons = [...f.reasons];
  return out;
}

const stopError = () => abortError('a spend limit is reached');

export class DesignRefusal extends Error {
  constructor(status, message, code) {
    super(message);
    this.name = 'DesignRefusal';
    this.status = status;
    if (code !== undefined) this.code = code;
  }
}

const iso = (ms) => new Date(ms).toISOString();

function sessionUsdOf(r) {
  const kept = r.tokens?.sessionUsd;
  return Number.isFinite(kept) ? kept : (r.costUsd ?? 0);
}

function capError(text) {
  const t = String(text).trim();
  if (t.length <= ERROR_MAX) return t;
  const c = t.charCodeAt(ERROR_MAX - 1);
  return t.slice(0, c >= 0xd800 && c <= 0xdbff ? ERROR_MAX - 1 : ERROR_MAX);
}

function sectionRecord(s) {
  const rec = {
    id: s.id, job: s.job, status: 'planned', ...(s.estHeight !== undefined ? { estHeight: s.estHeight } : {}),
    parts: [...s.parts], agentId: null, summary: '',
  };
  if (s.band !== undefined) rec.band = s.band;
  if (s.duration !== undefined) rec.duration = s.duration;
  return rec;
}

function copySection(s) {
  const out = { ...s, parts: [...s.parts] };
  delete out.todo;
  delete out.unbuiltAdd;
  delete out.regrow;
  return out;
}

const SECTION_FILES = Object.freeze(['index.html', 'style.css', 'script.js']);
const SECTIONS_MARKER = 'worca:sections';

function hasSectionsMarker(shell) {
  const raw = `<!--${SECTIONS_MARKER}-->`;
  let found = false;
  const { parser, read } = boundedParser(shell, {
    oncomment(data) {
      const end = parser.endIndex + 1;
      if (data === SECTIONS_MARKER && shell.startsWith(raw, end - raw.length)) found = true;
    },
  });
  read();
  return found;
}

// Why: Scan again after each edit: it moves later offsets, and old ones would cut other markup.
const okSlots = (shell) => scanShellSlots(shell).filter((s) => s.ok);

function placeSlot(shell, id, anchor, marker) {
  const slots = okSlots(shell);
  if (slots.some((s) => s.id === id)) return shell;
  const own = anchor === null ? undefined : slots.find((s) => s.id === anchor);
  const at = own ? own.end : (!marker && slots.length ? slots.at(-1).end : -1);
  return at < 0 ? shell : `${shell.slice(0, at)}<div data-worca-slot="${id}"></div>${shell.slice(at)}`;
}

function cutSlots(shell, id) {
  let out = shell;
  for (let slot = okSlots(out).find((s) => s.id === id); slot; slot = okSlots(out).find((s) => s.id === id)) {
    out = out.slice(0, slot.start) + out.slice(slot.end);
  }
  return out;
}

export function applyRound({ plan, round, shellHtml }) {
  const says = new Map(round.touch.filter((t) => t.say !== undefined).map((t) => [t.id, t.say]));
  const sections = plan.sections.map((s) => {
    const copy = { ...s, parts: [...s.parts] };
    if (says.has(s.id)) {
      if (says.get(s.id) === '') delete copy.say;
      else copy.say = says.get(s.id);
    }
    return copy;
  });
  let shell = String(shellHtml ?? '');
  const marker = hasSectionsMarker(shell);
  const tail = new Map();
  for (const { after, ...add } of round.add) {
    let anchor = after ?? null;
    while (anchor !== null && tail.has(anchor)) anchor = tail.get(anchor);
    const i = anchor === null ? -1 : sections.findIndex((s) => s.id === anchor);
    sections.splice(i < 0 ? sections.length : i + 1, 0, { ...add, parts: [...add.parts] });
    if (anchor !== null) tail.set(anchor, add.id);
    shell = placeSlot(shell, add.id, anchor, marker);
  }
  const removed = [...round.remove];
  for (const id of removed) shell = cutSlots(shell, id);
  const gone = new Set(removed);
  return { plan: { ...plan, sections: sections.filter((s) => !gone.has(s.id)) }, shellHtml: shell, removed };
}

function changeStart(design, { sections, pins, needsLead }) {
  const text = readConfined(designWorkDir(design.id), 'plan.json');
  const check = text === null ? null : validatePlan(text, { kind: design.kind });
  if (!check?.ok) throw new DesignRefusal(422, 'A change round needs a valid plan');
  const ids = check.plan.sections.map((s) => s.id);
  const named = sections == null ? [] : sections;
  if (!Array.isArray(named) || named.some((id) => typeof id !== 'string' || !ids.includes(id))) {
    throw new DesignRefusal(422, 'sections must list sections of the plan');
  }
  let pinBlock;
  try { pinBlock = pinsBlock(pins, { planIds: ids }); } catch (err) { throw new DesignRefusal(422, errText(err)); }
  const lead = needsLead === undefined ? !named.length : Boolean(needsLead) || !named.length;
  return { plan: check.plan, named: [...new Set(named)], needsLead: lead, pinBlock };
}

function stretchOf(rec) {
  const mark = rec?.todo?.grown ?? rec?.regrow;
  return mark ? { from: mark.from, to: mark.to } : null;
}

function owedStretch(old) {
  return old && old.status !== 'done' ? stretchOf(old) : null;
}

function carriedRecords(plan, prevRecords, { named, needsLead }) {
  const prev = new Map((Array.isArray(prevRecords) ? prevRecords : []).map((r) => [r?.id, r]));
  const selected = new Set(needsLead ? [] : named);
  return plan.sections.map((s) => {
    const rec = sectionRecord(s);
    const old = prev.get(s.id);
    if (old) Object.assign(rec, { status: old.status, summary: old.summary ?? '', agentId: old.agentId ?? null });
    if (old?.unbuiltAdd === true) rec.unbuiltAdd = true;
    const owed = owedStretch(old);
    const grown = owed && owed.to === s.duration ? owed : null;
    if (selected.has(s.id) || grown) Object.assign(rec, { status: 'planned', todo: { stage: 'change', ...(grown ? { grown } : {}) } });
    return rec;
  });
}

function clearUnbuiltAdds(designId, records) {
  for (const rec of Array.isArray(records) ? records : []) {
    if (rec?.unbuiltAdd !== true) continue;
    try {
      removeSectionDir(designId, rec.id);
    } catch (err) {
      throw new DesignRefusal(409, `sections/${rec.id} still holds the files of a removed section and could not be cleared `
        + `(${errText(err)}): close the program using that folder, then start the round again`);
    }
  }
}

// Why: Must not throw: a paused build could not be stopped, and its open row blocks every new round.
function buildEngine(design) {
  let engine;
  try {
    engine = designEngineFor(design).engine;
  } catch {
    engine = 'claude';
  }
  return engine === 'mock' ? 'claude' : engine;
}

export async function projectDirFor(key) {
  if (!key) return null;
  return (await listProjects()).find((p) => p.key === key)?.path ?? null;
}

const realDir = (dir) => realOrNullSync(dir) ?? undefined;

function replaceWorkFile(workDir, name, text) {
  const tmp = join(workDir, `.${name}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, text, { flag: 'wx' });
    renameSync(tmp, join(workDir, name));
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function withDefaults(deps = {}) {
  const out = {
    runClaude,
    now: Date.now,
    staggerMs: 250,
    retryDelayMs: 5000,
    maxBuildersFor: (fast) => designCaps()[fast ? 'fast' : 'calm'],
    acquireGlobal: async () => {},
    releaseGlobal: () => {},
    snapshotVersion: async () => {},
    onLiveChange: () => {},
    budgetStatus,
    teamTotalGate: checkTeamTotalGate,
    readCaps: readDesignCaps,
    isListPriced,
    stageKit: stageDesignKit,
    stageLook: stageWorcaLook,
    createWorkWatcher,
    imagesReady,
    generatePicture,
    createPictureDesk,
    stagePictureKit,
    speak,
    compose,
    soundReady,
    mock: undefined,
  };
  for (const [k, v] of Object.entries(deps || {})) if (v !== undefined) out[k] = v;
  return out;
}

export class DesignBuild extends EventEmitter {
  static create({ design, kind = 'first', brief, instruction, sections, pins, needsLead, by, deps } = {}) {
    const d = requireDesign(typeof design === 'string' ? design : design?.id);
    const text = brief ?? instruction;
    const start = kind === 'change' ? changeStart(d, { sections, pins, needsLead }) : null;
    const prev = latestBuild(d.id);
    clearUnbuiltAdds(d.id, prev?.sections);
    const created = createBuild({ designId: d.id, kind, brief: text, fast: d.fast }, { by });
    try {
      if (!start) return new DesignBuild({ design: d, row: created, deps: withDefaults(deps) });
      const records = carriedRecords(start.plan, prev?.sections, start);
      const row = updateBuild(created.id, { sections: records });
      const b = new DesignBuild({ design: d, row, deps: withDefaults(deps), start, landFirst: true });
      b._plan = start.plan;
      b._planRev = 1;
      b._sections = records;
      b._seedLayers();
      b._writeCrew();
      return b;
    } catch (err) {
      try {
        updateBuild(created.id, { status: 'error', reason: 'engine-error' });
      } catch (e) {
        console.error(`[design] build ${created.id}: row not closed after a failed start: ${errText(e)}`);
      }
      throw err;
    }
  }

  static rehydrate({ buildId, deps } = {}) {
    const row = getBuild(buildId);
    if (!row) return null;
    const b = new DesignBuild({
      design: requireDesign(row.designId), row, deps: withDefaults(deps), landFirst: true, seqStart: Date.now(), revBase: Date.now(),
    });
    b._restore();
    return b;
  }

  constructor({ design, row, deps, start = {}, landFirst = false, seqStart = 0, revBase = 0 }) {
    super();
    this._deps = deps;
    this._design = design;
    this._row = row;
    this._engine = buildEngine(design);
    this._engineRow = designEngineRow(this._engine, { models: designBuildModels({ ...design, engine: this._engine }) });
    this._start = start;
    this._status = row.status;
    this._reason = row.reason ?? null;
    this._workDir = designWorkDir(design.id);
    this._realWorkDir = undefined;
    this._projectDir = null;
    this._denyRules = [];
    this._agents = [];
    this._running = new Set();
    this._lastLive = 0;
    this._plan = null;
    this._planRev = 0;
    this._sections = [];
    this._layers = new Map();
    this._watcher = null;
    this._landedText = new Map();
    this._costUsd = Number(row.costUsd) || 0;
    this._cap = null;
    this._end = null;
    this._settled = false;
    this._endedMs = null;
    this._desk = null;
    this._deskClosed = Promise.resolve();
    this._sound = null;
    this._soundOn = false;
    this._clips = new Map();
    this._soundFields = null;
    this._haltCtl = new AbortController();
    this._slots = createSemaphore(deps.maxBuildersFor(Boolean(design.fast)));
    this._nextSpawnAt = 0;
    this._runP = null;
    this._frames = createFrameEmitter({
      designId: design.id, buildId: row.id, seqStart, now: () => this._deps.now(), emit: (f) => this._send(f),
    });
    this._drafts = createDraftStore({
      readDisk: (rel) => this._readWork(rel),
      landFirst,
      revBase,
      onSplice: ({ agentId, path, rev, splice }) => {
        const c = classifyDraftPath(path);
        if (c) this._frames.delta({ agentId, path, sectionId: c.sectionId, part: c.part, rev, splice });
      },
      onLand: ({ path, rev, text }) => this._fileFrame(path, text, rev),
    });
  }

  get id() { return this._row.id; }
  get designId() { return this._row.designId; }
  get round() { return this._row.round; }
  get kind() { return this._row.kind; }
  get status() { return this._status; }
  get reason() { return this._reason; }
  get createdBy() { return this._row.createdBy; }
  get title() { return this._design.title; }
  get waitingCount() { return this._agents.filter((a) => a.status === 'waiting').length; }
  get runningCount() { return this._running.size; }

  run() {
    if (!this._runP) this._runP = this._guarded(() => this._drive({ fresh: true }));
    return this._runP;
  }

  stop(reason = 'user') {
    if (this._settled) {
      if (this._status === 'paused') this._settleSafely('stopped', reason);
      return Promise.resolve({ status: this._status, reason: this._reason });
    }
    this._halt('stopped', reason);
    return this._runP ?? Promise.resolve({ status: this._status, reason: this._reason });
  }

  continue({ sections } = {}) {
    if (!this._settled) throw new DesignRefusal(409, 'This build is running');
    if (getDesign(this.designId)?.currentBuild !== this.id) throw new DesignRefusal(409, 'A newer round of this design exists');
    if (!CONTINUABLE.has(this._status) && !(this._status === 'done' && this._reason === 'partial')) {
      throw new DesignRefusal(409, 'This build has nothing left to continue');
    }
    const asking = this._plan
      ? this._agents.filter((a) => a.role === 'builder' && this._sections.some((s) => s.id === a.sectionId) && readAskFile(this._questionFile(a))?.questions)
      : [];
    const ids = this._selection(sections);
    for (const a of asking) ids.add(a.sectionId);
    const integrated = this._status === 'done';
    const integrateDue = Boolean(this._plan) && this._agents.some((a) => a.role === 'lead') && !integrated && !existsSync(this._integrationFile());
    const leadDue = this._leadStageDue();
    if (this._plan && !ids.size && !integrateDue && !leadDue) throw new DesignRefusal(409, 'Nothing to continue');
    if (this._deps.budgetStatus().blocked) throw new DesignRefusal(403, 'total cost limit reached');

    const now = this._deps.now();
    const row = getBuild(this.id) ?? this._row;
    const startedAt = iso(now - ((Date.parse(row.endedAt) || now) - Date.parse(row.startedAt)));
    for (const s of this._sections) if (ids.has(s.id)) s.status = 'planned';
    const status = leadDue ? 'planning' : 'building';
    this._row = updateBuild(this.id, { status, reason: null, startedAt, endedAt: null, sections: this._sections });
    this._status = status;
    this._reason = null;
    this._settled = false;
    this._end = null;
    this._endedMs = null;
    this._haltCtl = new AbortController();
    for (const a of this._agents) {
      a.stopKind = null;
      a.stopCtl = new AbortController();
      a.waiter = null;
      a.lostOnce = false;
      a.retried = false;
    }
    this._writeCrew();
    this._emitBuild();
    this._frames.flush();
    for (const s of this._sections) if (ids.has(s.id)) this._sectionFrame(s);
    this._runP = this._guarded(() => this._drive({ selection: this._plan ? ids : null }));
    return this._runP;
  }

  _selection(sections) {
    if (sections === undefined) {
      return new Set(this._sections.filter((s) => UNFINISHED.has(s.status) && this._inRound(s)).map((s) => s.id));
    }
    const bad = () => new DesignRefusal(422, 'sections must list sections of the plan that are not done');
    if (!Array.isArray(sections) || !sections.length) throw bad();
    for (const id of sections) {
      const s = typeof id === 'string' ? this._sections.find((x) => x.id === id) : undefined;
      if (!s || s.status === 'done' || !this._inRound(s)) throw bad();
    }
    return new Set(sections);
  }

  _inRound(s) { return this.kind !== 'change' || Boolean(s.todo); }

  _leadStageDue(fresh = false) {
    if (this.kind !== 'change') return !this._plan;
    if (fresh) return this._start.needsLead === true;
    const lead = this._agents.find((a) => a.role === 'lead');
    return Boolean(lead) && lead.status !== 'done' && lead.job !== 'Integrate';
  }

  stopAgent(id) {
    const agent = this._agents.find((a) => a.id === id);
    if (!agent) return false;
    if (this._settled || agent.stopKind || TERMINAL_AGENT.has(agent.status)) return true;
    agent.stopKind = 'stopped';
    if (agent.role === 'lead' && this._status !== 'integrating') {
      void this.stop('user');
      return true;
    }
    agent.stopCtl?.abort();
    agent.controller?.abort();
    this._wake(agent, null);
    return true;
  }

  answer(askId, answers) {
    const agent = this._agents.find((a) => a.ask && a.ask.askId === askId);
    if (!agent || !agent.waiter) throw new DesignRefusal(409, 'This question is no longer open');
    const check = validateAnswers(agent.ask.questions, answers);
    if (!check.ok) throw new DesignRefusal(422, check.error);
    agent.ask = null;
    this._setAgentStatus(agent, 'starting');
    this._wake(agent, answers.map(({ id, value }) => ({ id, value })));
  }

  pauseForDrain() {
    if (this._settled || this._end) return false;
    this._halt('paused', 'drain');
    return true;
  }

  setFast(fast) {
    this._slots.resize(this._deps.maxBuildersFor(Boolean(fast)));
  }

  snapshot() {
    const drafts = this._settled ? [] : this._drafts.snapshot();
    return {
      type: 'design-snapshot',
      designId: this.designId,
      buildId: this.id,
      seq: this._frames.lastSeq(),
      ts: this._deps.now(),
      build: this._buildFields(),
      plan: { planRev: this._planRev, canvas: this._plan ? { ...this._plan.canvas } : null, sections: this._sections.map(copySection) },
      agents: this._agents.map((a) => this._agentFields(a)),
      sections: this._sections.map(copySection),
      questions: this._agents.filter((a) => a.ask).map((a) => this._questionFields(a)),
      drafts,
      sound: this._soundFields ? copySound(this._soundFields) : null,
    };
  }

  async _guarded(drive) {
    try {
      await drive();
    } catch (err) {
      console.error(`[design] build ${this.id} failed: ${errText(err)}`);
      this._abortAll();
      await this._deskClosed;
      if (!this._settled) this._settleSafely('error', 'engine-error');
    }
    await this._deskClosed;
    return { status: this._status, reason: this._reason };
  }

  _settleSafely(status, reason) {
    this._closeDesk();
    try {
      this._settle(status, reason);
      return;
    } catch (err) {
      console.error(`[design] build ${this.id}: end state not saved: ${errText(err)}`);
    }
    this._closeWatcher();
    this._status = 'error';
    this._reason = 'engine-error';
    this._settled = true;
    try {
      const row = getBuild(this.id);
      if (row && OPEN_BUILD_STATUSES.includes(row.status)) closeBuildRow(row, { status: 'error', reason: 'engine-error', agentStatus: 'stopped' });
    } catch (err) {
      console.error(`[design] build ${this.id}: row not closed: ${errText(err)}`);
    }
  }

  async _drive({ fresh = false, selection = null } = {}) {
    this._emitBuild();
    if (fresh && this.kind === 'change') this._planFrame();
    ensureDesignFolders(this.designId);
    if (this._engineRow.live === 'watch') {
      this._closeWatcher();
      this._watcher = this._deps.createWorkWatcher({ workDir: this._workDir, onLand: (rel, o) => this._onWatchLand(rel, o) });
      this._watcher.start();
    }
    if (stagesKitEachDrive(this._design.kind)) await this._deps.stageKit({ kind: this._design.kind, workDir: designWorkDir(this.designId) });
    if (fresh) {
      this._dropIntegration();
      if (this.kind === 'change') this._dropRound();
    }
    this._realWorkDir = realDir(this._workDir);
    this._projectDir = await projectDirFor(this._design.projectKey);
    this._denyRules = await designDenyRules({ projectDir: this._projectDir });
    const caps = await this._deps.readCaps({ projectDir: this._projectDir });
    this._cap = Number.isFinite(caps?.perRunCapUsd) ? caps.perRunCapUsd : null;
    this._readSound();
    this._soundFields = null;
    await this._openDesk();
    let pick = selection;
    if (this._leadStageDue(fresh)) {
      const failed = this.kind === 'change' ? await this._leadChange() : await this._leadPass();
      if (this._end) { await this._shutDesk(); return this._settleHalt(); }
      if (failed) {
        await this._shutDesk();
        if (this._end) return this._settleHalt();
        return this._settle('error', failed);
      }
      pick = null;
    }
    let rework = new Map();
    if (isFilmKind(this._design.kind) && this._plan) {
      rework = await this._soundStage(pick);
      if (this._end) { await this._shutDesk(); return this._settleHalt(); }
    }
    this._setStatus('building');
    const queued = this._sections.filter((s) => s.status === 'planned' && (!pick || pick.has(s.id)) && this._inRound(s));
    await this._runBuilders(queued.map((section) => ({ section, prompt: rework.get(section.id) ?? null })));
    if (this._end) { await this._shutDesk(); return this._settleHalt(); }
    const open = this._afterBuilders();
    if (open) {
      await this._shutDesk();
      if (this._end) return this._settleHalt();
      return this._settle('paused', open);
    }
    if (!existsSync(this._integrationFile())) {
      let rework;
      try {
        rework = await this._integrate();
        if (this._end) { this._dropIntegration(); await this._shutDesk(); return this._settleHalt(); }
        if (rework.length) {
          this._setStatus('building');
          await this._runBuilders(rework);
          if (this._end) { this._dropIntegration(); await this._shutDesk(); return this._settleHalt(); }
        }
      } catch (err) {
        this._dropIntegration();
        throw err;
      }
      if (rework.length) {
        const again = this._afterBuilders();
        if (again) {
          await this._shutDesk();
          if (this._end) return this._settleHalt();
          return this._settle('paused', again);
        }
      }
    }
    return this._finish();
  }

  async _openDesk() {
    await this._deskClosed;
    if (this._end) return;
    const designId = this.designId;
    const allowed = () => getDesign(designId)?.pictures !== false && Boolean(this._deps.imagesReady());
    let on = false;
    try {
      on = allowed();
    } catch (err) {
      console.error(`[design] build ${this.id}: pictures off for this round: ${errText(err)}`);
    }
    if (!on) {
      unstagePictureKit({ designId });
      return;
    }
    let desk = null;
    try {
      this._deps.stagePictureKit({ workDir: this._workDir });
      const madeBefore = listPictures(designId).filter((p) => p.buildId === this.id && p.state === 'made').length;
      desk = this._deps.createPictureDesk({
        designId,
        buildId: this.id,
        madeBefore,
        allowed,
        generate: async (o) => {
          const open = await this._spendOpen();
          if (o.signal.aborted) throw stopError();
          if (!open) {
            this._halt('paused', 'total-limit');
            throw stopError();
          }
          return this._deps.generatePicture({ ...o, timeoutMs: PICTURE_CALL_MS, mock: this._deps.mock });
        },
        save: (o) => savePicture({ designId, ...o }),
        keep: (o) => keepPicture({ designId, ...o }),
        record: (r) => addPicture({ ...r, designId, buildId: this.id, round: this.round }),
        emit: (f) => this._frames.send('design-picture', { round: this.round, ...f }),
        book: (o) => this._bookPicture(o),
      });
      this._desk = desk;
      desk.start();
    } catch (err) {
      console.error(`[design] build ${this.id}: pictures off for this round: ${errText(err)}`);
      if (desk) await this._shutDesk();
      unstagePictureKit({ designId });
    }
  }

  // Why: Never wait here: a halt calls this from inside a picture call, and the close waits for that call.
  _closeDesk() {
    const d = this._desk;
    if (!d) return;
    this._desk = null;
    try {
      this._deskClosed = d.close().catch((err) => {
        console.error(`[design] build ${this.id}: picture desk not closed: ${errText(err)}`);
      });
    } catch (err) {
      console.error(`[design] build ${this.id}: picture desk not closed: ${errText(err)}`);
    }
  }

  async _shutDesk() {
    this._closeDesk();
    await this._deskClosed;
  }

  _pictureKit() {
    return this._desk ? PICTURE_KIT_LINE : null;
  }

  _readSound() {
    this._sound = getDesign(this.designId)?.sound ?? null;
    this._soundOn = isFilmKind(this._design.kind) && this._sound?.on === true;
  }

  _loadClips() {
    const sayOf = (id) => this._plan?.sections.find((s) => s.id === id)?.say;
    return new Map((readSoundManifest(this._workDir)?.clips ?? []).filter((c) => sayOf(c.id) === c.text).map((c) => [c.id, c]));
  }

  async _soundStage(pick) {
    if (this._end) return new Map();
    try {
      if (!this._soundOn) {
        this._clips = new Map();
        for (const a of this._agents) if (a.role === 'builder' && !a.sessionId) a.firstPrompt = null;
        try {
          removeSound(this.designId);
        } catch (err) {
          console.error(`[design] build ${this.id}: work/assets/sound not removed: ${errText(err)}`);
        }
        return new Map();
      }
      if (!this._deps.soundReady()) {
        this._soundFrame({ state: 'failed', reasons: [SOUND_NOT_SET_UP] });
        this._clips = this._loadClips();
        return new Map();
      }
      this._soundFrame({ state: 'making', music: musicPrompt(this._sound.music) !== null });
      const r = await makeSound({
        designId: this.designId,
        workDir: this._workDir,
        plan: this._plan,
        sound: this._sound,
        speak: this._soundCall('speak'),
        compose: this._soundCall('compose'),
        signal: this._haltCtl.signal,
        book: (usd, model) => this._bookSound(usd, model),
      });
      const prompts = r.grown.length ? this._growScenes(r, pick) : new Map();
      this._clips = r.clips;
      for (const a of this._agents) if (a.role === 'builder') a.firstPrompt = null;
      const fields = { voice: { made: r.made.voice, reused: r.made.reused }, music: r.music !== null, grown: r.grown.length };
      if (!r.failed.length) this._soundFrame({ state: 'made', ...fields });
      else this._soundFrame({ state: 'failed', ...fields, reasons: [...new Set(r.failed.map((f) => f.reason))] });
      return prompts;
    } catch (err) {
      if (err?.name === 'AbortError') return new Map();
      console.error(`[design] build ${this.id}: the sound stage failed: ${errText(err)}`);
      this._soundFrame({ state: 'failed', reasons: [SOUND_NOT_SAVED] });
      this._clips = this._loadClips();
      return new Map();
    }
  }

  _growScenes(r, pick) {
    const grown = new Map(r.grown.map((g) => [g.id, g]));
    const prompts = new Map();
    const changed = [];
    const renew = [];
    const sections = this._sections.map((s) => {
      const g = grown.get(s.id);
      if (!g) return s;
      const rec = { ...s, parts: [...s.parts], duration: g.to };
      const from = stretchOf(s)?.from ?? g.from;
      if (s.todo?.grown) rec.todo = { ...s.todo, grown: { from, to: g.to } };
      const builder = this._agents.find((a) => a.role === 'builder' && a.sectionId === s.id);
      if (builder?.sessionId) {
        const rework = s.regrow?.rework === true || rec.status === 'done';
        rec.regrow = { from, to: g.to, rework };
        if (rec.status === 'done') rec.status = 'planned';
        prompts.set(s.id, regrowPrompt(rec.regrow));
      } else if (builder) {
        if (rec.status === 'done') rec.status = 'planned';
        if (s.regrow) rec.regrow = { from, to: g.to, rework: s.regrow.rework === true };
      } else if (rec.status !== 'planned' || (!this._inRound(s) && s.agentId)) {
        Object.assign(rec, { status: 'planned', todo: { stage: 'change', grown: { from, to: g.to } } });
      }
      if (builder) renew.push(builder);
      changed.push(rec);
      return rec;
    });
    updateBuild(this.id, { sections });
    writeJsonAtomic(this._planFile(), r.plan);
    this._plan = r.plan;
    this._sections = sections;
    for (const b of renew) b.firstPrompt = null;
    if (pick instanceof Set) for (const id of grown.keys()) pick.add(id);
    for (const rec of changed) this._sectionFrame(rec);
    this._emitBuild();
    this._writeCrew();
    this._planFrame();
    return prompts;
  }

  _soundCall(name) {
    return async (o) => {
      const open = await this._spendOpen();
      if (o.signal?.aborted) throw stopError();
      if (!open) {
        this._halt('paused', 'total-limit');
        throw stopError();
      }
      return this._deps[name]({ ...o, mock: this._deps.mock });
    };
  }

  _soundFrame(fields) {
    this._soundFields = copySound(fields);
    this._frames.send('design-sound', fields);
  }

  _dropIntegration() { rmSync(this._integrationFile(), { force: true, maxRetries: 10, retryDelay: 100 }); }

  _roundFile() { return join(this._workDir, 'round.json'); }

  _dropRound() { rmSync(this._roundFile(), { force: true, maxRetries: 10, retryDelay: 100 }); }

  async _leadStage({ stage, firstPrompt, read, fixPrompt }) {
    let agent = this._agents.find((a) => a.role === 'lead');
    let prompt;
    if (agent) {
      this._reopenAgent(agent, agent.job, this._readAsk(agent) ? 'waiting' : 'starting');
      agent.firstPrompt = firstPrompt(agent);
      prompt = agent.sessionId ? continuePrompt({ role: 'lead' }) : agent.firstPrompt;
    } else {
      const { model, effort } = resolveDesignModel('lead', { engine: this._engine, design: this._design });
      agent = this._newAgent({ role: 'lead', sectionId: null, job: 'Lead', model, effort, cwd: this._workDir });
      agent.firstPrompt = firstPrompt(agent);
      prompt = agent.firstPrompt;
    }
    let outcome = await this._runAgentLoop(agent, prompt, { stage });
    let check = outcome === 'done' ? read() : null;
    if (check && !check.ok) {
      outcome = await this._runAgentLoop(agent, fixPrompt({ errors: check.errors }), { stage });
      check = outcome === 'done' ? read() : null;
    }
    if (outcome !== 'done') {
      if (outcome === 'failed') this._endAgent(agent, 'error');
      return { failed: agent.atTurnLimit ? 'turn-limit' : 'lead-failed' };
    }
    return { agent, check };
  }

  _leadInvalid(agent, message) {
    agent.error = capError(message);
    this._endAgent(agent, 'error');
    return 'plan-invalid';
  }

  async _leadPass() {
    const r = await this._leadStage({
      stage: 'plan', firstPrompt: (a) => this._leadPlanPrompt(a), read: () => this._readLeadPlan(), fixPrompt: planFixPrompt,
    });
    if (r.failed) return r.failed;
    if (!r.check.ok) return this._leadInvalid(r.agent, `plan.json is not valid: ${r.check.errors.join('; ')}`);
    await this._stageLookIfWorca();
    this._takePlan(r.check.plan);
    this._endAgent(r.agent, 'done');
    return null;
  }

  async _leadChange() {
    const r = await this._leadStage({
      stage: 'change', firstPrompt: (a) => this._leadChangePrompt(a), read: () => this._readRound(), fixPrompt: roundFixPrompt,
    });
    if (r.failed) return r.failed;
    if (!r.check.ok) return this._leadInvalid(r.agent, `round.json is not valid: ${r.check.errors.join('; ')}`);
    // Why: End the lead only once the round's files are written: a failed write would lose the change.
    const errors = this._applyRound(r.check.round);
    if (errors) return this._leadInvalid(r.agent, `the plan after round.json is not valid: ${errors.join('; ')}`);
    this._endAgent(r.agent, 'done');
    await this._stageLookIfWorca();
    return null;
  }

  _readRound() {
    const text = this._readWork('round.json');
    if (text === null) return { ok: false, errors: ['round.json was not written'], round: null };
    return validateRound(text, { plan: this._plan });
  }

  _applyRound(round) {
    const shell = this._readWork('shell.html');
    const out = applyRound({ plan: this._plan, round, shellHtml: shell ?? '' });
    const check = validatePlan(out.plan, { kind: this._design.kind });
    if (!check.ok) return check.errors;
    writeJsonAtomic(this._planFile(), check.plan);
    if (typeof shell === 'string' && out.shellHtml !== shell) replaceWorkFile(this._workDir, 'shell.html', out.shellHtml);
    const before = new Map(this._sections.map((s) => [s.id, s]));
    const touched = new Map(round.touch.map((t) => [t.id, t.brief]));
    this._plan = check.plan;
    this._planRev = 2;
    this._sections = check.plan.sections.map((s) => {
      const rec = before.get(s.id);
      if (!rec) return { ...sectionRecord(s), todo: { stage: 'first' }, unbuiltAdd: true };
      if (touched.has(s.id)) {
        Object.assign(rec, { status: 'planned', todo: { stage: 'change', brief: touched.get(s.id), ...(rec.todo?.grown ? { grown: rec.todo.grown } : {}) } });
      }
      return rec;
    });
    for (const id of out.removed) this._layers.delete(`sections/${id}/index.html`);
    updateBuild(this.id, { sections: this._sections });
    this._writeCrew();
    for (const id of out.removed) {
      const rec = before.get(id);
      this._frames.send('design-section', { sectionId: id, status: 'removed', agentId: rec?.agentId ?? null, summary: rec?.summary ?? '' });
    }
    this._planFrame();
    this._emitBuild();
    this._tidyRound(out.removed);
    return null;
  }

  _tidyRound(removed) {
    const tidy = (what, fn) => {
      try { fn(); } catch (err) { console.error(`[design] build ${this.id}: ${what} not removed: ${errText(err)}`); }
    };
    tidy('round.json', () => this._dropRound());
    for (const id of removed) {
      // Why: On Windows a watched folder stays half removed and its name cannot be used again: unwatch first.
      this._watcher?.drop(id);
      tidy(`the folder of removed section ${id}`, () => removeSectionDir(this.designId, id));
    }
  }

  _planFile() { return join(this._workDir, 'plan.json'); }

  _kitContract() {
    const contract = join(kitDir(this.designId), 'CONTRACT.md');
    return existsSync(contract) ? contract : null;
  }

  _offHook() { return this._engineRow.confine !== 'hook'; }

  _questionFile(agent) {
    return asksFileFor({
      row: this._engineRow, designId: this.designId, sectionId: agent.role === 'builder' ? agent.sectionId : null, agentId: agent.id,
    });
  }

  _readRoot(agent) {
    return agent.role === 'builder' && this._offHook() ? join(agent.cwd, '.ctx') : undefined;
  }

  _leadPlanPrompt(agent) {
    return leadPlanPrompt({
      brief: this._row.brief,
      kind: this._design.kind,
      fast: this._row.fast,
      projectDir: this._projectDir,
      captureKit: CAPTURE_KIT,
      kitContract: this._kitContract(),
      pictureKit: this._pictureKit(),
      questionFile: this._questionFile(agent),
      planFile: this._planFile(),
      row: this._engineRow,
      ...(this._soundOn ? { sound: { music: musicPrompt(this._sound.music) !== null }, soundLine: soundLineOf(this._sound) } : {}),
    });
  }

  _leadFirstPrompt(agent) {
    if (this.kind !== 'change') return this._leadPlanPrompt(agent);
    return this._leadChangePrompt(agent);
  }

  _leadChangePrompt(agent) {
    return leadChangePrompt({
      instruction: this._row.brief,
      kind: this._design.kind,
      sections: this._start.named,
      projectDir: this._projectDir,
      captureKit: CAPTURE_KIT,
      kitContract: this._kitContract(),
      pictureKit: this._pictureKit(),
      questionFile: this._questionFile(agent),
      roundFile: this._roundFile(),
      pinBlock: this._start.pinBlock,
      row: this._engineRow,
      ...(this._soundOn ? { soundLine: soundLineOf(this._sound) } : {}),
    });
  }

  _builderFirstPrompt(agent) {
    const section = this._plan?.sections.find((s) => s.id === agent.sectionId) ?? this._sections.find((s) => s.id === agent.sectionId);
    if (!this._plan || !section) return null;
    const rec = this._sections.find((s) => s.id === agent.sectionId);
    const todo = rec?.todo;
    const clip = this._clips.get(section.id) ?? null;
    if (todo?.stage === 'change') {
      const stretch = stretchOf(rec);
      return builderChangePrompt({
        section,
        instruction: this._row.brief,
        brief: [todo.brief, stretch ? grownBrief(stretch) : null].filter(Boolean).join('\n'),
        notes: this._plan.notes,
        sectionDir: agent.cwd,
        questionFile: this._questionFile(agent),
        pinBlock: this._start.named?.includes(section.id) ? this._start.pinBlock : '',
        kind: this._design.kind,
        plan: this._plan,
        projectDir: this._projectDir,
        row: this._engineRow,
        clip,
      });
    }
    return builderPrompt({
      section,
      notes: this._plan.notes,
      sectionDir: agent.cwd,
      tokensCss: join(this._workDir, 'tokens.css'),
      globalCss: join(this._workDir, 'global.css'),
      crewJson: crewFile(this.designId),
      questionFile: this._questionFile(agent),
      kitContract: this._kitContract(),
      kind: this._design.kind,
      plan: this._plan,
      readRoot: this._readRoot(agent),
      projectDir: this._projectDir,
      row: this._engineRow,
      clip,
    });
  }

  _restore() {
    this._settled = true;
    const ended = Date.parse(this._row.endedAt);
    this._endedMs = Number.isFinite(ended) ? ended : null;
    this._runP = Promise.resolve({ status: this._status, reason: this._reason });
    const records = Array.isArray(this._row.sections) ? this._row.sections : [];
    const check = records.length ? this._readPlan() : null;
    if (check?.ok) {
      this._plan = check.plan;
      this._sections = records.map((s) => ({ ...s, parts: Array.isArray(s.parts) ? [...s.parts] : [] }));
    }
    const rows = listAgents(this.id);
    const lead = rows.find((r) => r.role === 'lead');
    const applied = this.kind === 'change' && lead && (lead.status === 'done' || lead.job === 'Integrate');
    this._planRev = this._plan ? (applied ? 2 : 1) : 0;
    this._seedLayers();
    this._readSound();
    if (this._soundOn) this._clips = this._loadClips();
    for (const r of rows) {
      const isLead = r.role === 'lead';
      const agent = {
        id: r.id, role: r.role, sectionId: r.sectionId, job: r.job, model: r.model, effort: r.effort,
        cwd: isLead ? this._workDir : sectionDir(this.designId, r.sectionId), status: r.status,
        sessionId: r.sessionId, sessionModel: null, tool: null, error: r.error, asks: r.asks, ask: null, noMoreQuestions: false,
        firstPrompt: null, summary: isLead ? '' : (this._sections.find((s) => s.id === r.sectionId)?.summary ?? ''), extraUsd: 0,
        seedUsd: r.costUsd, knownBefore: r.costKnown !== false,
        stopKind: null, stopCtl: new AbortController(), waiter: null, lostOnce: false, retried: false, controller: null,
        meter: createAgentMeter({ model: r.model, engine: this._engine, priorUsd: r.costUsd ?? 0, sessionUsd: sessionUsdOf(r) }),
      };
      agent.firstPrompt = isLead ? this._leadFirstPrompt(agent) : this._builderFirstPrompt(agent);
      this._agents.push(agent);
    }
  }

  _seedLayers() {
    for (const s of this._sections) {
      if (s.unbuiltAdd === true) continue;
      const path = `sections/${s.id}/index.html`;
      const html = this._readWork(path);
      if (typeof html === 'string') this._layers.set(path, countLayers(html));
    }
  }

  _readPlan() {
    const text = this._readWork('plan.json');
    if (text === null) return { ok: false, errors: ['plan.json was not written'], plan: null };
    return validatePlan(text, { kind: this._design.kind });
  }

  _readLeadPlan() {
    const check = this._readPlan();
    if (!isDocKind(this._design.kind)) return check;
    const hasProject = Boolean(this._projectDir) && this._engineRow?.readsOutsideCwd !== false;
    const look = readLookSource(this._readWork('brand.md'), { hasProject });
    if (check.ok && look.ok) return check;
    return { ok: false, errors: [...(check.errors ?? []), ...(look.errors ?? [])].slice(0, MAX_PLAN_ERRORS), plan: null };
  }

  async _stageLookIfWorca() {
    if (!isDocKind(this._design.kind)) return;
    if (readLookSource(this._readWork('brand.md')).source !== 'worca') return;
    await this._deps.stageLook({ workDir: this._workDir });
  }

  _takePlan(plan) {
    this._plan = plan;
    this._planRev = 1;
    this._sections = plan.sections.map(sectionRecord);
    updateBuild(this.id, { sections: this._sections });
    this._writeCrew();
    this._planFrame();
    this._emitBuild();
  }

  _planFrame() {
    this._frames.send('design-plan', {
      planRev: this._planRev,
      canvas: { ...this._plan.canvas },
      sections: this._sections.map(copySection),
    });
  }

  _writeCrew() {
    try {
      writeJsonAtomic(crewFile(this.designId), this._sections.map(({ id, status, summary }) => ({ id, status, summary })));
    } catch (err) {
      console.error(`[design] .crew.json of ${this.designId} not written: ${errText(err)}`);
    }
  }

  async _runBuilders(items) {
    if (this.kind === 'change') {
      items = items.filter((item) => this._clearAdded(item.section));
      this._landBases(items.map((item) => item.section));
    }
    const builder = resolveDesignModel('builder', { engine: this._engine, design: this._design });
    const loops = items.map((item) => this._runSection(item, builder).catch((err) => { this._abortAll(); throw err; }));
    // Why: Waits for every loop: a process still dying would write into work/ after the round has closed.
    const failure = (await Promise.allSettled(loops)).find((r) => r.status === 'rejected');
    if (failure) throw failure.reason;
  }

  _clearAdded(section) {
    if (section.unbuiltAdd !== true || this._agents.some((a) => a.role === 'builder' && a.sectionId === section.id)) return true;
    this._layers.delete(`sections/${section.id}/index.html`);
    this._watcher?.drop(section.id);
    try {
      removeSectionDir(this.designId, section.id);
    } catch (err) {
      console.error(`[design] build ${this.id}: added section ${section.id} not built: its folder holds a removed section's files and could not be cleared: ${errText(err)}`);
      this._setSection(section, 'failed');
      return false;
    }
    return true;
  }

  _landBases(sections) {
    for (const s of sections) {
      for (const file of SECTION_FILES) {
        const path = `sections/${s.id}/${file}`;
        const text = this._readWork(path);
        if (typeof text === 'string') this._landFile(path, text);
      }
    }
  }

  _landFile(rel, text) {
    const rev = this._drafts.landed(rel, text);
    if (rev != null) this._landedText.set(rel, text);
    this._fileFrame(rel, text, rev);
  }

  _onWatchLand(rel, { gone = false } = {}) {
    if (this._settled) return;
    const c = classifyDraftPath(rel);
    if (!c) return;
    if (c.sectionId !== null) {
      const s = this._sections.find((x) => x.id === c.sectionId);
      if (!s || s.unbuiltAdd === true) return;
    }
    const last = this._landedText.get(rel);
    if (gone && last === undefined) return;
    const text = gone ? '' : this._readWork(rel);
    if (typeof text !== 'string' || text === last) return;
    this._landFile(rel, text);
  }

  _closeWatcher() {
    const w = this._watcher;
    this._watcher = null;
    try {
      w?.close();
    } catch (err) {
      console.error(`[design] build ${this.id}: watcher not closed: ${errText(err)}`);
    }
  }

  async _runSection({ section, prompt }, builder) {
    const signal = this._haltCtl.signal;
    try {
      await this._slots.acquire({ signal });
    } catch (err) {
      if (signal.aborted) return;
      throw err;
    }
    try {
      let agent = this._agents.find((a) => a.role === 'builder' && a.sectionId === section.id);
      let slotHeld = false;
      if (agent) {
        if (signal.aborted) return;
        this._reopenAgent(agent, agent.job, this._readAsk(agent) ? 'waiting' : 'starting');
        section.agentId = agent.id;
        delete section.unbuiltAdd;
        this._setSection(section, 'writing');
        agent.firstPrompt ??= this._builderFirstPrompt(agent);
        const owed = unsent(section);
        if (prompt == null) prompt = agent.sessionId ? (owed ? regrowPrompt(owed) : continuePrompt({ role: 'builder' })) : agent.firstPrompt;
      } else {
        if (!(await this._globalSlot())) return;
        if (signal.aborted) { this._releaseGlobal(); return; }
        try {
          agent = this._newBuilder(section, builder);
          section.agentId = agent.id;
          delete section.unbuiltAdd;
          this._setSection(section, 'writing');
        } catch (err) {
          this._releaseGlobal();
          throw err;
        }
        slotHeld = true;
      }
      const stage = section.todo?.stage ?? 'first';
      const mark = unsent(section);
      const regrow = mark ? { brief: grownBrief(mark), received: () => this._regrowReceived(section) } : null;
      const outcome = await this._runAgentLoop(agent, prompt ?? agent.firstPrompt, { stage, slotHeld, regrow });
      this._judgeSection(section, agent, outcome);
    } finally {
      this._slots.release();
    }
  }

  _newBuilder(section, { model, effort }) {
    const cwd = realSectionDir(this.designId, section.id, { create: true, asks: this._offHook() });
    const agent = this._newAgent({ role: 'builder', sectionId: section.id, job: section.job, model, effort, cwd });
    agent.firstPrompt = this._builderFirstPrompt(agent);
    return agent;
  }

  _regrowReceived(section) {
    if (!section.regrow || section.regrow.received) return;
    section.regrow = { ...section.regrow, received: true };
    updateBuild(this.id, { sections: this._sections });
  }

  _judgeSection(section, agent, outcome) {
    if (outcome === 'done') {
      const html = this._readWork(`sections/${section.id}/index.html`);
      if (typeof html === 'string' && html.trim()) {
        this._endAgent(agent, 'done');
        if (stretchOf(section)) {
          delete section.regrow;
          if (section.todo?.grown) {
            section.todo = { ...section.todo };
            delete section.todo.grown;
          }
          agent.firstPrompt = null;
        }
        this._setSection(section, 'done', { summary: agent.summary || section.summary });
        return;
      }
      agent.error = `sections/${section.id}/index.html was not written`;
    } else if (outcome === 'stopped') {
      this._endAgent(agent, 'stopped');
      this._setSection(section, 'stopped');
      return;
    } else if (outcome !== 'failed') return;
    this._endAgent(agent, 'error');
    this._setSection(section, 'failed');
  }

  _setSection(section, status, { summary } = {}) {
    section.status = status;
    if (summary !== undefined) section.summary = summary;
    this._writeCrew();
    updateBuild(this.id, { sections: this._sections });
    this._sectionFrame(section);
    this._emitBuild();
  }

  _sectionFrame(s) {
    this._frames.send('design-section', { sectionId: s.id, status: s.status, agentId: s.agentId, summary: s.summary });
  }

  _afterBuilders() {
    const judged = this._sections.filter((s) => this._inRound(s));
    if (judged.some((s) => s.status === 'failed')) return 'failed';
    if (judged.some((s) => s.status === 'planned' || s.status === 'writing')) return 'unfinished';
    return null;
  }

  _integrationFile() { return join(this._workDir, 'integration.json'); }

  async _integrate() {
    const lead = this._agents.find((a) => a.role === 'lead');
    if (!lead) return [];
    this._setStatus('integrating');
    const { findings } = lintDesign({ workDir: this._workDir, plan: this._plan });
    const lookKit = this._engineRow?.readsOutsideCwd === false ? null : LOOK_KIT;
    const prompt = integratePrompt({ findings, integrationFile: this._integrationFile(), lookKit, pictureKit: this._pictureKit() });
    this._reopenAgent(lead, 'Integrate', this._readAsk(lead) ? 'waiting' : 'starting');
    const outcome = await this._runAgentLoop(lead, prompt, { stage: 'integrate', restart: prompt });
    if (outcome === 'failed') this._endAgent(lead, 'error');
    else if (outcome === 'stopped') this._endAgent(lead, 'stopped');
    if (outcome !== 'done') return [];
    this._endAgent(lead, 'done');
    return this._reworkItems();
  }

  _reworkItems() {
    const text = this._readWork('integration.json');
    if (text === null) return [];
    const { ok, errors, integration } = validateIntegration(text, { plan: this._plan });
    if (!ok) {
      console.error(`[design] build ${this.id}: integration.json ignored: ${errors.join('; ')}`);
      return [];
    }
    const why = new Map(integration.rework.map((r) => [r.id, r.why]));
    let touched = false;
    const items = this._sections.filter((s) => why.has(s.id) && s.status === 'done').map((section) => {
      const note = why.get(section.id);
      if (this.kind === 'change' && !this._agents.some((a) => a.role === 'builder' && a.sectionId === section.id)) {
        section.todo = { stage: 'change', brief: note };
        touched = true;
        return { section, prompt: null };
      }
      return { section, prompt: reworkPrompt({ why: note }) };
    });
    if (touched) updateBuild(this.id, { sections: this._sections });
    return items;
  }

  async _finish() {
    if (this._watcher) {
      await this._watcher.rescan();
      this._closeWatcher();
    }
    // Why: Close the picture desk first: a picture that lands after the assembly is missing from the result.
    await this._shutDesk();
    if (this._offHook() && isBoardKind(this._design.kind)) await this._deps.stageKit({ kind: this._design.kind, workDir: this._workDir });
    try {
      await this._stageLookIfWorca();
    } catch (err) {
      console.error(`[design] build ${this.id}: worca's look not staged again: ${errText(err)}`);
    }
    try {
      assembleDesign({ workDir: this._workDir, plan: this._plan, mode: 'dist' });
    } catch (err) {
      console.error(`[design] build ${this.id}: assembly failed: ${errText(err)}`);
      return this._settle('error', 'assemble-failed');
    }
    try {
      await this._deps.snapshotVersion({ designId: this.designId });
    } catch (err) {
      console.error(`[design] build ${this.id}: version snapshot failed: ${errText(err)}`);
    }
    return this._settle('done', this._sections.every((s) => s.status === 'done') ? null : 'partial');
  }

  async _runAgentLoop(agent, firstPrompt, { stage, slotHeld = false, restart = null, regrow = null }) {
    let prompt = firstPrompt;
    let owed = regrow;
    let held = slotHeld;
    let ask = this._readAsk(agent);
    agent.atTurnLimit = false;
    let taken = null;
    const keepQuestion = () => {
      if (taken === 'answered' && !agent.stopKind) this._setAgentStatus(agent, 'waiting');
      return agent.stopKind ?? 'halted';
    };
    for (;;) {
      if (ask) {
        if (agent.asks < ASK_ROUNDS[agent.role]) {
          const answers = await this._waitAnswer(agent, ask.questions);
          if (answers === null) return agent.stopKind ?? 'halted';
          prompt = answersPrompt({ questions: ask.questions, answers });
          taken = 'answered';
        } else if (agent.noMoreQuestions) {
          removeAskFile(this._questionFile(agent));
          agent.error = 'Asked again after its last question round';
          return 'failed';
        } else {
          prompt = noMoreQuestionsPrompt();
          taken = 'last';
        }
        if (owed) prompt = [prompt, owed.brief].join('\n');
        ask = null;
      }
      if (!held && !(await this._globalSlot(agent))) return keepQuestion();
      held = false;
      const pending = taken;
      const carried = owed;
      const onReceive = pending || carried ? () => {
        if (pending) { this._takeQuestion(agent, pending); taken = null; }
        if (carried) { owed = null; carried.received(); }
      } : null;
      const outcome = await this._spawnOnce(agent, prompt, stage, onReceive);
      if (outcome.aborted) return keepQuestion();
      if (outcome.subtype === 'error_max_budget_usd') { this._halt('paused', 'total-limit'); return keepQuestion(); }
      if (outcome.restarted || (outcome.err && this._lostSession(outcome.err))) {
        if (!agent.lostOnce) {
          agent.lostOnce = true;
          if (taken) { this._takeQuestion(agent, taken); taken = null; }
          this._setSession(agent, null);
          prompt = restart ?? agent.firstPrompt;
          continue;
        }
        if (!outcome.err) {
          agent.error = 'Its session was lost again after a fresh start';
          return 'failed';
        }
      }
      if (outcome.err) {
        if (outcome.subtype === 'error_max_turns') {
          agent.error = `Stopped at its ${DESIGN_MAX_TURNS[`${agent.role}:${stage}`]}-turn limit`;
          agent.atTurnLimit = true;
          return 'failed';
        }
        const message = errText(outcome.err);
        const c = classifyError(outcome.err);
        if (HALT_CLASSES.has(c)) { this._halt('paused', c); return keepQuestion(); }
        if (RETRY_CLASSES.has(c) && !agent.retried) {
          agent.retried = true;
          this._setAgentStatus(agent, 'retrying');
          if (!(await this._sleep(this._deps.retryDelayMs, this._waitSignal(agent)))) return keepQuestion();
          if (outcome.session) prompt = continuePrompt({ role: agent.role });
          continue;
        }
        agent.error = capError(message);
        return 'failed';
      }
      ask = this._readAsk(agent);
      if (!ask) return 'done';
    }
  }

  _lostSession(err) {
    return VANISHED_RE.test(errText(err)) || chatDescriptor(this._engine)?.resumeNotFound?.(err) === true;
  }

  _takeQuestion(agent, taken) {
    removeAskFile(this._questionFile(agent));
    if (taken === 'last') {
      agent.noMoreQuestions = true;
      return;
    }
    agent.asks += 1;
    updateAgent(agent.id, { asks: agent.asks });
  }

  _readAsk(agent) {
    const file = this._questionFile(agent);
    const ask = readAskFile(file);
    if (!ask || ask.invalid === undefined) return ask;
    console.error(`[design] build ${this.id}: question file of ${agent.id} ignored: ${ask.invalid}`);
    removeAskFile(file);
    return null;
  }

  async _waitAnswer(agent, questions) {
    if (this._waitClosed(agent)) return null;
    const wait = this._park(agent);
    agent.ask = { askId: newAskId(), questions };
    this._setAgentStatus(agent, 'waiting');
    this._frames.send('design-question', this._questionFields(agent));
    try {
      return await wait;
    } finally {
      agent.ask = null;
    }
  }

  _questionFields(agent) {
    return {
      agentId: agent.id,
      askId: agent.ask.askId,
      job: agent.job,
      heading: `${agent.job} needs a decision`,
      questions: structuredClone(agent.ask.questions),
    };
  }

  async _globalSlot(agent = null) {
    const signal = this._waitSignal(agent);
    if (signal.aborted) return false;
    try {
      await this._deps.acquireGlobal({ signal });
    } catch (err) {
      if (signal.aborted) return false;
      throw err;
    }
    if (signal.aborted) { this._releaseGlobal(); return false; }
    const t = performance.now();
    const wait = this._nextSpawnAt - t;
    this._nextSpawnAt = Math.max(t, this._nextSpawnAt) + this._deps.staggerMs;
    if (wait > 0 && !(await this._sleep(wait, signal))) { this._releaseGlobal(); return false; }
    let open;
    try {
      open = await this._spendOpen();
    } catch (err) {
      this._releaseGlobal();
      throw err;
    }
    if (signal.aborted) { this._releaseGlobal(); return false; }
    if (!open) {
      this._releaseGlobal();
      this._halt('paused', 'total-limit');
      return false;
    }
    return true;
  }

  async _spendOpen() {
    if (this._deps.budgetStatus().blocked) return false;
    const projectDir = this._projectDir;
    const gate = await this._deps.teamTotalGate({ projectDir }, { discover: projectDir ? teamRunDiscover(null, projectDir) : false });
    if (gate?.blocked) return false;
    return !this._capReached();
  }

  _capReached() {
    return this._cap != null && this._spent() >= this._cap;
  }

  _spent() {
    let live = 0;
    for (const a of this._running) {
      const est = a.meter.snapshot().estimatedUsd;
      if (Number.isFinite(est)) live += est;
    }
    return this._costUsd + live;
  }

  _waitSignal(agent) {
    const halt = this._haltCtl.signal;
    return agent?.stopCtl ? AbortSignal.any([halt, agent.stopCtl.signal]) : halt;
  }

  _releaseGlobal() {
    try { this._deps.releaseGlobal(); } catch (err) { console.error(`[design] global slot release failed: ${errText(err)}`); }
  }

  _sleep(ms, signal = this._haltCtl.signal) {
    if (signal.aborted) return Promise.resolve(false);
    if (!(ms > 0)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const onAbort = () => { clearTimeout(timer); resolve(false); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(true); }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async _spawnOnce(agent, prompt, stage, onReceive = null) {
    const bookedBefore = agent.meter.snapshot().costUsd ?? 0;
    const controller = new AbortController();
    agent.controller = controller;
    this._running.add(agent);
    this._liveChanged();
    let session = false;
    let received = false;
    let receiveErr = null;
    const resumed = Boolean(agent.sessionId);
    let restarted = false;
    const onFresh = () => { if (resumed) restarted = true; };
    const bundle = agent.role === 'builder' && this._offHook();
    let staged = false;
    const receive = () => {
      if (received || controller.signal.aborted) return;
      received = true;
      try {
        onReceive?.();
      } catch (e) {
        receiveErr = e;
        controller.abort();
      }
    };
    const stream = createAgentStream({
      agentId: agent.id,
      role: agent.role,
      sectionId: agent.sectionId,
      cwd: agent.cwd,
      workDir: this._workDir,
      realWorkDir: this._realWorkDir,
      live: this._engineRow.live,
      drafts: this._drafts,
      meter: agent.meter,
      readDisk: (rel) => this._readWork(rel),
      on: {
        status: (s) => this._setAgentStatus(agent, s),
        tool: (t) => { agent.tool = t; this._emitAgent(agent); },
        file: (path, text, rev) => this._fileFrame(path, text, rev),
        usage: () => this._afterCost(agent),
        book: (usd) => this._book(agent, usd),
        session: (id) => { session = true; this._setSession(agent, id); },
      },
    });
    let err = null;
    try {
      if (this._waitSignal(agent).aborted) controller.abort();
      else {
        if (bundle) {
          staged = true;
          stageReadBundle({ designId: this.designId, sectionId: agent.sectionId });
        }
        await this._deps.runClaude(this._processOptions(agent, prompt, stage, controller.signal, stream, receive, onFresh));
      }
    } catch (e) {
      err = e;
    } finally {
      try {
        stream.finish();
        if (!stream.sawResult()) this._book(agent, agent.meter.settleCut());
        this._bookUpstream(agent, (agent.meter.snapshot().costUsd ?? 0) - bookedBefore);
      } finally {
        // Why: A booking above can throw: without this finally its machine slot stays taken and builds wait.
        if (staged) {
          try {
            removeReadBundle({ designId: this.designId, sectionId: agent.sectionId });
          } catch (e) {
            console.error(`[design] build ${this.id}: read bundle of ${agent.sectionId} not removed: ${errText(e)}`);
          }
        }
        agent.controller = null;
        this._running.delete(agent);
        this._releaseGlobal();
        this._liveChanged();
      }
    }
    const m = this._costOf(agent);
    updateAgent(agent.id, { costUsd: m.costUsd, costKnown: m.costKnown, tokens: this._rowTokens(agent, m) });
    await this._watcher?.rescan();
    if (receiveErr) throw receiveErr;
    const line = stream.summary();
    if (line) agent.summary = line;
    const subtype = stream.resultSubtype();
    if (controller.signal.aborted && !stream.sawResult()) return { aborted: true, subtype, err: null, session, restarted };
    if (controller.signal.aborted && err?.name === 'AbortError') err = null;
    return { aborted: false, subtype, err, session, restarted };
  }

  _processOptions(agent, prompt, stage, signal, stream, receive = null, onFresh = null) {
    const maxBudgetUsd = processBudgetUsd({
      remainingUsd: this._cap == null ? null : this._cap - this._spent(),
      sessionTotalUsd: agent.meter.sessionTotalUsd(),
      listPriced: this._deps.isListPriced(agent.model),
    });
    const opts = designSpawnOptions({
      role: agent.role,
      stage,
      engine: this._engine,
      row: this._engineRow,
      bridgedInfo: bridgedModelInfo(agent.model),
      kind: this._design.kind,
      pictures: agent.role === 'lead' && Boolean(this._desk),
      sound: agent.role === 'lead' && this._soundOn,
      agentId: agent.id,
      buildId: this.id,
      designId: this.designId,
      sectionId: agent.sectionId,
      projectDir: this._projectDir,
      prompt,
      model: agent.model,
      effort: agent.effort,
      resumeSessionId: agent.sessionId,
      maxBudgetUsd,
      denyRules: this._denyRules,
      signal,
      onEvent: (evt) => {
        if (receive && evt?.parentId == null && (evt?.type === 'session' || (evt?.type === 'usage' && evt.phase === 'start'))) receive();
        if (onFresh && evt?.type === 'stderr' && evt.sessionGone === true) onFresh();
        if (evt?.type === 'session' && evt.init === true && evt.parentId == null && typeof evt.model === 'string' && evt.model) {
          agent.sessionModel = evt.model;
        }
        stream.onEvent(evt);
        if (evt?.type === 'toolResult' && evt.parentId == null) void this._watcher?.rescan();
      },
      mock: this._deps.mock,
    });
    return opts;
  }

  _book(agent, usd, { upstream = false } = {}) {
    if (usd > 0) {
      if (upstream) agent.extraUsd += usd;
      this._costUsd += usd;
      recordDesignCostDelta({
        designId: this.designId, buildId: this.id, agentId: agent.id, amountUsd: usd,
        model: agent.model ?? agent.sessionModel ?? null, tsMs: this._deps.now(),
      });
      const m = this._costOf(agent);
      updateAgent(agent.id, { costUsd: m.costUsd, costKnown: m.costKnown, tokens: this._rowTokens(agent, m) });
      updateBuild(this.id, { costUsd: this._costUsd });
    }
    this._afterCost(agent);
  }

  _bookPicture({ costUsd, model } = {}) {
    if (typeof costUsd === 'number' && costUsd > 0) {
      this._costUsd += costUsd;
      recordDesignCostDelta({
        designId: this.designId, buildId: this.id, agentId: null, amountUsd: costUsd, model: model ?? null, tsMs: this._deps.now(),
      });
      updateBuild(this.id, { costUsd: this._costUsd });
    }
    this._emitBuild();
    if (this._capReached()) this._halt('paused', 'total-limit');
  }

  _bookSound(usd, model) {
    this._bookPicture({ costUsd: usd, model });
  }

  // Why: Forget the tag at every exit and before booking, or the same cost can be counted twice.
  _bookUpstream(agent, bookedHere) {
    const up = bridgeCostFor(agent.id);
    forgetBridgeTag(agent.id);
    if (!up) return;
    const extra = Number(up.costUsd) - (Number.isFinite(bookedHere) ? bookedHere : 0);
    if (extra > 0) this._book(agent, extra, { upstream: true });
  }

  _afterCost(agent) {
    this._emitAgent(agent);
    this._emitBuild();
    if (this._capReached()) this._halt('paused', 'total-limit');
  }

  _costOf(agent) {
    const m = agent.meter.snapshot();
    let costUsd = m.costUsd ?? agent.seedUsd ?? null;
    if (agent.extraUsd > 0) costUsd = (costUsd ?? 0) + agent.extraUsd;
    const costKnown = m.costKnown && agent.knownBefore !== false;
    return costUsd === m.costUsd && costKnown === m.costKnown ? m : { ...m, costUsd, costKnown };
  }

  _rowTokens(agent, m = this._costOf(agent)) {
    return { ...m.tokens, sessionUsd: agent.meter.sessionTotalUsd() };
  }

  _setSession(agent, id) {
    const next = id || null;
    if (next === agent.sessionId) return;
    agent.sessionId = next;
    updateAgent(agent.id, { sessionId: next });
  }

  _newAgent({ role, sectionId, job, model, effort, cwd }) {
    const row = createAgent({ buildId: this.id, role, sectionId, job, engine: this._engine, model, effort });
    const agent = {
      id: row.id, role, sectionId, job, model, effort, cwd, status: row.status,
      sessionId: null, sessionModel: null, tool: null, error: null, asks: 0, ask: null, noMoreQuestions: false,
      firstPrompt: null, summary: '', extraUsd: 0,
      seedUsd: null, knownBefore: true,
      stopKind: null, stopCtl: new AbortController(), waiter: null, lostOnce: false, retried: false, controller: null,
      meter: createAgentMeter({ model, engine: this._engine }),
    };
    this._agents.push(agent);
    this._emitAgent(agent);
    return agent;
  }

  _reopenAgent(agent, job, status = 'starting') {
    const prev = agent.status;
    agent.job = job;
    agent.status = status;
    agent.error = null;
    agent.tool = null;
    updateAgent(agent.id, { job, status, error: null, endedAt: null });
    this._emitAgent(agent);
    this._waitingChanged(prev, status);
  }

  _setAgentStatus(agent, status) {
    if (!status || agent.status === status) return;
    const prev = agent.status;
    agent.status = status;
    updateAgent(agent.id, { status });
    this._emitAgent(agent);
    this._waitingChanged(prev, status);
  }

  _endAgent(agent, status) {
    const prev = agent.status;
    agent.status = status;
    agent.tool = null;
    const m = this._costOf(agent);
    updateAgent(agent.id, {
      status, error: agent.error, costUsd: m.costUsd, costKnown: m.costKnown, tokens: this._rowTokens(agent, m),
      endedAt: iso(this._deps.now()),
    });
    this._emitAgent(agent);
    this._waitingChanged(prev, status);
  }

  _waitingChanged(prev, next) {
    if ((prev === 'waiting') === (next === 'waiting')) return;
    this._emitBuild();
    this._frames.flush();
  }

  _agentFields(agent) {
    const m = this._costOf(agent);
    return {
      agentId: agent.id,
      role: agent.role,
      job: agent.job,
      sectionId: agent.sectionId,
      status: agent.status,
      engine: this._engine,
      model: agent.model ?? agent.sessionModel ?? null,
      tool: agent.tool ? { ...agent.tool } : null,
      tokens: m.tokens,
      costUsd: m.costUsd,
      estimatedUsd: m.estimatedUsd,
      costKnown: m.costKnown,
      error: agent.error,
    };
  }

  _emitAgent(agent) { this._frames.agent(agent.id, this._agentFields(agent)); }

  _stats() {
    let estimatedUsd = 0;
    let costKnown = true;
    for (const a of this._agents) {
      const m = this._costOf(a);
      if (Number.isFinite(m.estimatedUsd)) estimatedUsd += m.estimatedUsd;
      if (!m.costKnown) costKnown = false;
    }
    const started = Date.parse(this._row.startedAt);
    const now = this._endedMs ?? this._deps.now();
    return {
      agentsNow: this._running.size,
      agentsTotal: this._agents.length,
      sectionsDone: this._sections.filter((s) => s.status === 'done').length,
      sectionsPlanned: this._sections.length,
      failed: this._sections.filter((s) => s.status === 'failed').length,
      layers: this._layerCount(),
      costUsd: this._costUsd,
      estimatedUsd,
      costKnown,
      elapsedMs: Number.isFinite(started) ? Math.max(0, now - started) : 0,
    };
  }

  _layerCount() {
    let n = 0;
    for (const v of this._layers.values()) n += v;
    return n;
  }

  _buildFields() {
    return { status: this._status, round: this.round, kind: this.kind, reason: this._reason, waiting: this.waitingCount, stats: this._stats() };
  }

  _emitBuild() { this._frames.build(this._buildFields()); }

  _setStatus(status) {
    if (this._status === status) return;
    this._status = status;
    updateBuild(this.id, { status });
    this._frames.flush();
    this._emitBuild();
  }

  _fileFrame(path, text, rev) {
    const c = classifyDraftPath(path);
    if (!c || rev == null) return;
    const t = typeof text === 'string' ? text : '';
    if (c.sectionId && c.part === 'html') this._layers.set(path, countLayers(t));
    this._frames.file({ path, sectionId: c.sectionId, part: c.part, rev, text: t });
  }

  _readWork(rel) {
    return readConfined(this._workDir, rel);
  }

  _send(frame) {
    try { this.emit('frame', frame); } catch (err) {
      console.error(`[design] ${frame.type} listener of ${this.id} failed: ${errText(err)}`);
    }
  }

  _liveChanged() {
    const n = this._running.size;
    if (n === this._lastLive) return;
    this._lastLive = n;
    try { this._deps.onLiveChange(); } catch (err) { console.error(`[design] onLiveChange failed: ${errText(err)}`); }
  }

  _halt(status, reason) {
    if (this._settled) return;
    if (!this._end) this._end = { status, reason };
    this._abortAll();
  }

  _abortAll() {
    this._haltCtl.abort();
    for (const a of this._running) a.controller?.abort();
    for (const a of this._agents) this._wake(a, null);
    this._closeDesk();
  }

  _park(agent) {
    if (this._waitClosed(agent)) return Promise.resolve(null);
    return new Promise((resolve) => { agent.waiter = resolve; });
  }

  _waitClosed(agent) {
    return this._haltCtl.signal.aborted || Boolean(agent.stopKind) || Boolean(agent.stopCtl?.signal.aborted);
  }

  _wake(agent, value) {
    const resolve = agent.waiter;
    if (!resolve) return false;
    agent.waiter = null;
    resolve(value);
    return true;
  }

  _settleHalt() { return this._settle(this._end.status, this._end.reason); }

  _settle(status, reason) {
    this._closeDesk();
    this._closeWatcher();
    const endedMs = this._deps.now();
    const kept = new Set();
    for (const a of this._agents) {
      if (TERMINAL_AGENT.has(a.status)) continue;
      if (status === 'paused' && a.status === 'waiting') {
        if (a.sectionId) kept.add(a.sectionId);
        continue;
      }
      this._endAgent(a, 'stopped');
    }
    const cut = this._sections.filter((s) => s.status === 'writing' && !kept.has(s.id));
    for (const s of cut) { s.status = 'stopped'; this._sectionFrame(s); }
    if (cut.length) this._writeCrew();
    this._drafts.flush();
    updateBuild(this.id, {
      status, reason, sections: this._sections, costUsd: this._costUsd, layers: this._layerCount(), endedAt: iso(endedMs),
    });
    this._status = status;
    this._reason = reason;
    this._endedMs = endedMs;
    this._settled = true;
    this._frames.flush();
    this._emitBuild();
  }
}
