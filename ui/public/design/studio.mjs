import { pinLabel } from './stage-model.mjs';
import { createStage } from './stage.mjs';
import { createPlanList } from './plan-list.mjs';
import { designMoreMenu, kindWord, takeStart } from './library.mjs';
import { createDesignExport } from './export-dialog.mjs';
import { createPictureLog } from './pictures.mjs';
import { attrs, button, h } from '../dom.mjs';
import { iconSvg } from '../icons.mjs';
import { closeMenus, toggleMenu } from '../workflows/menu.mjs';
import { OPEN_BUILD_STATUSES } from '../../../src/shared/design-names.mjs';

const isObject = (v) => typeof v === 'object' && v !== null;
const enc = encodeURIComponent;

export function createDesignStudio({ doc, win, host, designId, fetch: fetchFn, sendWs = () => {},
  confirm = null, prompt = null, navigate = () => {}, createChat, showStage = () => Promise.resolve(), setTitle = () => {}, headSlot = null,
  setComposer = null, onCards = () => {}, onDeleted = null, designs: designList = [], onSwitch = null, memory = null }) {
  const send = (msg) => { try { sendWs(msg); } catch {} };
  const make = (tag, cls, text) => h(doc, tag, cls, text);
  const btn = (cls, text, map) => attrs(button(doc, text, { cls }), map);
  const pictures = createPictureLog({ designId });
  const planList = createPlanList({
    doc,
    onRetry: (sectionId) => withStage().then((stage) => (stage ? stage.resume({ sections: [sectionId] }) : Promise.reject(new Error('The design is not open')))),
    onDetails: (agentId) => { void withStage().then((stage) => stage?.showAgent(agentId)); },
  });
  const st = { destroyed: false, design: null, status: '', chat: null, more: null, stage: null, exp: null, stageHost: null,
    busy: false, opening: null, composer: null, designs: Array.isArray(designList) ? designList.slice() : [], kindEl: null, moreBtn: null,
    switchMenu: null, onPageHide: null };
  const root = make('div', 'dz-chat dz-chat-in-chat');
  host.replaceChildren(root);

  async function withStage() {
    if (st.stage) return st.stage;
    try { await showStage(); } catch {}
    if (st.opening) await st.opening;
    return st.stage;
  }

  async function loadDetail() {
    try {
      const res = await fetchFn(`/api/design/${enc(designId)}`);
      const detail = res.ok ? await res.json() : null;
      const design = isObject(detail) && isObject(detail.design) && detail.design.id === designId ? detail.design : null;
      return { status: res.status, detail: design ? detail : null, design };
    } catch {
      return { status: 0, detail: null, design: null };
    }
  }

  async function loadPictures() {
    let rows = null;
    try {
      const res = await fetchFn(`/api/design/${enc(designId)}/pictures`);
      rows = res.ok ? await res.json() : null;
    } catch { rows = null; }
    if (!st.destroyed && Array.isArray(rows)) pictures.load(rows);
  }

  function paintMissing(status) {
    if (status === 404) memory?.forget(designId);
    const line = make('div', 'empty-line is-err');
    line.setAttribute('role', 'alert');
    const acts = make('span', 'el-acts');
    if (status !== 404) {
      const retry = btn('btn btn-sm', 'Try again', { 'data-dz-retry': '' });
      retry.addEventListener('click', () => { void open(); });
      acts.append(retry);
    }
    const all = btn('btn btn-sm btn-quiet', 'All designs', { 'data-dz-all': '' });
    all.addEventListener('click', () => navigate('#design'));
    acts.append(all);
    line.append(make('span', 'el-t', status === 404 ? 'Design not found' : 'Could not load the design'), acts);
    root.replaceChildren(line);
  }

  function paintHead(design) {
    st.kindEl = make('span', 'chat-head-kind', kindWord(design.kind));
    st.moreBtn = btn('btn btn-sm btn-quiet btn-icon chat-head-btn', null, { 'aria-label': 'More', title: 'More', 'data-dz-more': '' });
    st.moreBtn.innerHTML = iconSvg('more', 16);
    repaintHead();
    return st.moreBtn;
  }
  function repaintHead() {
    if (!st.kindEl || st.destroyed || !headSlot) return;
    const sw = switchButton();
    if (st.kindEl.parentNode !== headSlot) { headSlot.replaceChildren(...(sw ? [sw] : []), st.kindEl, st.moreBtn); return; }
    for (const old of [...headSlot.querySelectorAll(':scope > [data-dz-switch]')]) old.remove();
    if (sw) headSlot.insertBefore(sw, st.kindEl);
  }
  function switchButton() {
    if (st.designs.length < 2 || typeof onSwitch !== 'function' || !st.design) return null;
    const title = st.design.title || 'Untitled design';
    const b = btn('btn btn-sm btn-quiet chat-head-switch', null, { 'data-dz-switch': '', 'aria-haspopup': 'menu', 'aria-label': `Switch design: ${title}` });
    const icon = make('span', 'chat-head-switch-icon');
    icon.innerHTML = iconSvg('chevron-down', 14);
    b.append(make('span', 'chat-head-switch-label', title), icon);
    b.addEventListener('click', () => {
      const items = st.designs.map((d) => ({ label: d.title || 'Untitled design', hint: kindWord(d.kind), checked: d.id === designId,
        onSelect: () => { if (d.id !== designId) onSwitch(d.id); } }));
      st.switchMenu = toggleMenu({ doc, anchor: b, label: 'Designs in this chat', items });
    });
    return b;
  }

  async function open() {
    const { status, design } = await loadDetail();
    if (st.destroyed) return;
    if (!design) { paintMissing(status); return; }
    st.design = design;
    st.status = typeof design.status === 'string' ? design.status : '';
    const moreBtn = paintHead(design);
    const slot = make('div', 'dz-chat-slot');
    root.replaceChildren(slot);
    st.chat = createChat({
      doc, host: slot, design, fetch: fetchFn, sendWs: send, confirm,
      setPick: (on) => { if (st.stage) st.stage.setPick(on); else if (on) void withStage().then((stage) => stage?.setPick(true)); },
      onRestored: () => st.stage?.loadRunDoc(),
      planList,
      unpin: (pinId, path) => st.stage?.unpin(pinId, path),
      onBusy: (on) => { st.busy = !!on; st.stage?.setChatBusy(on); },
      initial: takeStart(designId),
      pictures,
      onCards,
      onComposerChange: () => st.composer?.refresh(),
      restore: (text) => st.composer?.restore(text),
    });
    if (setComposer && st.chat.composer) {
      st.composer = setComposer({ ...st.chat.composer }) || null;
    }
    try { onCards(); } catch {}
    st.more = designMoreMenu({
      doc, win, button: moreBtn, getDesign: () => st.design, fetch: fetchFn, confirm, prompt, navigate, library: true,
      buildLive: () => OPEN_BUILD_STATUSES.includes(st.status), onDeleted, onForget: (id) => memory?.forget(id),
      onRenamed: (row) => {
        if (typeof row.title !== 'string' || !row.title) return;
        st.design.title = row.title;
        st.designs = st.designs.map((d) => (d.id === designId ? { ...d, title: row.title } : d));
        setTitle(row.title);
        repaintHead();
      },
    });
    void loadPictures();
    if (st.stageHost) await buildStage(st.stageHost);
  }

  async function buildStage(stageHost) {
    if (!st.design || st.stage || st.destroyed) return;
    const el = make('section', 'dz-stage');
    el.setAttribute('aria-label', 'Stage');
    stageHost.replaceChildren(el);
    const stage = createStage({
      doc, win, host: el, design: st.design, fetch: fetchFn, sendWs: send, pictures,
      onPicked: (p) => { st.chat?.addPin?.({ ...p, label: pinLabel(stage.model(), p) }); },
      onPlan: (rows) => { planList.paint(rows); },
      onExport: () => st.exp?.toggle(),
    });
    st.stage = stage;
    st.exp = createDesignExport({ doc, win, fetch: fetchFn, getDesign: () => st.design, anchor: stage.exportSlot });
    st.exp.setReady(st.status === 'done');
    if (st.busy) stage.setChatBusy(true);
    const { detail, design } = await loadDetail();
    if (st.stage !== stage) return;
    if (design) { st.design = { ...st.design, ...design }; st.status = typeof design.status === 'string' ? design.status : st.status; st.exp.setReady(st.status === 'done'); }
    await stage.open(detail || { design: st.design });
    if (st.stage !== stage) return;
    const saved = memory?.viewOf(designId);
    if (saved && stage.restoreView(saved) === 'dropped') memory.dropView(designId);
    if (memory) {
      st.onPageHide = () => memory.saveView(designId, stage.viewState());
      win.addEventListener('pagehide', st.onPageHide);
    }
  }

  const ready = open();

  function detachStage() {
    st.stageHost = null;
    st.opening = null;
    const { stage, exp } = st;
    st.stage = null;
    st.exp = null;
    if (stage) memory?.saveView(designId, stage.viewState());
    if (st.onPageHide) { win.removeEventListener('pagehide', st.onPageHide); st.onPageHide = null; }
    exp?.destroy();
    stage?.destroy();
  }

  return {
    designId,
    ready,
    attachStage(stageHost) {
      if (st.destroyed) return Promise.resolve();
      st.stageHost = stageHost;
      st.opening = ready.then(() => (st.stageHost === stageHost ? buildStage(stageHost) : null));
      return st.opening;
    },
    detachStage,
    hasStage: () => !!st.stage,
    stage: () => st.stage,
    pushFrame(f) {
      if (st.destroyed || !isObject(f) || f.designId !== designId) return;
      if (f.type === 'design-picture') pictures.push(f);
      st.stage?.pushFrame(f);
      st.chat?.pushDesignFrame?.(f);
      const status = f.type === 'design-build' ? f.status
        : f.type === 'design-snapshot' && isObject(f.build) && st.stage && f.buildId === st.stage.model().buildId ? f.build.status : null;
      if (typeof status === 'string') { st.status = status; st.exp?.setReady(status === 'done'); }
      else if (f.type === 'design-restored') st.exp?.setReady(true);
    },
    pushAskFrame(f) { st.chat?.pushAskFrame?.(f); },
    paintCard(host, block) { if (!st.chat?.paintCard) return false; return st.chat.paintCard(host, block) !== false; },
    setDesigns(list) {
      st.designs = Array.isArray(list) ? list.slice() : [];
      repaintHead();
    },
    dropCard(id) { st.chat?.dropCard?.(id); },
    onHello(opts) {
      st.stage?.onHello(opts);
      st.chat?.onHello?.();
      pictures.gap();
      void loadPictures();
    },
    destroy() {
      if (st.destroyed) return;
      if (st.switchMenu?.el?.isConnected) closeMenus();
      st.destroyed = true;
      detachStage();
      st.chat?.destroy?.();
      st.more?.destroy();
      planList.destroy();
      headSlot?.replaceChildren();
      root.remove();
    },
  };
}
