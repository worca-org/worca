import { effectiveNightConfig, nightLayers } from '../night/effective.mjs';
import { resolveNightConfig, NIGHT_TOGGLES } from '../night/config.mjs';
import { nightModeSettings, nightModeToggle, nightModeHereSince, nightModeToggleFor, nightModeHereSinceFor, setNightModeToggle, setNightMode, assertNightModeToggleInput } from '../settings.mjs';
import { writeNightModePrefs } from '../config.mjs';
import { listProjects } from '../projects.mjs';
import { projectKey as storeKey } from '../store.mjs';
import { describeAwayMode, describeRun } from '../../shared/away-mode/describe.mjs';
import { pillText } from '../../shared/away-mode/labels.mjs';
import { ENDED_SET, PARKED_SET } from '../../shared/run-status.mjs';
import { createAwayChangeValidator } from './away-proposal.mjs';

const safe = (fn, dflt) => () => { try { return fn() ?? dflt; } catch { return dflt; } };

function runLine({ config, toggle, hereSince, now, row, live }) {
  const status = String((live && live.status) || (row && row.status) || '');
  if (ENDED_SET.has(status)) return { state: 'never', pill: pillText('never'), reason: 'The run is over.' };
  if (PARKED_SET.has(status)) return { state: 'wait', pill: pillText('wait'), reason: 'The run is paused; nothing is answered until it is resumed.' };
  if (live && live.night) {
    const r = describeRun({ config, toggle, hereSince, now, run: { ...live.night, waiting: live.waiting === true, done: false } });
    return { state: r.state, pill: r.pill, reason: r.reason, ...(r.minutes != null ? { answersAfterMin: r.minutes } : {}) };
  }
  return { state: 'unknown', pill: '', reason: 'worca cannot see this run from here; its run page shows whether worca answers its waiting question.' };
}

export function awayAnswersQuestion(entry, { now = Date.now(), effective = effectiveNightConfig,
  toggleFor = nightModeToggleFor, hereSinceFor = nightModeHereSinceFor } = {}) {
  const night = entry && entry.orch && entry.orch.state ? entry.orch.state.night : null;
  if (!night || typeof night !== 'object') return false;
  try {
    const owner = (typeof entry.orch.awayOwner === 'function' ? entry.orch.awayOwner() : null) ?? null;
    const state = describeRun({ config: effective(entry.projectDir).config, toggle: toggleFor(owner), hereSince: hereSinceFor(owner), now,
      run: { ...night, waiting: true, done: false } }).state;
    return state === 'now' || state === 'after';
  } catch { return false; }
}

export function createAwayReader({ userLayer, toggle, hereSince = () => null, effective, projects, now = Date.now, keyOf = null }) {
  const findProject = (list, key) => list.find((p) => p.key === key)
    || (keyOf ? list.find((p) => { try { return keyOf(p.path) === key; } catch { return false; } }) : null) || null;
  return async function readAwayMode({ projectKey = null, row = null, live = null } = {}) {
    const rowKey = row && typeof row.project_key === 'string' && !row.project_key.startsWith('workspaces/') ? row.project_key : null;
    const key = (live && live.projectKey) || rowKey || projectKey || null;
    const project = key ? findProject(await projects(), key) : null;
    if (key && !project && !row && !live) throw new Error(`unknown project "${key}"`);
    const dir = (live && live.projectDir) || (project && project.path) || null;
    const { config, sources } = dir ? effective(dir) : resolveNightConfig({ user: userLayer() });
    const t = toggle(); const at = now(); const hs = hereSince();
    const projectFields = dir ? Object.keys(sources).filter((f) => sources[f] === 'project') : null;
    const d = describeAwayMode({ config, toggle: t, hereSince: hs, now: at, projectName: project ? project.name : null, projectFields, surface: 'chat' });
    const out = { summary: d.lines, status: d.status, config, sources };
    if (row || live) out.run = runLine({ config, toggle: t, hereSince: hs, now: at, row, live });
    return out;
  };
}

