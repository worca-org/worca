import { failedTitle } from './action-errors.mjs';
import { renderRunsList } from './runs-list.mjs';
import { createRunsSelection, rangeKeys } from './runs-selection.mjs';
import { listKeyAction, LIST_FIELD, isMac } from './list-keys.mjs';
import { createListRove, paintBulkBar, navKey, bindPointerSelect, landOn, paintLanded, collapsedSectionOf } from './list-dom.mjs';
import { openMenu } from './workflows/menu.mjs';
import { notify } from './feedback.mjs';
import { icon } from './icons.mjs';
import { jsonResult, refusalText } from './http.mjs';
import { openGroupPicker } from './group-picker.mjs';
import { openChatGroupDialog } from './chat-group-dialog.mjs';
import { readRecentGroups, noteRecentGroup, addedNotice } from './group-add.mjs';
import { CHAT_BUSY, chatGroupBusyText } from '../../src/shared/chat-busy.mjs';
import { buildChatsModel, chatArchivePlan, chatRowMenuItems, chatGroupMenuItems, CHAT_STATES, chatsViewChip, chatsViewMenuItems, loadChatsView,
  saveChatsView, DEFAULT_CHATS_VIEW, CHATS_PAGE, CHATS_EMPTY, DESIGN_CHATS_EMPTY, CHATS_LOADING, CHATS_OFFLINE } from './chats-list.mjs';

const MAX_PAGE = 200;

