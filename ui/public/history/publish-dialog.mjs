import { actionError, failedTitle } from '../action-errors.mjs';
import { jsonFetch, jsonResult } from '../http.mjs';
import { isGitRun } from '../run-kind.mjs';
import { ENDED_SET } from '../../../src/shared/run-status.mjs';
import { cardAlert, notify } from '../feedback.mjs';
import { guardModal } from '../modal-guard.mjs';
import { gitOn } from '../git-gate.mjs';
import { fillRemoteSelect } from './ship-it.mjs';
import { histWsMembers, prLive } from './pr-eligible.mjs';

const publishScope = (record) => (record.projectKey ? { projectKey: record.projectKey } : { projectDir: record.projectDir || '' });
const publishTarget = (m) => `${m.remote}/${m.branch}`;

export function createPublishDialog({ deps }) {
  const { hdCurrentRecord, hdRunOf, paintHdHead } = deps;

  let publishPaintGen = 0;

  async function paintHdPublish(screen, record, data) {
    const btn = screen.querySelector('.hd-publish');
    const note = screen.querySelector('.hd-published');
    if (!btn || !note) return;
    const gen = ++publishPaintGen;
    const single = record.target !== 'workspace';
    btn.dataset.scope = note.dataset.scope = single ? 'run' : 'workspace';
    const toCard = (members) => {
      const m = single && members[0] ? members[0] : null;
      const next = m ? { state: m.state === 'unpublished' || m.state === 'moved' ? m.state : 'published', remote: m.remote || '' } : null;
      const was = JSON.stringify(screen._headPublish || null);
      screen._headPublish = next;
      screen._headPublishMembers = m ? members : [];
      if (was !== JSON.stringify(next)) paintHdHead(screen, hdCurrentRecord(record), data);
    };
    const none = () => { btn.hidden = true; note.hidden = true; toCard([]); };
    if (!(gitOn() && isGitRun(hdRunOf(record, data)))) return none();
    const status = String((data && data.state && data.state.status) || record.status || '').toLowerCase();
    if (!ENDED_SET.has(status) || !record.id) return none();
    if ((record.sameAsSource && record.mergeBack?.merged === true) || data?.state?.branch?.mergeBack?.merged === true) return none();
    const { ok, data: d } = await jsonResult('GET', `/api/runs/${encodeURIComponent(record.id)}/publish?${new URLSearchParams(publishScope(record))}`);
    // Why: Reads overlap: an older answer that lands last would offer a push that is already done.
    if (gen !== publishPaintGen) return;
    const ws = record.target === 'workspace';
    const prOf = (m) => (ws ? histWsMembers(record).find((x) => x.memberKey === m.memberKey)?.pr : record.pr);
    const members = ok && Array.isArray(d.members) ? d.members.filter((m) => m && m.branch && m.state && m.state !== 'none'
      && !(m.state === 'unpublished' && prLive(prOf(m)))) : [];
    if (!members.length) return none();
    toCard(members);
    const pub = members.filter((m) => m.remote && m.state !== 'unpublished');
    if (pub.length) {
      note.textContent = record.target === 'workspace'
        ? `Published: ${pub.map((m) => `${m.name || m.memberKey} → ${publishTarget(m)}`).join(', ')}`
        : `Published to ${publishTarget(pub[0])}`;
    }
    note.hidden = !pub.length;
    const moved = members.some((m) => m.state === 'moved');
    if (!moved && !members.some((m) => m.state === 'unpublished')) { btn.hidden = true; return; }
    btn.textContent = moved ? 'Push changes' : 'Publish branch';
    btn.hidden = false;
    btn.onclick = () => openPublishModal(screen, record, data, members.filter((m) => m.state !== 'diverged'));
  }

  function openPublishModal(screen, record, data, members) {
    const modal = document.getElementById('publish-modal');
    if (!modal || !modal.classList.contains('hidden')) return;
    const q = (sel) => modal.querySelector(sel);
    const card = q('.publish-card');
    const okBtn = q('.publish-ok');
    const list = q('.publish-repos');
    const ws = record.target === 'workspace';
    list.replaceChildren();
    cardAlert(card, null);
    const rows = members.map((m) => {
      const el = document.createElement('div');
      el.className = 'publish-repo';
      if (m.memberKey) el.dataset.memberKey = m.memberKey;
      const head = document.createElement('label');
      head.className = 'publish-repo-head';
      const pick = document.createElement('input');
      pick.type = 'checkbox';
      pick.className = 'publish-pick';
      pick.checked = m.state !== 'published';
      pick.hidden = !ws;
      pick.setAttribute('aria-label', `Publish ${m.branch}`);
      const name = document.createElement('b');
      name.textContent = ws ? (m.name || m.memberKey) : '';
      const branch = document.createElement('span');
      branch.className = 'mono';
      branch.textContent = m.branch;
      head.append(pick, ...(ws ? [name] : []), branch);
      const wrap = document.createElement('label');
      wrap.className = 'publish-remote-wrap';
      wrap.hidden = true;
      const label = document.createElement('span');
      label.className = 'publish-remote-label';
      label.textContent = 'Push to';
      const selWrap = document.createElement('span');
      selWrap.className = 'select-wrap';
      const sel = document.createElement('select');
      sel.className = 'select publish-remote';
      selWrap.appendChild(sel);
      wrap.append(label, selWrap);
      const statusEl = document.createElement('div');
      statusEl.className = 'publish-status hint';
      statusEl.hidden = true;
      el.append(head, wrap, statusEl);
      list.appendChild(el);
      return { m, el, pick, wrap, sel, statusEl, done: false };
    });
    const picked = () => rows.filter((r) => r.pick.checked && !r.done);
    const okLabel = () => {
      const n = picked().length;
      okBtn.disabled = n === 0;
      const moved = picked().some((r) => r.m.state === 'moved');
      okBtn.textContent = n > 1 ? `${moved ? 'Push' : 'Publish'} ${n} branches` : (moved ? 'Push changes' : 'Publish');
    };
    for (const r of rows) r.pick.onchange = okLabel;
    okLabel();
    modal.classList.remove('hidden');
    okBtn.focus();

    let closed = false;
    const done = () => {
      if (closed) return;
      closed = true;
      modal.classList.add('hidden');
      okBtn.removeEventListener('click', onOk);
      q('.publish-cancel').removeEventListener('click', onCancel);
    };
    let pushing = false;
    const guard = guardModal(modal, { kind: 'form', close: done, stops: () => pushing });
    guard.opened();
    const onCancel = () => guard.cancel();

    const onOk = async () => {
      const batch = picked();
      if (!batch.length) return;
      okBtn.disabled = true;
      cardAlert(card, null);
      pushing = true;
      let failed = 0;
      let lost = false;
      for (const r of batch) {
        if (closed) break;
        r.statusEl.hidden = false;
        r.statusEl.textContent = 'Pushing…';
        const body = { ...publishScope(record), ...(record.projectDir ? { projectDir: record.projectDir } : {}),
          ...(r.m.memberKey ? { memberKey: r.m.memberKey } : {}), ...(r.wrap.hidden ? {} : { pushRemote: r.sel.value }) };
        try {
          const dd = await jsonFetch('POST', `/api/runs/${encodeURIComponent(record.id)}/publish`, body);
          r.done = true;
          guard.fill(() => { r.pick.checked = false; r.el.dataset.dirtyIgnore = ''; });
          r.statusEl.textContent = dd.upToDate ? `Already up to date on ${dd.remote}.` : `Pushed to ${dd.remote}/${dd.branch}.`;
        } catch (e) {
          failed += 1;
          if (e.status === 0) lost = true;
          r.statusEl.textContent = `${failedTitle(e, 'Could not push', 'It may not have been pushed')}: ${e.message}`;
          const what = ws ? r.m.name || r.m.memberKey : r.m.branch;
          if (closed) notify(actionError(`push ${what}`, e, { next: 'Fix the cause and publish again.', lost: `${what} may not have been pushed` }));
        }
      }
      pushing = false;
      paintHdPublish(screen, record, data);
      if (closed) return;
      if (!failed) { done(); return; }
      const count = `${failed} of ${batch.length} branch${batch.length === 1 ? '' : 'es'}`;
      cardAlert(card, lost ? { title: 'It may not have been published', detail: `${count} may not have been pushed. Retry once the connection is back.` }
        : { title: 'Not published', detail: `${count} could not be pushed. Fix the cause and retry.` });
      okLabel();
    };
    okBtn.addEventListener('click', onOk);
    q('.publish-cancel').addEventListener('click', onCancel);

    for (const r of rows) {
      const qs = new URLSearchParams({ id: record.id, ...publishScope(record), ...(r.m.memberKey ? { memberKey: r.m.memberKey } : {}) });
      void jsonResult('GET', `/api/pr/remotes?${qs}`).then(({ ok, data: d }) => {
        const remotes = ok && Array.isArray(d.remotes) ? d.remotes.filter((x) => x && x.name) : [];
        if (closed || !remotes.length) return;
        const chosen = r.m.remote && remotes.some((x) => x.name === r.m.remote) ? r.m.remote : (d.defaults || {}).pushRemote;
        guard.fill(() => fillRemoteSelect(r.sel, remotes, chosen));
        r.wrap.hidden = false;
      });
    }
  }

  return {
    paintHdPublish, openPublishModal,
  };
}
