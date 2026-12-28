import { failedTitle } from '../action-errors.mjs';
import { button, h } from '../dom.mjs';
import { setRunButton } from '../icons.mjs';
import { jsonResult, refusalText } from '../http.mjs';
import { isGitRun } from '../run-kind.mjs';
import { ENDED_SET } from '../../../src/shared/run-status.mjs';
import { baseCheckModel, newerBaseCheck } from '../base-check.mjs';
import { gitOn } from '../git-gate.mjs';
import { prStateOf } from './pr-eligible.mjs';
import { runScopeQuery } from '../page-util.mjs';
import { RD_TERMINAL } from '../runs/step-model.mjs';

export const BASE_PR_FINAL = new Set(['MERGED', 'CLOSED']);
export function hdBaseMembers(record, data) {
  const st = (data && data.state) || {};
  if (st.target === 'workspace') {
    const names = new Map((st.projects || []).map((p) => [p.projectKey, p.projectName]));
    const rows = new Map(((record && record.members) || []).map((m) => [m.memberKey, m]));
    return Object.entries(st.branches || {}).filter(([, br]) => br && br.feature && br.branchKept !== false && !br.branchDeleted)
      .filter(([key]) => !BASE_PR_FINAL.has(prStateOf(rows.get(key) && rows.get(key).pr)))
      .map(([key, br]) => ({ key, name: names.get(key) || key, rec: newerBaseCheck(br.baseCheck, rows.get(key) && rows.get(key).baseCheck),
        published: br.published || null, resolving: !!br.baseResolve, fixing: hdBaseFixing(br), prOpen: prStateOf(rows.get(key) && rows.get(key).pr) === 'OPEN' }));
  }
  const br = st.branch || {};
  if (BASE_PR_FINAL.has(prStateOf(record && record.pr))) return [];
  return br.feature && !br.branchDeleted ? [{ key: null, name: null, rec: newerBaseCheck(br.baseCheck, record && record.baseCheck),
    published: br.published || null, resolving: !!br.baseResolve, fixing: hdBaseFixing(br), prOpen: prStateOf(record && record.pr) === 'OPEN' }] : [];
}
const hdBaseFixing = (br) => !!(br.baseResolve && br.baseResolve.via === 'pipeline');

const BASE_AUTO_MS = 5 * 60_000;

export function baseCheckStale(rec, published) {
  if (!rec || !(Date.now() - Date.parse(rec.at || '') < BASE_AUTO_MS)) return true;
  if (!published || Date.parse(rec.at || '') > Date.parse(published.at || '')) return false;
  return published.sha && rec.headSha ? published.sha !== rec.headSha : Date.parse(published.at || '') > Date.parse(rec.at || '');
}

export async function baseAutoCheck(record, data) {
  const ws = data && data.state && data.state.target === 'workspace';
  const { ok, status, data: d } = await jsonResult('POST', `/api/runs/${encodeURIComponent(record.id)}/base-check?${runScopeQuery(record)}`, { auto: true });
  if (status === 409) return d.code === 'NOT_FINISHED' ? 'refused' : false;
  if (!ok || !Array.isArray(d.members)) return false;
  for (const x of d.members) hdBaseStore(data, ws ? x.projectKey : null, x.baseCheck);
  return true;
}

function hdBaseStore(data, key, rec) {
  const st = data && data.state; if (!st || !rec) return;
  const br = st.target === 'workspace' ? st.branches && st.branches[key] : st.branch;
  if (br) br.baseCheck = newerBaseCheck(rec, br.baseCheck);
}

function hdBaseMarkResolving(data, key) {
  const st = data && data.state; if (!st) return;
  const br = st.target === 'workspace' ? st.branches && st.branches[key] : st.branch;
  if (br && !br.baseResolve) br.baseResolve = { via: 'terminal' };
}

const BASE_ACTION_TITLE = { 'base-check': ['Could not check the branch', 'The branch may not have been checked'],
  'update-branch': ['Could not update the branch', 'The branch may not have been updated'],
  'resolve-pipeline': ['Could not start the resolve run', 'The resolve run may not have started'],
  'resolve-terminal': ['Could not open the terminal', 'The terminal may not have opened'] };

