import { plural } from '../../../src/shared/text.mjs';
import { mcpSkipView, mcpCopyNote, skillSkipView } from '../mcp-run-picker.mjs';

export function createMcpPicker(ctx) {
  const { doc, fetch, st, el, make, setTip, goToPage, closePopover, menuItems, openPopover, menuItem, pageContext, scopedContext } = ctx;

  const MCP_ROUTE_LABEL = { pinned: 'pinned', page: 'this page', worktree: 'open worktree' };
  const mcpOffOf = (v) => ({
    sets: v && Array.isArray(v.sets) ? [...v.sets] : [],
    members: v && Array.isArray(v.members) ? [...v.members] : [],
  });

  function scheduleMcpRefresh() {
    if (st.mcp.queued || st.destroyed || !st.open) return;
    st.mcp.queued = true;
    Promise.resolve().then(refreshMcp);
  }

  async function refreshMcp() {
    st.mcp.queued = false;
    const gen = ++st.mcp.gen;
    const body = {
      context: scopedContext(pageContext()),
      mcpOff: st.mcp.off,
      ...(st.picker.model ? { model: st.picker.model } : {}),
      ...(st.threadId ? { threadId: st.threadId } : {}),
    };
    let data = null;
    try {
      const r = await fetch('/api/ask/mcp-preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      data = r && r.ok ? await r.json() : null;
    } catch { data = null; }
    if (gen !== st.mcp.gen || st.destroyed) return;
    st.mcp.failed = !(data && Array.isArray(data.sets));
    st.mcp.preview = st.mcp.failed ? null : data;
    const p = st.mcp.preview;
    if (p) el.mcpBtn.hidden = !p.sets.some((x) => x.members > 0 || (x.skills || 0) > 0);
    const n = p ? p.started + ((p.skills && p.skills.started) || 0) : 0;
    el.mcpBtnLabel.textContent = p ? String(n) : '?';
    const name = p ? `Sets for this chat: ${n} start next turn` : 'Sets for this chat';
    el.mcpBtn.setAttribute('aria-label', name);
    setTip(el.mcpBtn, name);
    if (el.fitBar) el.fitBar();
    if (st.mcp.render) st.mcp.render();
  }

  function patchMcpOff(tid, value) {
    const body = JSON.stringify({ mcpOff: value });
    // Why: Without the catch, one save that fails stops every later save of this chat's choices.
    st.mcp.saving = st.mcp.saving
      .then(() => fetch(`/api/ask/threads/${tid}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body }))
      .catch(() => {});
  }
  function setMcpOff(next) {
    st.mcp.off = next;
    if (st.threadId) patchMcpOff(st.threadId, next);
    if (st.mcp.render) st.mcp.render();
    scheduleMcpRefresh();
  }
  const toggle = (list, v) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  function mcpSwitch(on, label, onToggle, focusKey) {
    const b = make('button', `switch ask-mcp-switch${on ? ' on' : ''}`);
    b.dataset.mcpKey = focusKey;
    b.type = 'button';
    b.setAttribute('role', 'menuitemcheckbox');
    b.setAttribute('aria-checked', String(on));
    b.setAttribute('aria-label', label);
    b.tabIndex = -1;
    b.addEventListener('click', onToggle);
    return b;
  }

  function mcpManageItem(text, hash) {
    const item = menuItem('ask-mcp-manage', () => {
      closePopover({ focusTrigger: false });
      goToPage(hash);
    });
    item.dataset.mcpKey = 'manage';
    item.appendChild(make('span', null, text));
    return item;
  }

  function setSummary(x) {
    const route = x.routes[0]?.route;
    return [x.members ? plural(x.members, 'server') : '', x.skills ? plural(x.skills, 'skill') : '',
      x.group === 'set' && route ? MCP_ROUTE_LABEL[route] || route : ''].filter(Boolean).join(' · ');
  }
  function pickerMember(panel, set, setOff, { name, key, skip, why, problem }) {
    if (skip && skip.reason !== 'chat-off') {
      const item = menuItem(`ask-mcp-member is-skipped${problem ? ' is-problem' : ''}`);
      item.disabled = true;
      item.appendChild(make('span', 'ask-model-name', name));
      item.appendChild(make('span', 'ask-pop-row-value', why));
      panel.appendChild(item);
      return;
    }
    const row = make('div', 'ask-mcp-row');
    row.setAttribute('role', 'none');
    row.appendChild(make('span', 'ask-mcp-copy', name));
    const sw = mcpSwitch(!setOff && !st.mcp.off.members.includes(key), name,
      () => setMcpOff({ ...st.mcp.off, members: toggle(st.mcp.off.members, key) }), `member:${key}`);
    if (setOff) { sw.disabled = true; sw.title = `${set.name} is off in this chat`; }
    row.appendChild(sw);
    panel.appendChild(row);
  }
  const memberOrder = (a, b) => (Number(!!a.skip && a.skip.reason !== 'chat-off') - Number(!!b.skip && b.skip.reason !== 'chat-off'))
    || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const layerLine = (sk) => `skills from sets not loaded: ${sk.layer.text || sk.layer.blocked}`;

  function openMcpPopover(trigger) {
    const panel = openPopover({ panelClass: 'ask-pop-mcp', trigger, build: () => {}, onClose: () => { st.mcp.render = null; } });
    if (!panel) return;
    let pane = null;
    let first = true;
    const render = (focusKey = null) => {
      const p = st.mcp.preview || { sets: [], copies: [], skipped: [] };
      const sk = p.skills || { mounted: [], skipped: [], started: 0, layer: { blocked: null, text: null } };
      const keep = focusKey ?? (panel.contains(doc.activeElement) ? doc.activeElement.dataset.mcpKey || '' : null);
      panel.replaceChildren();
      const set = pane ? p.sets.find((x) => x.id === pane) : null;
      if (pane && set) {
        const back = menuItem('ask-pane-back', () => { const from = pane; pane = null; render(`drill:${from}`); });
        back.setAttribute('data-ask-pane-back', '');
        back.appendChild(make('span', null, `‹ ${set.name}`));
        panel.appendChild(back);
        panel.appendChild(make('div', 'ask-pop-divider'));
        const setOff = st.mcp.off.sets.includes(set.id);
        const servers = [
          ...p.copies.filter((c) => c.setId === set.id).map((c) => {
            const note = mcpCopyNote(p, c);
            return { name: note ? `${c.name} · ${note}` : c.name, key: `${set.id}|${c.serverId}`, skip: null };
          }),
          ...p.skipped.filter((x) => x.setId === set.id).map((x) => {
            const v = mcpSkipView(x);
            return { name: v.name, key: `${set.id}|${x.serverId}`, skip: x, why: v.why, problem: v.problem };
          }),
        ].sort(memberOrder);
        const blocked = !!(sk.layer && sk.layer.blocked);
        const skills = blocked ? [] : [
          ...sk.mounted.filter((m) => m.setId === set.id).map((m) => ({ name: m.qualifiedName, key: `${set.id}|${m.id}`, skip: null })),
          ...sk.skipped.filter((x) => x.setId === set.id).map((x) => {
            const v = skillSkipView(x);
            return { name: v.name, key: `${set.id}|${x.skillId}`, skip: x, why: v.why, problem: x.problem === true };
          }),
        ].sort(memberOrder);
        const hasSkills = skills.length > 0 || (blocked && (set.skills || 0) > 0);
        if (hasSkills && servers.length) panel.appendChild(make('div', 'ask-pop-caption', 'Servers'));
        for (const m of servers) pickerMember(panel, set, setOff, m);
        if (hasSkills) {
          panel.appendChild(make('div', 'ask-pop-caption', 'Skills'));
          if (blocked) panel.appendChild(make('div', 'ask-pop-empty', layerLine(sk)));
          for (const m of skills) pickerMember(panel, set, setOff, m);
        }
        panel.appendChild(make('div', 'ask-pop-divider'));
        panel.appendChild(mcpManageItem(`Manage in Connectors › ${set.name}`, `#connectors/sets/${encodeURIComponent(set.id)}`));
      } else {
        pane = null;
        for (const x of p.sets) {
          const row = make('div', 'ask-mcp-row');
          row.setAttribute('role', 'none');
          row.appendChild(mcpSwitch(!st.mcp.off.sets.includes(x.id), x.name,
            () => setMcpOff({ ...st.mcp.off, sets: toggle(st.mcp.off.sets, x.id) }), `set:${x.id}`));
          const drill = menuItem('ask-mcp-set', () => { pane = x.id; render(); });
          drill.dataset.mcpKey = `drill:${x.id}`;
          const name = make('span', 'ask-model-name', x.name);
          const summary = setSummary(x);
          if (summary) name.appendChild(make('small', null, summary));
          drill.appendChild(name);
          drill.appendChild(make('span', 'ask-pop-row-value', `${x.started + (x.startedSkills || 0)}/${x.members + (x.skills || 0)}`));
          drill.appendChild(make('span', 'ask-pop-row-chev', '›'));
          row.appendChild(drill);
          panel.appendChild(row);
        }
        if (!p.sets.length) panel.appendChild(make('div', 'ask-pop-empty', st.mcp.failed ? 'Could not load the sets. Reopen to retry.' : !st.mcp.preview ? 'Loading…' : 'No sets in play.'));
        if (sk.layer && sk.layer.blocked) panel.appendChild(make('div', 'ask-pop-empty', layerLine(sk)));
        panel.appendChild(make('div', 'ask-pop-divider'));
        panel.appendChild(mcpManageItem('Manage on the Connectors page', '#connectors'));
      }
      if (first || keep !== null) {
        const items = menuItems(panel);
        const f = items.find((x) => keep && x.dataset.mcpKey === keep) || items[0];
        if (f) { f.tabIndex = 0; try { f.focus(); } catch {} }
      }
      first = false;
    };
    st.mcp.render = render;
    render();
    scheduleMcpRefresh();
  }

  return { mcpOffOf, scheduleMcpRefresh, patchMcpOff, openMcpPopover };
}
