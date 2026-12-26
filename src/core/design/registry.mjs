import { claimRunDir, shareFailureReason } from '../agent-pool.mjs';
import { withBillTo } from '../billing.mjs';
import { budgetStatus } from '../cost-budget.mjs';
import { DesignBuild, DesignRefusal } from './build.mjs';
import { designBuildModels } from './chat-thread.mjs';
import { designEngineFor, designEngineGate } from './engines.mjs';
import { designRoleRefusalNow, warmDesignAuth } from './spawn-options.mjs';
import { DesignError } from './ids.mjs';
import { readConfined } from './assemble.mjs';
import { designCaps } from './limits.mjs';
import { closeToWorca, designDir, designWorkDir, distDir, madeKeptDir, versionsDir } from './paths.mjs';
import { validatePlan } from './plan.mjs';
import { pinsBlock } from './prompts.mjs';
import { createSemaphore } from './semaphore.mjs';
import { closeBuildRow } from './recover.mjs';
import { OPEN_BUILD_STATUSES, getBuild, getDesign, listAgents, listOpenBuilds, updateDesign } from './store.mjs';
import { errText } from '../../shared/error-text.mjs';

const OWNER_CACHE_MAX = 5000;
const DRAINING = 'worca is stopping: start this again once it is back';
export const RESTORE_RUNNING = 'A restore is running: try again in a moment';
export const ROUND_STARTING = 'A round is starting: try again in a moment';
const OPEN_BUILD = 'This design already has a build open: continue or stop it first';
const PERSON_BUSY = 'You already have a build running: stop it or wait for it.';

const noop = () => {};
const isText = (v) => typeof v === 'string' && v.trim() !== '';

const visible = (createdBy, viewer) => viewer == null || !createdBy || createdBy === viewer;

function refusalOf(err) {
  if (err instanceof DesignRefusal || (err instanceof Error && Number.isInteger(err.status))) return err;
  if (err instanceof DesignError) {
    if (err.code === 'CONFLICT') return new DesignRefusal(409, 'A build is already running');
    if (err.code === 'NOT_FOUND') return new DesignRefusal(404, err.message);
    if (err.code === 'BAD_REQUEST') return new DesignRefusal(422, err.message);
  }
  const out = new DesignRefusal(500, errText(err));
  out.cause = err;
  return out;
}

function openBuildRefusal(design) {
  const current = design?.currentBuild ? getBuild(design.currentBuild) : null;
  return current && OPEN_BUILD_STATUSES.includes(current.status) ? new DesignRefusal(409, OPEN_BUILD) : null;
}

function gateEngine(design, engine, allowed) {
  const unset = designRoleRefusalNow({ engine, design });
  if (unset) throw new DesignRefusal(409, unset.message, unset.code);
  const r = designEngineGate({ engine, allowed, design, models: designBuildModels({ ...design, engine }) });
  if (!r.ok) throw new DesignRefusal(409, r.error, r.code);
}

function planOnDisk(design) {
  const text = readConfined(designWorkDir(design.id), 'plan.json');
  if (text === null) return null;
  const check = validatePlan(text, { kind: design.kind });
  return check.ok ? check.plan : null;
}

function tokenCounts(tokens) {
  if (!tokens) return tokens;
  const counts = { ...tokens };
  delete counts.sessionUsd;
  return counts;
}

function recordCopy(s) {
  const out = { ...s, parts: Array.isArray(s.parts) ? [...s.parts] : [] };
  delete out.todo;
  delete out.unbuiltAdd;
  delete out.regrow;
  return out;
}

