import { nightState, decideDelayMs, parseWindow, windowStartMs } from './activation.mjs';
import { kindLabel, pillText } from './labels.mjs';
import { andList } from '../text.mjs';

const MIN = 60_000;

function zoneOk(tz) {
  if (!tz) return false;
  try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }); return true; } catch { return false; }
}
export function zoneOf(config, localZone) {
  return zoneOk(config.timeZone) ? config.timeZone : (localZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
}
export function fmtHHMM(ms, tz) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz || undefined, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
}

function hoursOf(config) {
  const w = parseWindow(config.window);
  return w ? config.window.split('-') : null;
}

const SETTINGS_PLACE = ' in Settings › Away mode';

function statusLine(config, toggle, now, tz, localZone, surface, hereSince) {
  const where = surface === 'settings' ? '' : SETTINGS_PLACE;
  const fellBack = !!config.timeZone && !zoneOk(config.timeZone);
  const zoneTag = tz !== localZone || fellBack ? ` ${tz}` : '';
  const hours = hoursOf(config);
  if (toggle === 'off') return { status: 'paused', text: `Away mode is paused. worca answers nothing until you turn it back on${where}. (Marked runs wait too.)` };
  if (toggle === 'on') return { status: 'away-now', text: `Right now you count as away because you said "I'm away now". worca answers on every run until you click "I'm back"${where}.` };
  if (!hours) {
    const extra = config.graceMinutes != null ? `, or on a marked run after a question has waited ${config.graceMinutes} minutes` : '';
    return { status: 'no-hours', text: `No away hours are set. worca only answers when you click "I'm away now"${where}${extra}.` };
  }
  const cfg = { ...config, timeZone: tz };
  const start = windowStartMs(cfg.window, tz, now);
  if (start != null && Number.isFinite(hereSince) && hereSince >= start) return { status: 'here-now', text: `Right now it is ${fmtHHMM(now, tz)}${zoneTag}. You count as here because you said "I'm back". Your away hours apply again from ${hours[0]}.` };
  if (start != null) return { status: 'away-hours', text: `Right now it is ${fmtHHMM(now, tz)}${zoneTag}. You count as away (your away hours). They end at ${hours[1]}.` };
  return { status: 'here', text: `Right now it is ${fmtHHMM(now, tz)}${zoneTag}. You count as here. Next away hours start at ${hours[0]}.` };
}

function scheduleLines(config) {
  const hours = hoursOf(config);
  const lines = [];
  if (hours) {
    lines.push(config.enabled === true
      ? `From ${hours[0]} to ${hours[1]}, worca answers questions on all runs.`
      : `From ${hours[0]} to ${hours[1]}, worca answers questions on runs you marked. Other runs wait for you.`);
    lines.push(config.graceMinutes != null
      ? `Outside those hours, a marked run is answered once a question has waited ${config.graceMinutes} minutes. Unmarked runs always wait.`
      : 'Outside those hours, every run waits for you.');
  }
  return lines;
}

const LINE_FIELDS = { status: ['window', 'timeZone'], schedule: ['window', 'enabled'], byDay: ['graceMinutes'], kinds: ['neverDecide'], decider: ['deciderModel', 'deciderEffort'] };
const PROJECT_TAG = ' (this project)';

function deciderLine(config, modelLabel) {
  const id = typeof config.deciderModel === 'string' && config.deciderModel ? config.deciderModel : null;
  if (!id || config.strategy === 'weights') return null;
  const name = (typeof modelLabel === 'function' && modelLabel(id)) || id;
  return `worca weighs the options with ${name}${config.deciderEffort ? ` at ${config.deciderEffort} effort` : ''}.`;
}

export function describeAwayMode({ config, toggle = 'auto', now, localZone = null, projectName = null, projectFields = null, surface = 'settings', hereSince = null, modelLabel = null } = {}) {
  try {
    if (!config || typeof config !== 'object' || !Number.isFinite(now)) return { status: 'unknown', lines: ['Away mode settings could not be read.'] };
    const local = localZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const tz = zoneOf(config, local);
    const own = new Set(Array.isArray(projectFields) ? projectFields : []);
    const tag = (text, key) => (LINE_FIELDS[key].some((f) => own.has(f)) ? `${text}${PROJECT_TAG}` : text);
    const s = statusLine(config, toggle, now, tz, local, surface, hereSince);
    const sched = scheduleLines(config);
    const lines = [tag(s.text, 'status'), ...sched.map((l, i) => tag(l, i === 0 ? 'schedule' : 'byDay'))];
    const kinds = Array.isArray(config.neverDecide) ? config.neverDecide : [];
    if (kinds.length) lines.push(tag(`${andList(kinds.map(kindLabel))} always wait for you, even when you are away.`, 'kinds'));
    const decider = deciderLine(config, modelLabel);
    if (decider) lines.push(tag(decider, 'decider'));
    if (projectName) lines[0] = `For ${projectName}: ${lines[0]}`;
    return { status: s.status, lines };
  } catch {
    return { status: 'unknown', lines: ['Away mode settings could not be read.'] };
  }
}