export function mountChatsColumn({ host, fetch: fetchImpl, storage, win, now = () => Date.now(), level = () => 'simple',
  scopeName = () => '', currentId = () => null, onOpen, onRename, onDelete, onHelp = () => {},
  flagOn = () => false, confirm = async () => false, onChatsGone = () => {}, onChatsArchived = () => {}, requestRefresh = null, onThreads = () => {}, onDesignsView = () => {}, newButton = null, howtoButton = null,
  runRows = null, onOpenRun = () => {}, idPrefix = 'chats', variant = 'column', search = false, actionsHost = null,
  unreadId = () => null, onViewChange = () => {} }) {
  const p = idPrefix;
  const side = variant === 'side';
  const doc = host.ownerDocument;
  const el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const st = { view: loadChatsView(storage, { designOn: flagOn('design') }), threads: [], cursor: null, total: null, counts: {}, gen: 0, olderOpen: false,
    collapsed: new Set(), sel: createRunsSelection(), selecting: false, anchorKey: null, focusKey: null, near: [], byKey: new Map(),
    model: null, timer: null, cmd: new Map(), destroyed: false, loaded: false, failed: false,
    groups: [], toggled: new Map(),
    designs: false,
    q: '', qTimer: null };

  const head = el('div', 'runs-head');
  const viewBtn = el('button', 'btn btn-sm btn-quiet btn-icon runs-view-btn');
  viewBtn.type = 'button';
  viewBtn.id = `${p}-view-btn`;
  viewBtn.setAttribute('aria-haspopup', 'menu');
  viewBtn.setAttribute('aria-expanded', 'false');
  viewBtn.setAttribute('aria-label', 'View');
  viewBtn.title = 'View';
  viewBtn.append(icon(doc, 'sliders', 14));
  const title = el('h2', 'runs-head-title', 'Chats');
  let searchBtn = null;
  let qrow = null;
  let qInput = null;
  if (search) {
    searchBtn = el('button', 'btn btn-sm btn-quiet btn-icon side-chats-search-btn');
    searchBtn.type = 'button';
    searchBtn.setAttribute('aria-expanded', 'false');
    searchBtn.setAttribute('aria-controls', `${p}-q`);
    searchBtn.setAttribute('aria-label', 'Search chats');
    searchBtn.title = 'Search chats';
    searchBtn.append(icon(doc, 'search', 14));
    qrow = el('div', 'side-chats-qrow');
    qrow.hidden = true;
    qInput = el('input', 'input input-sm side-chats-q');
    qInput.type = 'search';
    qInput.id = `${p}-q`;
    qInput.setAttribute('aria-label', 'Search chats');
    qInput.placeholder = 'Search chats';
    qInput.autocomplete = 'off';
    qInput.spellcheck = false;
    qrow.append(qInput);
  }
  (actionsHost || head).append(...(actionsHost ? [] : [title]), ...(searchBtn ? [searchBtn] : []), viewBtn, ...(newButton ? [newButton] : []), ...(howtoButton && !side ? [howtoButton] : []));
  const chip = el('div', 'runs-view-chip');
  chip.id = `${p}-view-chip`;
  chip.hidden = true;
  const chipT = el('span', 'runs-view-chip-t');
  const reset = el('button', 'btn btn-sm btn-quiet btn-icon runs-view-reset');
  reset.type = 'button';
  reset.setAttribute('aria-label', 'Show all chats');
  reset.title = 'Show all chats';
  reset.append(icon(doc, 'x', 12));
  chip.append(chipT, reset);
  const list = el('div', 'runs-list chats-list');
  list.id = `${p}-list`;
  list.setAttribute('aria-label', 'Chats');
  const bar = el('div', 'runs-bulk');
  bar.id = `${p}-bulk`;
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Selected chats');
  bar.hidden = true;
  const archBtn = el('button', 'btn btn-sm');
  archBtn.type = 'button';
  archBtn.dataset.bulk = 'archive';
  archBtn.append(el('span', 'runs-bulk-w', 'Archive'), ' ', el('span', 'runs-bulk-c', '0'));
  const cancelBtn = el('button', 'btn btn-sm btn-quiet', 'Cancel');
  cancelBtn.type = 'button';
  cancelBtn.dataset.bulk = 'cancel';
  const groupBtn = el('button', 'btn btn-sm');
  groupBtn.type = 'button';
  groupBtn.dataset.bulk = 'group';
  groupBtn.setAttribute('aria-haspopup', 'dialog');
  groupBtn.append(el('span', 'runs-bulk-w', 'Group'), ' ', el('span', 'runs-bulk-c', '0'));
  bar.append(el('span', 'runs-bulk-n', '0 selected'), archBtn, groupBtn, cancelBtn);
  host.classList.add('chats-col');
  if (side) { host.classList.add('side-chats-col'); if (!host.hasAttribute('tabindex')) host.tabIndex = -1; }
  host.replaceChildren(...(actionsHost ? [] : [head]), ...(qrow ? [qrow] : []), chip, list, bar);
  const rove = createListRove({ host: list, state: st });
  const unbindSelect = bindPointerSelect({ list, win, visibleKeys: () => rove.items().map((n) => n.dataset.rowKey).filter(Boolean),
    getAnchor: () => st.anchorKey, setAnchor: (k) => { st.anchorKey = k; },
    toggle: (k) => { if (isRun(st.byKey.get(k))) return; st.selecting = true; toggleSel(k); },
    selectRange: (keys) => { st.selecting = true; st.sel.selectAll(keys); paint(); } });

  const sortOf = () => (st.view.groupBy === 'date' && st.view.show === 'all' ? 'activity' : st.view.sort);
  const query = (extra = {}) => new URLSearchParams({ show: st.view.show, sort: sortOf(),
    limit: String(extra.limit || CHATS_PAGE), ...(extra.cursor ? { cursor: extra.cursor } : {}), ...(st.q ? { q: st.q } : {}) }).toString();
  async function load({ cursor = null } = {}) {
    const gen = ++st.gen;
    const limit = cursor ? CHATS_PAGE : Math.min(MAX_PAGE, Math.max(CHATS_PAGE, st.threads.length));
    let body = null;
    let groupsBody = null;
    try {
      const [r, gr] = await Promise.all([fetchImpl(`/api/ask/threads?${query({ limit, cursor })}`),
        cursor ? null : Promise.resolve(fetchImpl('/api/ask/groups')).catch(() => null)]);
      body = r && r.ok ? await r.json() : null;
      groupsBody = gr && gr.ok ? await gr.json().catch(() => null) : null;
    } catch { body = null; }
    if (st.destroyed || gen !== st.gen) return null;
    if (!body || !Array.isArray(body.threads)) {
      if (!st.threads.length) { st.failed = true; paint(); }
      else notify({ tone: 'err', title: 'Could not load the chats', key: 'chats-load' }, { doc });
      return false;
    }
    if (cursor) {
      const have = new Set(st.threads.map((t) => t.id));
      st.threads = [...st.threads, ...body.threads.filter((t) => !have.has(t.id))];
    } else st.threads = body.threads;
    st.cursor = body.cursor || null;
    st.total = Number.isFinite(body.total) ? body.total : st.threads.length;
    st.counts = body.counts || {};
    if (groupsBody && Array.isArray(groupsBody.groups)) st.groups = groupsBody.groups;
    st.loaded = true;
    st.failed = false;
    paint();
    return true;
  }
  const refresh = () => load();
  function scheduleRefresh() {
    if (requestRefresh) { requestRefresh(); return; }
    if (st.timer) return;
    st.timer = win.setTimeout(() => { st.timer = null; void refresh(); }, 250);
  }

  function paint() {
    if (st.destroyed) return;
    const hadFocus = list.contains(doc.activeElement);
    st.model = buildChatsModel({ threads: st.threads, view: st.view, total: st.total, more: !!st.cursor, olderOpen: st.olderOpen,
      collapsed: st.collapsed, groups: st.groups, toggled: st.toggled, scopeName, runRows, now: now() });
    const flat = (r) => [r, ...(r.members || []).flatMap(flat)];
    st.byKey = new Map(st.model.sections.flatMap((s) => s.rows).flatMap(flat).map((r) => [r.key, r]));
    st.runsSig = runsSig();
    st.scopeSig = scopeSig();
    for (const r of st.byKey.values()) if (r.kind === 'chat-group' && r.open && !st.toggled.has(r.key)) st.toggled.set(r.key, true);
    st.sel.prune(new Set(st.byKey.keys()));
    const checked = new Set([...st.sel.keys()]);
    list.replaceChildren(...renderRunsList(doc, st.model, { checked, selecting: st.selecting || st.sel.size > 0, bareChats: true,
      emptyText: st.q ? `No chats match “${st.q}”.` : st.designs ? 'No design chats yet.' : 'No chats yet.',
      emptyByShow: st.q ? {} : st.designs ? DESIGN_CHATS_EMPTY : CHATS_EMPTY,
      loading: !st.loaded && !st.failed, offline: st.failed,
      retry: st.failed, loadingText: CHATS_LOADING, offlineText: CHATS_OFFLINE }));
    paintCurrent();
    paintChip();
    paintBar();
    if (!st.q) onThreads(st.threads, st.view, { loaded: st.loaded, newest: !st.designs && st.view.show === 'all' && (!st.cursor || sortOf() === 'activity') });
    if (st.near.length && !rove.find([st.focusKey])) { const n = rove.find(st.near); if (n) st.focusKey = navKey(n); }
    st.near = [];
    const target = rove.rove();
    if (hadFocus) { if (target) target.focus(); else try { host.focus({ preventScroll: true }); } catch {} }
    paintLanded(list, st);
  }
  function paintCurrent() {
    paintUnread();
    const id = currentId();
    for (const a of list.querySelectorAll('a.runs-row')) {
      const chat = !!id && a.dataset.rowKey === `chat:${id}`;
      a.classList.toggle('selected', chat);
      if (chat) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
    }
    for (const a of list.querySelectorAll('a.runs-row-chat-group')) {
      const g = st.byKey.get(a.dataset.rowKey);
      a.classList.toggle('member-open', !!id && !!g && g.members.some((m) => m.id === id));
    }
  }
  function paintUnread() {
    const un = unreadId();
    for (const a of list.querySelectorAll('a.runs-row')) {
      const on = !!un && a.dataset.rowKey === `chat:${un}`;
      a.classList.toggle('is-unread', on);
      const right = a.querySelector('.runs-row-right');
      const dot = right ? right.querySelector(':scope > .chat-unread-dot') : null;
      if (on && right && !dot) {
        const d = el('span', 'chat-unread-dot');
        d.setAttribute('role', 'img');
        d.setAttribute('aria-label', 'New reply');
        right.append(d);
      } else if (!on && dot) dot.remove();
    }
  }
  function paintChip() {
    const t = chatsViewChip(st.view, { shown: st.total ?? st.threads.length });
    chip.hidden = !t;
    chipT.textContent = t;
  }
  const selectedRows = () => {
    const seen = new Set();
    return [...st.sel.keys()].map((k) => st.byKey.get(k)).filter(Boolean)
      .flatMap((r) => (r.kind === 'chat-group' ? r.members : [r]))
      .filter((r) => r.kind === 'chat' && (seen.has(r.key) ? false : seen.add(r.key)));
  };
  function paintBar() {
    const on = st.selecting || st.sel.size > 0;
    bar.hidden = !on;
    list.classList.toggle('is-selecting', on);
    if (!on) return;
    const unarchive = st.view.show === 'archived';
    const plan = chatArchivePlan(selectedRows(), { unarchive });
    paintBulkBar(bar, { label: `${st.sel.size} selected`,
      actions: { archive: { count: plan.count, title: plan.title, word: unarchive ? 'Restore' : 'Archive' },
        group: { count: selectedRows().length } } });
  }

  const patch = (id, body) => fetchImpl(`/api/ask/threads/${encodeURIComponent(id)}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  function noteNear(rows) {
    const keys = rove.items().map(navKey);
    const gone = new Set(rows.map((r) => `row:${r.key}`));
    const i = keys.indexOf(st.focusKey);
    st.near = i < 0 ? [] : [...keys.slice(i + 1), ...keys.slice(0, i).reverse()].filter((k) => !gone.has(k));
  }
  async function archive(rows, { unarchive = false } = {}) {
    const plan = chatArchivePlan(rows, { unarchive });
    if (!plan.count) return;
    noteNear(plan.apply);
    const done = [];
    let error = '';
    let lost = false;
    for (const r of plan.apply) {
      const res = await patch(r.id, { archived: !unarchive }).catch(() => null);
      if (res && res.ok) done.push(r);
      else if (!error) { lost = !res; error = res ? ((await res.json().catch(() => ({}))).error || '') : refusalText(0); }
    }
    st.sel.clear();
    st.selecting = false;
    await refresh();
    if (!unarchive && done.length) onChatsArchived(done.map((r) => r.id));
    const word = (n) => `${n} chat${n === 1 ? '' : 's'}`;
    if (done.length) {
      notify({ tone: 'ok', title: `${unarchive ? 'Restored' : 'Archived'} ${word(done.length)}`, detail: plan.title,
        action: unarchive ? null : { label: 'Undo', run: async () => { for (const r of done) await patch(r.id, { archived: false }).catch(() => null); await refresh(); } } }, { doc });
    }
    if (error) {
      notify({ tone: 'err', title: lost ? `The chat may not have been ${unarchive ? 'restored' : 'archived'}` : `Could not ${unarchive ? 'restore' : 'archive'} the chat`,
        detail: error }, { doc });
    }
  }
  async function pin(r) {
    await patch(r.id, { pinned: !r.pinned }).catch(() => null);
    await refresh();
  }
  function toggleSel(key) {
    st.sel.toggle(key);
    st.anchorKey = key;
    if (!st.sel.size) st.selecting = false;
    paint();
  }

  async function call(method, url, body, signal) {
    const { ok, status, data, aborted } = await jsonResult(method, url, body, { signal, fetch: fetchImpl, aborted: true });
    if (aborted) return { aborted };
    return ok ? data : { error: refusalText(status, data, method), status };
  }
  const gid = (id) => encodeURIComponent(id);
  const word = (n) => `${n} chat${n === 1 ? '' : 's'}`;
  const moreOf = (r) => list.querySelector(`.runs-more[data-row-key="${r.key}"]`) || viewBtn;
  async function groupWrite(run, { ok, detail = '', fail, lost, action = null }) {
    const r = await run();
    st.sel.clear();
    st.selecting = false;
    await refresh();
    const of = (v) => (typeof v === 'function' ? v(r) : v);
    if (r && !r.error) notify({ tone: 'ok', title: of(ok), detail, action: of(action) }, { doc });
    else notify({ tone: 'err', title: failedTitle(r?.status, fail, lost), detail: (r && r.error) || '' }, { doc });
    return r;
  }
  function openDialog({ mode, chats, group = null, opener = null, onAdded = null }) {
    openChatGroupDialog({ doc, mode, group, chats, opener, fallback: () => rove.rove() || viewBtn, icon, api: call,
      suggestOn: flagOn('smartRunNaming'),
      onDone: mode === 'create' && onAdded ? (g, r) => onAdded(r) : async (g) => {
        st.sel.clear();
        st.selecting = false;
        await refresh();
        notify({ tone: 'ok', title: mode === 'rename' ? 'Group renamed' : 'Group created', detail: g.name }, { doc });
      } });
  }
  function addToGroup(rows, anchor) {
    const chats = rows.filter((r) => r.kind === 'chat');
    if (!chats.length) return;
    const own = chats.length === 1 ? chats[0].groupId : '';
    const groups = st.groups.filter((g) => g.id !== own).map((g) => ({ id: g.id, title: g.name,
      model: { ...(st.byKey.get(`cgroup:${g.id}`)?.model || { state: 'idle', ...CHAT_STATES.idle }), count: { text: String(g.count || 0) } } }));
    const ids = chats.map((r) => r.id);
    const before = { keys: [...st.sel.keys()], selecting: st.selecting, anchorKey: st.anchorKey, rowKey: chats[0].key };
    const k = anchor && anchor.dataset ? anchor.dataset.rowKey : '';
    const shown = (n) => (n && n.isConnected && !n.closest('[hidden]') ? n : null);
    const opener = () => shown(k ? list.querySelector(`.runs-more[data-row-key="${k}"]`) : null) || shown(anchor) || shown(groupBtn);
    openGroupPicker({ doc, anchor: opener, groups, recent: readRecentGroups(storage, 'chats'),
      onPick: async (g) => afterChatsAdd(await call('POST', `/api/ask/groups/${gid(g.id)}/threads`, { threadIds: ids }), chats, before, opener),
      onCreate: async (name) => afterChatsAdd(await call('POST', '/api/ask/groups', { name, nameSource: 'user', threadIds: ids }), chats, before, opener),
      onNew: () => openDialog({ mode: 'create', chats, opener: opener(), onAdded: (r) => afterChatsAdd(r, chats, before, opener) }) });
  }
  async function afterChatsAdd(r, chats, before, opener) {
    if (!r || r.error || !r.group) { notify({ tone: 'err', title: failedTitle(r?.status, 'Could not group the chats', 'The chats may not have been grouped'), detail: (r && r.error) || '' }, { doc }); return; }
    noteRecentGroup(storage, 'chats', r.group.id);
    st.sel.clear();
    st.selecting = false;
    st.anchorKey = null;
    st.toggled.set(`cgroup:${r.group.id}`, true);
    await refresh();
    const sec = collapsedSectionOf(st.model, `cgroup:${r.group.id}`);
    if (sec === 'older') { st.olderOpen = true; paint(); } else if (sec) { st.collapsed.delete(sec); paint(); }
    const want = new Set(chats.map((c) => c.key));
    landOn({ host: list, rove, state: st, node: [...list.querySelectorAll('a.runs-row')].find((a) => want.has(a.dataset.rowKey)),
      fallback: () => opener() || rove.rove() });
    notify(addedNotice({ group: r.group.name, titles: chats.map((c) => c.title), noun: 'chat',
      undo: r.undo ? () => undoChatsAdd(r.undo, before) : null }), { doc });
  }
  async function undoChatsAdd(token, before) {
    const r = await call('POST', '/api/ask/groups/undo', { token });
    if (!r || r.error) { notify({ tone: 'err', title: failedTitle(r?.status, 'Could not undo', 'It may not have been undone'), detail: (r && r.error) || '' }, { doc }); return; }
    await refresh();
    st.sel.clear();
    if (before.keys.length) st.sel.selectAll(before.keys);
    st.selecting = before.selecting;
    st.anchorKey = before.anchorKey;
    paint();
    landOn({ host: list, rove, state: st, node: rove.find([`row:${before.rowKey}`]), fallback: () => rove.rove() });
  }
  const groupOf = (r) => st.groups.find((g) => g.id === r.groupId) || null;
  const on = {
    select: (r) => { st.selecting = true; if (!st.sel.has(r.key)) toggleSel(r.key); else paint(); },
    rename: (r) => onRename(r),
    pin,
    archive,
    del: (r) => onDelete(r),
    addToGroup: (rows) => addToGroup(rows.length === 1 && st.sel.has(rows[0].key) ? selectedRows() : rows, moreOf(rows[0])),
    leaveGroup: (r) => { void groupWrite(() => call('DELETE', `/api/ask/groups/${gid(r.groupId)}/threads/${gid(r.id)}`),
      { ok: 'Removed from group', detail: groupOf(r)?.name || '', fail: 'Could not remove the chat', lost: 'The chat may not have been removed' }); },
    renameGroup: (g) => openDialog({ mode: 'rename', chats: g.members, group: { id: g.groupId, name: g.title, nameSource: g.nameSource }, opener: moreOf(g) }),
    ungroup: (g) => { void groupWrite(() => call('DELETE', `/api/ask/groups/${gid(g.groupId)}?deleteChats=false`),
      { ok: 'Group removed', detail: g.title, fail: 'Could not remove the group', lost: 'The group may not have been removed' }); },
    archiveGroup: (g) => {
      noteNear([g]);
      void groupWrite(() => call('POST', `/api/ask/groups/${gid(g.groupId)}/archive`, { archived: true }),
        { ok: (r) => `Archived ${word(r.threadIds.length)}`, detail: g.title, fail: 'Could not archive the group', lost: 'The group may not have been archived',
          action: (r) => ({ label: 'Undo', run: async () => {
            for (const id of r.threadIds) await patch(id, { archived: false }).catch(() => null);
            await refresh();
          } }) }).then((r) => { if (r && Array.isArray(r.threadIds)) onChatsArchived(r.threadIds); });
    },
    deleteGroup: async (g) => {
      const opener = moreOf(g);
      const archivedN = g.total - g.memberCount;
      const ok = await confirm({ title: 'Delete this group?', confirmLabel: 'Delete', danger: true,
        message: `“${g.title}” and its ${word(g.total)}${archivedN > 0 ? ` (${archivedN} archived)` : ''} are removed. This cannot be undone.` });
      if (!ok) { if (opener.isConnected) opener.focus(); return; }
      const r = await groupWrite(() => call('DELETE', `/api/ask/groups/${gid(g.groupId)}?deleteChats=true`),
        { ok: 'Group deleted', detail: g.title, fail: 'Could not delete the group', lost: 'The group may not have been deleted' });
      if (r && Array.isArray(r.threadIds)) onChatsGone(r.threadIds);
      rove.focus(rove.rove());
    },
  };
  const isRun = (r) => !!r && !!r.chatId;
  const foldable = (r) => !!r && (r.kind === 'chat-group' || (r.kind === 'chat' && !!(r.members && r.members.length)));
  const menuItems = (r) => (isRun(r) ? [{ label: 'Open run', key: 'open', onSelect: () => openRunRow(r) },
    { label: 'Show in Runs', onSelect: () => { win.location.hash = r.href; } }]
    : r.kind === 'chat-group' ? chatGroupMenuItems(r, { mac: isMac(win), on }) : chatRowMenuItems(r, { mac: isMac(win), on }));
  function openRunRow(r) {
    st.focusKey = `row:${r.key}`;
    onOpenRun({ runId: r.runId || '', pipelineId: r.pipelineId || '', projectKey: r.projectKey || '' }, r.chatId);
  }
  function toggleGroup(key, open = null) {
    const r = st.byKey.get(key);
    if (!foldable(r)) return;
    st.toggled.set(key, open == null ? !r.open : open);
    paint();
    st.focusKey = `row:${key}`;
    rove.rove();
  }
  function openRowMenu(r, anchor) {
    openMenu({ doc, anchor, items: menuItems(r), align: 'end', label: `More for ${r.title}` });
  }
  function toggleSection(id, open = null) {
    if (id === 'older') st.olderOpen = open == null ? !st.olderOpen : open;
    else if (id) { const shut = open == null ? !st.collapsed.has(id) : !open; if (shut) st.collapsed.add(id); else st.collapsed.delete(id); }
    st.focusKey = `sec:${id}`;
    paint();
  }

  list.addEventListener('click', (e) => {
    const t = e.target;
    if (t.closest('[data-runs-retry]')) { st.failed = false; paint(); void refresh(); return; }
    const more = t.closest('.runs-more');
    if (more) { e.preventDefault(); const r = st.byKey.get(more.dataset.rowKey); if (r) openRowMenu(r, more); return; }
    const exp = t.closest('.runs-expand');
    if (exp) { e.preventDefault(); toggleGroup(exp.dataset.chainKey); return; }
    const box = t.closest('.runs-check');
    if (box) { const k = box.closest('.runs-item')?.dataset.rowKey; if (k) { e.preventDefault(); toggleSel(k); } return; }
    const secHead = t.closest('button.runs-sec-head');
    if (secHead) { toggleSection(secHead.dataset.sectionKey); return; }
    if (t.closest('.runs-older')) { void load({ cursor: st.cursor }); return; }
    const a = t.closest('a.runs-row');
    if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
      e.preventDefault();
      const r = st.byKey.get(a.dataset.rowKey);
      if (!r) return;
      if (st.selecting || st.sel.size) { if (!isRun(r)) toggleSel(r.key); return; }
      if (r.kind === 'chat-group') { toggleGroup(r.key); return; }
      if (isRun(r)) { openRunRow(r); return; }
      st.focusKey = navKey(a);
      onOpen(r.id);
    }
  });
  list.addEventListener('dblclick', (e) => {
    const a = e.target.closest('a.runs-row');
    const r = a ? st.byKey.get(a.dataset.rowKey) : null;
    if (!r || r.kind !== 'chat' || !foldable(r) || st.selecting || st.sel.size) return;
    e.preventDefault();
    toggleGroup(r.key);
  });
  list.addEventListener('keydown', (e) => {
    const t = e.target;
    const rowEl = t.closest('a.runs-row');
    const act = listKeyAction({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey,
      targetIsRow: !!rowEl, inField: !!t.closest(LIST_FIELD) }, { size: st.sel.size, list: 'chats', level: level() });
    if (!act || act === 'help') return;
    const r = rowEl ? st.byKey.get(rowEl.dataset.rowKey) : null;
    const nav = t.closest('a.runs-row, button.runs-sec-head');
    e.preventDefault();
    switch (act) {
      case 'down': case 'up': rove.move(nav, act === 'down' ? 1 : -1); return;
      case 'extend-down': case 'extend-up': {
        if (!r) return;
        const stops = rove.items();
        const next = stops[stops.indexOf(nav) + (act === 'extend-down' ? 1 : -1)];
        const nk = next && next.dataset.rowKey;
        if (!nk) return;
        st.selecting = true;
        if (!st.anchorKey) st.anchorKey = r.key;
        st.sel.selectAll(rangeKeys(stops.map((n) => n.dataset.rowKey).filter(Boolean), st.anchorKey, nk));
        paint();
        st.focusKey = `row:${nk}`;
        rove.focus(rove.rove());
        return;
      }
      case 'open':
        if (r && r.kind === 'chat-group') { toggleGroup(r.key); return; }
        if (isRun(r)) { openRunRow(r); return; }
        if (r) { st.focusKey = navKey(rowEl); onOpen(r.id); }
        return;
      case 'unfold': case 'fold': {
        if (foldable(r)) { toggleGroup(r.key, act === 'unfold'); return; }
        const h = t.closest('button.runs-sec-head');
        if (h) toggleSection(h.dataset.sectionKey, act === 'unfold');
        return;
      }
      case 'menu': if (r) openRowMenu(r, rowEl.closest('.runs-item').querySelector('.runs-more')); return;
      case 'toggle': if (r && !isRun(r)) { st.selecting = true; toggleSel(r.key); } return;
      case 'all': st.selecting = true; st.sel.selectAll([...st.byKey.values()].filter((x) => !isRun(x)).map((x) => x.key)); paint(); return;
      case 'clear': st.sel.clear(); st.selecting = false; st.anchorKey = null; paint(); return;
      default: break;
    }
    if (act === 'archive' && st.sel.size) { void archive(selectedRows(), { unarchive: st.view.show === 'archived' }); return; }
    if (act === 'add-to-group' && st.sel.size) { addToGroup(selectedRows(), groupBtn); return; }
    if (!r || isRun(r)) return;
    if (act === 'archive' && r.busy && !r.isArchived) {
      notify({ tone: 'info', title: r.kind === 'chat-group' ? chatGroupBusyText(r.busyTitle) : CHAT_BUSY[r.busy], key: 'chat-busy' }, { doc });
      return;
    }
    const it = menuItems(r).find((x) => x.key === act);
    if (it && !it.disabled) it.onSelect();
  });
  viewBtn.addEventListener('click', () => {
    openMenu({ doc, anchor: viewBtn, align: 'end', label: 'View', className: 'wfv-view-menu', items: chatsViewMenuItems(st.view, st.counts, { mac: isMac(win), onPick: (p) => {
      if (p.select) { st.selecting = true; paint(); return; }
      if (p.shortcuts) { onHelp(viewBtn); return; }
      setView(p);
    }, designOn: flagOn('design') }) });
  });
  reset.addEventListener('click', () => setView({ show: DEFAULT_CHATS_VIEW.show }));
  function syncDesigns() {
    const on = st.view.show === 'designs';
    if (on === st.designs) return;
    st.designs = on;
    onDesignsView(on);
  }
  function setView(pick) {
    st.view = { ...st.view, ...pick };
    saveChatsView(storage, st.view);
    onViewChange({ ...st.view });
    syncDesigns();
    if (Object.keys(pick).every((k) => k === 'runs')) { paint(); return; }
    restart();
    void refresh();
  }
  function syncView(view) {
    if (st.destroyed || !view) return;
    const keys = Object.keys(DEFAULT_CHATS_VIEW).filter((k) => view[k] !== undefined && view[k] !== st.view[k]);
    if (!keys.length) return;
    st.view = { ...st.view, ...Object.fromEntries(keys.map((k) => [k, view[k]])) };
    syncDesigns();
    if (keys.every((k) => k === 'runs')) { paint(); return; }
    restart();
    void refresh();
  }

  function openSearch() {
    qrow.hidden = false;
    searchBtn.setAttribute('aria-expanded', 'true');
    try { qInput.focus({ preventScroll: true }); } catch {}
  }
  function closeSearch() {
    if (st.qTimer) { win.clearTimeout(st.qTimer); st.qTimer = null; }
    qInput.value = '';
    qrow.hidden = true;
    searchBtn.setAttribute('aria-expanded', 'false');
    try { searchBtn.focus({ preventScroll: true }); } catch {}
    if (!st.q) return;
    st.q = '';
    restart();
    void refresh();
  }
  if (search) {
    searchBtn.addEventListener('click', () => { if (qrow.hidden) openSearch(); else closeSearch(); });
    qInput.addEventListener('input', () => {
      if (st.qTimer) win.clearTimeout(st.qTimer);
      st.qTimer = win.setTimeout(() => {
        st.qTimer = null;
        const q = qInput.value.trim();
        if (st.destroyed || q === st.q) return;
        st.q = q;
        restart();
        void refresh();
      }, 250);
    });
    qInput.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      closeSearch();
    });
  }
  function restart() {
    st.threads = [];
    st.cursor = null;
    st.total = null;
    st.loaded = false;
    st.sel.clear();
    st.anchorKey = null;
    st.olderOpen = false;
    paint();
  }
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-bulk]');
    if (!b || b.disabled) return;
    if (b.dataset.bulk === 'cancel') { st.sel.clear(); st.selecting = false; st.anchorKey = null; paint(); return; }
    if (b.dataset.bulk === 'group') { addToGroup(selectedRows(), b); return; }
    void archive(selectedRows(), { unarchive: st.view.show === 'archived' });
  });

  const scopeSig = () => JSON.stringify([...new Set(st.threads.map((t) => (t.scope ? scopeName(t.scope) : '')))]);
  function runsSig() {
    if (!runRows || st.view.runs !== 'nested') return '';
    const out = [];
    for (const t of st.threads) {
      if (!Array.isArray(t.startedRunRefs) || !t.startedRunRefs.length) continue;
      for (const m of runRows(t.startedRunRefs) || []) {
        if (!m) continue;
        out.push([m.runId || m.pipelineId, m.title, m.model.state, m.model.line, m.model.symbol || '', m.model.pulse ? 1 : 0,
          m.ring ? [m.ring.form, Math.round(m.ring.fraction * 100)] : 0, m.model.pr ? m.model.pr.id : '']);
      }
    }
    return JSON.stringify(out);
  }

  syncDesigns();
  paint();
  return {
    refresh,
    paintCurrent,
    runsChanged() { if (!st.destroyed && st.loaded && runsSig() !== st.runsSig) paint(); },
    scopesChanged() { if (!st.destroyed && st.loaded && scopeSig() !== st.scopeSig) paint(); },
    onFrame(f) {
      if (f && f.type === 'ask-history-cleared') {
        const gone = Array.isArray(f.threadIds) ? new Set(f.threadIds) : null;
        st.threads = gone ? st.threads.filter((t) => !gone.has(t.id)) : [];
        if (!gone) { st.cursor = null; st.total = 0; st.counts = {}; }
        paint();
        scheduleRefresh();
        return;
      }
      if (f && f.type === 'ask-groups-changed') { scheduleRefresh(); return; }
      if (!f || f.type !== 'ask-command' || !f.command) return;
      const k = `${f.threadId}:${f.command.blockId}`;
      if (st.cmd.get(k) === f.command.status) return;
      st.cmd.set(k, f.command.status);
      scheduleRefresh();
    },
    focusList() { const n = rove.rove(); if (n) n.focus(); return !!n; },
    neighbour(id, dir) {
      const keys = [...list.querySelectorAll('a.runs-row')].map((a) => a.dataset.rowKey).filter((k) => k && k.startsWith('chat:'));
      const i = keys.indexOf(`chat:${id}`);
      const k = i < 0 ? keys[dir > 0 ? 0 : keys.length - 1] : keys[i + dir];
      return k ? k.slice('chat:'.length) : null;
    },
    focusTarget: () => rove.rove() || viewBtn,
    syncView,
    refreshFlags() {
      const view = loadChatsView(storage, { designOn: flagOn('design') });
      const changed = view.show !== st.view.show;
      st.view = { ...st.view, show: view.show };
      syncDesigns();
      if (changed) { restart(); void refresh(); }
    },
    hasDesign: (id) => st.threads.some((t) => t.id === id && typeof t.designId === 'string' && !!t.designId),
    destroy() {
      unbindSelect();
      st.destroyed = true;
      if (st.timer) win.clearTimeout(st.timer);
      if (st.qTimer) win.clearTimeout(st.qTimer);
      host.classList.remove('chats-col', 'side-chats-col');
      host.replaceChildren();
      actionsHost?.replaceChildren();
    },
  };
}