function rowSnapshot(row, design) {
  const records = (Array.isArray(row.sections) ? row.sections : []).map(recordCopy);
  const agents = listAgents(row.id);
  const plan = records.length ? planOnDisk(design) : null;
  const lead = agents.find((a) => a.role === 'lead');
  const applied = row.kind === 'change' && Boolean(lead) && (lead.status === 'done' || lead.job === 'Integrate');
  const started = Date.parse(row.startedAt);
  const ended = Date.parse(row.endedAt);
  const end = Number.isFinite(ended) ? ended : Date.now();
  return {
    type: 'design-snapshot',
    designId: row.designId,
    buildId: row.id,
    seq: 0,
    ts: Date.now(),
    build: {
      status: row.status,
      round: row.round,
      kind: row.kind,
      reason: row.reason,
      waiting: agents.filter((a) => a.status === 'waiting').length,
      stats: {
        agentsNow: 0,
        agentsTotal: row.agentsTotal,
        sectionsDone: records.filter((s) => s.status === 'done').length,
        sectionsPlanned: records.length,
        failed: records.filter((s) => s.status === 'failed').length,
        layers: row.layers,
        costUsd: row.costUsd,
        estimatedUsd: 0,
        costKnown: agents.every((a) => a.costKnown),
        elapsedMs: Number.isFinite(started) ? Math.max(0, end - started) : 0,
      },
    },
    plan: { planRev: plan ? (applied ? 2 : 1) : 0, canvas: plan ? { ...plan.canvas } : null, sections: records.map(recordCopy) },
    agents: agents.map((a) => ({
      agentId: a.id,
      role: a.role,
      job: a.job,
      sectionId: a.sectionId,
      status: a.status,
      engine: a.engine,
      model: a.model ?? null,
      tool: null,
      tokens: tokenCounts(a.tokens),
      costUsd: a.costUsd,
      estimatedUsd: null,
      costKnown: a.costKnown,
      error: a.error,
    })),
    sections: records,
    questions: [],
    drafts: [],
    sound: null,
  };
}

class DesignBuilds {
  constructor({ broadcast, caps, personOf, draining, onLiveChange, globalCap, deps, claimDir }) {
    this._broadcast = typeof broadcast === 'function' ? broadcast : noop;
    this._caps = caps;
    this._personOf = personOf;
    this._draining = typeof draining === 'function' ? draining : () => false;
    this._onLiveChange = typeof onLiveChange === 'function' ? onLiveChange : noop;
    this._deps = deps && typeof deps === 'object' ? deps : {};
    this._claimDir = typeof claimDir === 'function' ? claimDir : claimRunDir;
    this._global = createSemaphore(globalCap);
    this._builds = new Map();
    this._owners = new Map();
    this._restoring = new Set();
    this._starting = new Map();
  }

  restoring(designId) {
    return this._restoring.has(designId);
  }

  starting(designId) {
    return this._starting.has(designId);
  }

  async whileRestoring(designId, fn) {
    if (this._restoring.has(designId)) throw new DesignRefusal(409, RESTORE_RUNNING);
    if (this._starting.has(designId)) throw new DesignRefusal(409, ROUND_STARTING);
    this._restoring.add(designId);
    try {
      return await fn();
    } finally {
      this._restoring.delete(designId);
    }
  }

  async whileStarting(designId, fn) {
    if (this._restoring.has(designId)) throw new DesignRefusal(409, RESTORE_RUNNING);
    const before = this._starting.get(designId);
    let settle;
    const tail = new Promise((res) => { settle = res; });
    this._starting.set(designId, { count: (before?.count ?? 0) + 1, tail });
    try {
      if (before) await before.tail;
      if (this._draining()) throw new DesignRefusal(503, DRAINING);
      const design = getDesign(designId);
      if (!design) throw new DesignRefusal(404, 'design not found');
      const open = openBuildRefusal(design);
      if (open) throw open;
      return await fn();
    } finally {
      settle();
      const now = this._starting.get(designId);
      if (now.count > 1) this._starting.set(designId, { count: now.count - 1, tail: now.tail }); else this._starting.delete(designId);
    }
  }

  claim(designId, { owner } = {}) {
    try {
      // Why: Group write here would let an agent rename work/ or versions/ and plant a link in its place.
      this._claimDir(designDir(designId), { owner, mode: 0o2750, sharedFallback: true });
      this._claimDir(designWorkDir(designId), { owner, sharedFallback: true });
      closeToWorca(distDir(designId));
      closeToWorca(versionsDir(designId));
      closeToWorca(madeKeptDir(designId));
    } catch (err) {
      throw new DesignRefusal(500, `Could not prepare this design's folder (${shareFailureReason(err)})`);
    }
  }