// Why: The registry key and the key of runs and settings differ once a project's git root moved.
async function findProjectByKey(key) {
  const list = await listProjects();
  return list.find((p) => p.key === key)
    || list.find((p) => { try { return storeKey(p.path) === key; } catch { return false; } }) || null;
}
export const validateAwayChange = createAwayChangeValidator({
  layers: nightLayers,
  projectOf: findProjectByKey,
  toggle: safe(nightModeToggle, 'auto'), now: () => Date.now(),
});

export async function applyAwayChange(card) {
  const r = await validateAwayChange({ level: card.level, projectKey: card.projectKey, set: card.set, unset: card.unset });
  if (!r.ok) throw Object.assign(new Error(r.errors.join('; ')), { code: 'INVALID' });
  const patch = { ...r.card.set, __unset: r.card.unset };
  let dir = null;
  if (r.card.level === 'user') await setNightMode(patch);
  else {
    dir = ((await findProjectByKey(r.card.projectKey)) || {}).path || null;
    if (!dir) throw Object.assign(new Error(`unknown project "${r.card.projectKey}"`), { code: 'INVALID' });
    writeNightModePrefs(storeKey(dir), patch);
  }
  const { config } = dir ? effectiveNightConfig(dir) : resolveNightConfig({ user: nightModeSettings() });
  return { ok: true, detail: describeAwayMode({ config, toggle: nightModeToggle(), hereSince: nightModeHereSince(), now: Date.now(), projectName: r.card.projectName, surface: 'chat' }).lines[0] };
}

export function defaultAwayDeps() {
  return { away: {
    read: createAwayReader({ userLayer: safe(nightModeSettings, {}), toggle: safe(nightModeToggle, 'auto'), hereSince: safe(nightModeHereSince, null), effective: effectiveNightConfig, projects: listProjects, keyOf: storeKey }),
    validateChange: validateAwayChange,
  } };
}

export function createAwaySwitch({ liveRun, runs, emitChanged, now = Date.now,
  setToggle = setNightModeToggle, readToggle = nightModeToggle, readHereSince = nightModeHereSince, userLayer = nightModeSettings, effective = effectiveNightConfig }) {
  return async function applyAwaySwitch(req, { actor = 'local' } = {}) {
    if (req && req.kind === 'global') {
      try { assertNightModeToggleInput(req.toggle); } catch { return { ok: false, error: `unknown status "${req.toggle}"` }; }
      await setToggle(req.toggle, { now: now() });
      emitChanged('settings-changed');
      // Why: A run that throws here must not keep the others from hearing of the switch.
      for (const e of runs.values()) { try { e.orch?.nightConfigChanged?.(); } catch {} }
      const { config } = resolveNightConfig({ user: userLayer() });
      return { ok: true, line: describeAwayMode({ config, toggle: readToggle(), hereSince: readHereSince(), now: now(), surface: 'chat' }).lines[0] };
    }
    if (req && req.kind === 'run') {
      if (!NIGHT_TOGGLES.includes(req.mode)) return { ok: false, error: `unknown mode "${req.mode}"` };
      const entry = liveRun(String(req.runId || ''));
      if (!entry || !entry.orch || typeof entry.orch.setNightOverride !== 'function') return { ok: false, error: ENDED_SET.has(String(req.status)) ? `the run is ${req.status}` : 'the run is not running on this machine' };
      try { entry.orch.setNightOverride(req.mode, actor); }
      catch (err) { return { ok: false, error: err?.code === 'NIGHT_NOT_LIVE' ? `the run is ${entry.orch.state?.status}` : (err?.message || String(err)) }; }
      const { config } = effective(entry.projectDir);
      const d = describeRun({ config, toggle: readToggle(), hereSince: readHereSince(), now: now(), run: entry.orch.state?.night || {} });
      return { ok: true, line: `on run ${entry.title || entry.id}: ${d.state === 'now' ? 'answering now' : d.pill || 'you answer'}` };
    }
    return { ok: false, error: 'unknown request' };
  };
}