export function describeRun({ config, toggle = 'auto', now, run = {}, localZone = null, hereSince = null } = {}) {
  try {
    if (run.done) return { state: 'never', pill: pillText('never'), reason: 'The run is over.' };
    if (!config || typeof config !== 'object') return { state: 'unknown', pill: '', reason: '' };
    const tz = zoneOf(config, localZone);
    const cfg = { ...config, timeZone: tz };
    const st = nightState({ config: cfg, toggle, optIn: run.optIn === true, override: run.override || 'auto', now, hereSince });
    if (run.override === 'off') return { state: 'never', pill: pillText('never'), reason: 'You set this run to "Never on this run".' };
    if (run.waiting === true && !run.openedAt) return { state: 'wait', pill: pillText('wait'), reason: 'This question waits for you, even while you are away.' };
    if (!st.eligible) return { state: 'wait', pill: pillText('wait'), reason: toggle === 'off' ? 'Away mode is paused.' : 'This run is not marked and your settings allow only marked runs.' };
    if (st.active) return { state: 'now', pill: pillText('now'), reason: run.override === 'on' ? 'You set this run to "Answer for me now".' : toggle === 'on' ? 'You said "I\'m away now".' : 'You are inside your away hours.' };
    const openedAt = run.openedAt ? Date.parse(run.openedAt) : now;
    if (st.graceOn) {
      const delay = decideDelayMs({ state: { ...st, wakeOn: false }, config: cfg, openedAt, now });
      if (delay != null && delay <= 0) return { state: 'now', pill: pillText('now'), reason: 'The question has waited long enough; worca is answering it.' };
      if (delay != null) return { state: 'after', pill: pillText('after', delay / MIN), minutes: Math.max(1, Math.round(delay / MIN)), reason: hoursOf(config) ? 'A marked run is answered by day once a question has waited long enough.' : 'A marked run is answered once a question has waited long enough.' };
    }
    if (!hoursOf(config)) return { state: 'wait', pill: pillText('wait'), reason: run.optIn === true ? 'Marked runs wait for you too, until you say you are away.' : 'Unmarked runs wait for you until you say you are away.' };
    return { state: 'wait', pill: pillText('wait'), reason: run.optIn === true ? 'You count as here, and your settings say marked runs wait by day too.' : 'You count as here, and unmarked runs wait for you by day.' };
  } catch {
    return { state: 'wait', pill: pillText('wait'), reason: 'Away mode settings could not be read.' };
  }
}

export function describeNewRun({ config, toggle = 'auto' } = {}) {
  if (!config) return '';
  if (toggle === 'off') return 'Away mode is paused: even a marked run waits for you until you turn it back on.';
  const hours = hoursOf(config);
  const n = config.graceMinutes;
  if (config.enabled === true) return `Your settings already allow every run while you are away.${n != null ? ` Marking adds the ${n}-minute rule${hours ? ' by day' : ''}.` : ''}`;
  const when = hours ? `Settings › Away mode: ${hours[0]}–${hours[1]}, or "I'm away now"` : 'Settings › Away mode: "I\'m away now"';
  return `While you are away (${when}), worca answers this run's questions.${n != null ? ` ${hours ? 'By day it' : 'It'} also answers once a question has waited ${n} minutes.` : ''}`;
}

export function describeChange(before, after, { toggle = 'auto', now, localZone = null } = {}) {
  const pick = (c) => describeAwayMode({ config: c, toggle, now, localZone }).lines.slice(1);
  return { before: pick(before), after: pick(after) };
}

const TURN_ON = 'Turn Away on to have worca answer waiting run questions for you now.';

export function describeAwayRow({ config, toggle = 'auto', now, localZone = null, hereSince = null } = {}) {
  const d = describeAwayMode({ config, toggle, now, localZone, hereSince });
  const hours = d.status === 'unknown' ? null : hoursOf(config);
  const here = { state: 'here', status: d.status, disabled: false };
  const away = { state: 'away', status: d.status, disabled: false };
  switch (d.status) {
    case 'here':
    case 'here-now': return { ...here, hint: `away at ${hours[0]}`, tip: `${d.lines[0]} ${TURN_ON}` };
    case 'no-hours': return { ...here, hint: '', tip: `No away hours are set. ${TURN_ON}` };
    case 'paused': return { ...here, hint: 'Away mode paused', tip: 'Away mode is paused. worca answers nothing. Turn Away on to have worca answer for you, or turn Away mode back on in Settings › Away mode.' };
    case 'away-now': return { ...away, hint: '', tip: 'You said you are away. worca answers waiting run questions for you until you turn Away off.' };
    case 'away-hours': return { ...away, hint: `until ${hours[1]}`, tip: `${d.lines[0]} Turn Away off to count as here until they end.` };
    default: return { ...here, status: 'unknown', hint: '', tip: d.lines[0], disabled: true };
  }
}