  async start({ designId, brief, instruction, sections, pins, needsLead, by } = {}) {
    if (this._draining()) throw new DesignRefusal(503, DRAINING);
    const seen = getDesign(designId);
    if (!seen) throw new DesignRefusal(404, 'design not found');
    await (this._deps.warmAuth ?? warmDesignAuth)(designEngineFor(seen).engine);
    if (this._draining()) throw new DesignRefusal(503, DRAINING);
    let design = getDesign(designId);
    if (!design) throw new DesignRefusal(404, 'design not found');
    const { engine, stored } = designEngineFor(design);
    gateEngine(design, engine, stored);
    const change = isText(instruction);
    if (!change && !isText(brief)) throw new DesignRefusal(422, 'A brief is required');
    const open = openBuildRefusal(design);
    if (open) throw open;
    if (this._restoring.has(designId)) throw new DesignRefusal(409, RESTORE_RUNNING);
    this._refuseBusy(by);
    if (Array.isArray(pins) && pins.length) {
      try {
        pinsBlock(pins, { planIds: planOnDisk(design)?.sections.map((s) => s.id) ?? [] });
      } catch (err) {
        throw new DesignRefusal(422, errText(err));
      }
    }
    if ((this._deps.budgetStatus ?? budgetStatus)().blocked) throw new DesignRefusal(403, 'total cost limit reached');
    this.claim(designId, { owner: design.createdBy ?? by });
    let build;
    try {
      if (!stored) design = updateDesign(designId, { engine });
      build = change
        ? DesignBuild.create({ design, kind: 'change', brief: instruction, sections, pins, needsLead, by, deps: this._buildDeps() })
        : DesignBuild.create({ design, kind: 'first', brief, by, deps: this._buildDeps() });
    } catch (err) {
      throw refusalOf(err);
    }
    this._wire(build);
    this._track(build, this._personOf(by), withBillTo(by, () => build.run(), { owner: design.createdBy ?? by }));
    return { buildId: build.id, round: build.round, kind: build.kind };
  }

  limits() {
    return { fast: this._caps.fast, calm: this._caps.calm };
  }

  get(buildId) {
    return this._builds.get(buildId)?.build ?? null;
  }

  live({ viewer } = {}) {
    const out = [];
    for (const row of listOpenBuilds()) {
      const design = getDesign(row.designId);
      if (!visible(design?.createdBy, viewer)) continue;
      const held = this._builds.get(row.id)?.build;
      out.push({
        designId: row.designId,
        buildId: row.id,
        title: design?.title ?? '',
        status: row.status,
        waiting: held ? held.waitingCount : listAgents(row.id).filter((a) => a.status === 'waiting').length,
      });
    }
    return out;
  }

  liveAgentCount() {
    let n = 0;
    for (const { build } of this._builds.values()) n += build.runningCount;
    return n;
  }

  pauseAll() {
    let n = 0;
    for (const { build } of this._builds.values()) if (build.pauseForDrain()) n += 1;
    return n;
  }

  busy() {
    return this._builds.size > 0;
  }

  async stopBuild(buildId) {
    const held = this._builds.get(buildId);
    if (held) {
      void held.build.stop('user');
      return;
    }
    const row = getBuild(buildId);
    if (row?.status !== 'paused') {
      if (!row || !OPEN_BUILD_STATUSES.includes(row.status)) return;
      try {
        closeBuildRow(row, { status: 'stopped', reason: 'user', agentStatus: 'stopped' });
      } catch (err) {
        throw refusalOf(err);
      }
      this._liveChanged();
      return;
    }
    let build;
    try {
      build = DesignBuild.rehydrate({ buildId, deps: this._buildDeps() });
    } catch (err) {
      throw refusalOf(err);
    }
    if (!build) return;
    this._wire(build);
    await this._track(build, null, build.stop('user')).done;
  }