export function createBaseCheckItem({ deps }) {
  const { hdPipelineRun, hdCurrentRecord, hdRunOf, paintHdHead, paintHdPublish } = deps;

  function baseCheckReady(record) {
    const r = hdPipelineRun(record);
    return !r || (RD_TERMINAL.includes(r.status) && r.settled !== false);
  }

  function paintHdBase(screen, record, data) {
    const box = screen.querySelector('.hd-base-check');
    const list = box && box.querySelector('.hd-base-members');
    if (!box || !list) return;
    if (!gitOn()) { box.hidden = true; return; }
    if (hdBaseMsgsFor !== record.id) { hdBaseMsgs.clear(); hdBaseMsgsFor = record.id; }
    const status = String((data && data.state && data.state.status) || record.status || '').toLowerCase();
    const members = ENDED_SET.has(status) && record.id && gitOn() && isGitRun(hdRunOf(record, data)) ? hdBaseMembers(record, data) : [];
    const shown = members.filter((m) => hdBaseNeedsLine(m));
    box.hidden = !shown.length;
    box.dataset.scope = record.target === 'workspace' ? 'workspace' : 'run';
    list.replaceChildren(...shown.map((m) => hdBaseItem(screen, record, data, m)));
    if (box.dataset.scope === 'run' && deps.histDetailState && deps.histDetailState.screen === screen) paintHdHead(screen, hdCurrentRecord(record), data);
    if (members.length) hdBaseAuto(screen, record, data, members);
  }
  let hdBaseAutoFor = null;

  function hdBaseAuto(screen, record, data, members) {
    if (hdBaseAutoFor !== record.id) return;
    if (!members.some((m) => baseCheckStale(m.rec, m.published)) || !baseCheckReady(record)) return;
    hdBaseAutoFor = null;
    baseAutoCheck(record, data).then((stored) => {
      if (stored === 'refused') { hdBaseAutoFor = record.id; return; }
      if (stored === true && hdBaseMsgsFor === record.id) paintHdBase(screen, record, data);
    });
  }

  function hdBaseNeedsLine(m) {
    const st = baseCheckModel(m.rec).status;
    return !['none', 'up-to-date', 'no-branch'].includes(st) || m.resolving || hdBaseMsgs.has(m.key || '');
  }

  function hdBaseItem(screen, record, data, m) {
    const md = baseCheckModel(m.rec);
    const li = document.createElement('li');
    li.className = 'hd-base-member';
    if (m.key) li.dataset.memberKey = m.key;
    const el = (tag, cls, text) => h(document, tag, cls, text);
    if (m.name) li.append(el('span', 'hd-base-name mono', m.name));
    const pill = el('span', `hd-base-pill tone-${md.tone}`, md.label);
    if (md.when) pill.title = md.when;
    li.append(pill);
    const btn = (cls, text, show, fn) => {
      const b = button(document, text, { size: 'sm', cls, data: { minLevel: 'advanced' }, onClick: () => fn(b) });
      b.hidden = !show;
      return b;
    };
    const recheck = md.status === 'error' || m.resolving;
    const pipelineFix = btn('hd-base-pipeline', 'Resolve in a pipeline', md.canResolve && !m.prOpen && !m.fixing, (b) => hdBaseAction(screen, record, data, m, 'resolve-pipeline', b));
    setRunButton(pipelineFix, 'Resolve in a pipeline');
    li.append(
      btn('hd-base-update', 'Update branch', md.canUpdate, (b) => hdBaseAction(screen, record, data, m, 'update-branch', b)),
      pipelineFix,
      btn('hd-base-terminal', 'Resolve in a terminal', md.canResolve && !m.fixing, (b) => hdBaseAction(screen, record, data, m, 'resolve-terminal', b)),
      btn('hd-base-recheck', 'Re-check', recheck, (b) => hdBaseAction(screen, record, data, m, 'base-check', b)),
    );
    const msg = hdBaseMsgs.get(m.key || '');
    if (msg) li.append(el('span', `hd-base-msg hint${msg.err ? ' hd-base-msg-err' : ''}`, msg.text));
    if (md.files.length) {
      const ul = el('ul', 'hd-base-files mono');
      ul.append(...md.files.map((f) => el('li', '', f)), ...(md.more ? [el('li', 'hint', `…and ${md.more} more`)] : []));
      li.append(ul);
    }
    return li;
  }

  const hdBaseMsgs = new Map();
  let hdBaseMsgsFor = null;

  async function hdBaseAction(screen, record, data, m, action, button) {
    button.disabled = true;
    const say = (text, err = false) => hdBaseMsgs.set(m.key || '', { text, err });
    hdBaseMsgs.delete(m.key || '');
    try {
      const qs = runScopeQuery(record);
      const body = { ...(m.key ? { member: m.key } : {}), ...(action === 'resolve-terminal' ? { cols: 100, rows: 30 } : {}) };
      const { ok, status, data: d } = await jsonResult('POST', `/api/runs/${encodeURIComponent(record.id)}/${action}?${qs}`, body);
      if (d && d.baseCheck) hdBaseStore(data, m.key, d.baseCheck);
      if (!ok) throw new Error(refusalText(status, d));
      if (action === 'base-check') {
        for (const x of d.members || []) hdBaseStore(data, m.key ? x.projectKey : null, x.baseCheck);
        const s = d.settled && Object.values(d.settled)[0];
        if (s && s.push) say(s.push.pushed ? `Resolved and pushed to ${s.push.remote}.` : s.push.error ? `Resolved; the push failed: ${s.push.error}` : 'Resolved.', !!s.push.error);
      }
      if (action === 'update-branch') {
        const p = d.push || {};
        say(p.pushed ? `Merged and pushed to ${p.remote}.` : p.error ? `Merged; the push failed: ${p.error}` : 'Merged locally (the branch is not published).', !!p.error);
      }
      if (action === 'resolve-pipeline' && d.runId) { location.hash = `running/${d.runId}`; return; }
      if (action === 'resolve-terminal' && d.session) {
        hdBaseMarkResolving(data, m.key);
        say(`Merge started: ${(d.conflicts || []).length} conflicting file(s). Commit it in the terminal, then Re-check.`);
        deps.toolPanel?.showSession(d.session.id);
      }
    } catch (err) {
      say(`${failedTitle(err.message, ...BASE_ACTION_TITLE[action])}: ${err.message}`, true);
    } finally {
      button.disabled = false;
      paintHdBase(screen, record, data);
      if (action === 'update-branch' || action === 'base-check') paintHdPublish(screen, record, data);
    }
  }

  return {
    baseCheckReady, paintHdBase, hdBaseNeedsLine, hdBaseMsgs, hdBaseAction,
    get hdBaseAutoFor() { return hdBaseAutoFor; }, set hdBaseAutoFor(v) { hdBaseAutoFor = v; },
    get hdBaseMsgsFor() { return hdBaseMsgsFor; },
  };
}