  continueBuild({ designId, buildId, sections, by } = {}) {
    if (this._draining()) throw new DesignRefusal(503, DRAINING);
    const row = getBuild(buildId);
    if (!row || row.designId !== designId) throw new DesignRefusal(404, 'build not found');
    if (this._restoring.has(designId)) throw new DesignRefusal(409, RESTORE_RUNNING);
    if (this._starting.has(designId)) throw new DesignRefusal(409, ROUND_STARTING);
    if (this._builds.has(buildId)) throw new DesignRefusal(409, 'This build is running');
    const current = getDesign(designId);
    gateEngine(current, designEngineFor(current).engine, true);
    this._refuseBusy(by);
    const owner = getDesign(designId)?.createdBy ?? by;
    this.claim(designId, { owner });
    let build;
    let drive;
    try {
      build = DesignBuild.rehydrate({ buildId, deps: this._buildDeps() });
      if (!build) throw new DesignRefusal(404, 'build not found');
      this._wire(build);
      drive = withBillTo(by, () => build.continue({ sections }), { owner });
    } catch (err) {
      throw refusalOf(err);
    }
    this._track(build, this._personOf(by), drive);
    return { buildId };
  }

  snapshotFor(buildId, { viewer } = {}) {
    try {
      const held = this._builds.get(buildId)?.build;
      const row = held ? null : getBuild(buildId);
      const design = getDesign(held ? held.designId : row?.designId);
      if (!design || !visible(design.createdBy, viewer)) return null;
      return held ? held.snapshot() : rowSnapshot(row, design);
    } catch {
      return null;
    }
  }

  frameOwner(frame) {
    try {
      if (!frame || typeof frame.type !== 'string' || !frame.type.startsWith('design-')) return undefined;
      const id = frame.designId;
      if (typeof id !== 'string') return undefined;
      if (this._owners.has(id)) return this._owners.get(id);
      const design = getDesign(id);
      const owner = design ? design.createdBy || null : false;
      if (this._owners.size > OWNER_CACHE_MAX) this._owners.clear();
      this._owners.set(id, owner);
      return owner;
    } catch {
      return false;
    }
  }

  async settled() {
    while (this._builds.size) await Promise.all([...this._builds.values()].map((e) => e.done));
  }

  _refuseBusy(by) {
    const person = this._personOf(by);
    if (person && [...this._builds.values()].some((e) => e.person === person)) throw new DesignRefusal(409, PERSON_BUSY, 'person-busy');
    const cap = this._caps.global;
    if (this.liveAgentCount() >= cap) {
      throw new DesignRefusal(409, `worca is running ${cap} agents, its limit: try again when one ends.`, 'agents-full');
    }
  }

  _buildDeps() {
    const out = { ...this._deps };
    const own = {
      maxBuildersFor: (fast) => (fast ? this._caps.fast : this._caps.calm),
      acquireGlobal: ({ signal } = {}) => this._global.acquire({ signal }),
      releaseGlobal: () => this._global.release(),
    };
    for (const [k, v] of Object.entries(own)) if (out[k] === undefined) out[k] = v;
    out.onLiveChange = () => this._liveChanged();
    return out;
  }

  _wire(build) {
    build.on('frame', (frame) => this._broadcast(frame));
  }

  _track(build, person, drive) {
    const entry = { build, person: person ?? null, done: null };
    this._builds.set(build.id, entry);
    entry.done = Promise.resolve(drive).then(noop, noop).then(() => {
      if (this._builds.get(build.id) === entry) this._builds.delete(build.id);
      this._liveChanged();
    });
    return entry;
  }

  _liveChanged() {
    try { this._onLiveChange(); } catch (err) { console.error(`[design] onLiveChange failed: ${errText(err)}`); }
  }
}

export function createDesignBuilds({
  broadcast, caps = designCaps(), personOf = (by) => (by && by !== 'local' ? by : null), draining = () => false,
  onLiveChange = () => {}, globalCap = caps.global, deps = {}, claimDir = claimRunDir,
} = {}) {
  return new DesignBuilds({ broadcast, caps, personOf, draining, onLiveChange, globalCap, deps, claimDir });
}
