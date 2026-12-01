// ui/public/marketplace/import-scope-section.mjs — "Repositories this connection covers" in the manage sheet (FEAT-2 plan D3, §4.3).
// A task source that declares importScope: "projects" brings tickets into Requirements only from the projects chosen here. None
// chosen: nothing can be brought in. Host-drawn like ticket-updates-section.mjs, but with no flag and no rules: every read goes
// through /api/plugins/:name/import-scope, the sheet owns Save (this module says when it is dirty and hands over the PUT body).
// Pure DOM; `doc` and `api` are injected.
import { icon } from '../icons.mjs';
import { openProjectsPopover } from './projects-popover.mjs';

export const SCOPE_COPY = Object.freeze({
  title: 'Repositories this connection covers',
  hint: 'Requirements brings in issues only from these repositories. None chosen: nothing can be brought in.',
  add: 'Add repositories…',
  byName: 'Add by name',
  byNamePlaceholder: 'owner/repo',
  byNameButton: 'Add',
  badName: 'A repository is written owner/repo, for example octo/hello.',
});
export const notSavedLine = (tracker) => `Save this connection first. The covered repositories are read through ${tracker}.`;
/** A repository as GitHub names it: an owner of 1 to 39 letters, digits or inner hyphens, a repo of 1 to 100 of letters, digits, ".", "_" or "-". */
export const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const validName = (v) => REPO_NAME.test(v) && !/\/\.\.?$/.test(v);

const list = (v) => (Array.isArray(v) ? v : []);
let instances = 0;   // two sections on one page never share an element id

/**
 * @param {{doc:Document, api:(m:string,u:string,b?:object)=>Promise<{ok:boolean,status:number,data:any}>, plugin:string, sourceId:string,
 *   profile?:string|null, tracker?:string, popHost?:Element|null}} o
 */
export function createImportScope({ doc, api, plugin, sourceId, profile = null, tracker = 'the tracker', popHost = null }) {
  const mk = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const enc = encodeURIComponent;
  const base = `/api/plugins/${enc(plugin)}/import-scope`;
  const query = `sourceId=${enc(sourceId)}${profile ? `&profile=${enc(profile)}` : ''}`;
  const sid = `${String(sourceId).replace(/[^A-Za-z0-9_-]/g, '-')}-${++instances}`;
  const el = mk('section', 'mk-scope');
  el.hidden = true;
  el.dataset.sourceId = sourceId;
  let info = null;
  let projects = [];   // [{ value, label }] chosen, in the order chosen
  let baseline = '';
  let destroyed = false;
  let popover = null;
  let projectsPromise = null;
  const refs = {};

  function projectList() {
    if (!projectsPromise) {
      const p = api('GET', `${base}/projects?${query}`).then((r) => {
        if (r?.ok) return list(r.data?.projects);
        throw new Error(r?.data?.error || 'Worca could not finish that. Try again.');
      });
      p.catch(() => { if (projectsPromise === p) projectsPromise = null; });
      projectsPromise = p;
    }
    return projectsPromise;
  }
  const collect = () => ({ projects: projects.map(({ value, label }) => ({ value, label })) });
  const has = (v) => projects.some((p) => p.value.toLowerCase() === String(v).toLowerCase());

  function renderChips() {
    refs.chips.replaceChildren(...projects.map((p) => {
      const c = mk('span', 'chip mk-tu-chip');
      c.setAttribute('role', 'listitem');
      c.dataset.value = p.value;
      c.append(mk('span', 'mk-mono mk-tu-key', p.value));
      const x = mk('button', 'mk-tu-x');
      x.type = 'button';
      x.setAttribute('aria-label', `Remove ${p.value}`);
      x.append(icon(doc, 'x', 12));
      x.addEventListener('click', () => { projects = projects.filter((y) => y.value !== p.value); renderChips(); refs.add.focus(); });
      c.append(x);
      return c;
    }));
  }
  function openPopover() {
    popover = openProjectsPopover({ doc, anchor: refs.add, host: popHost || doc.body, profileLabel: tracker, tracker, label: 'Repositories this connection covers',
      isPicked: (v) => has(v), pickedCount: () => projects.length, loadProjects: projectList,
      onToggle: (p, on) => {
        const v = String(p.value);
        if (on && !has(v)) projects.push({ value: v, label: v });
        if (!on) projects = projects.filter((x) => x.value.toLowerCase() !== v.toLowerCase());
        renderChips();
      },
      onClose: () => { popover = null; } });
  }
  function addByName() {
    const v = refs.name.value.trim();
    if (!validName(v)) { refs.nameMsg.textContent = SCOPE_COPY.badName; refs.name.setAttribute('aria-invalid', 'true'); return; }
    refs.nameMsg.textContent = '';
    refs.name.removeAttribute('aria-invalid');
    if (!has(v)) projects.push({ value: v, label: v });
    refs.name.value = '';
    renderChips();
  }
  function block() {
    const b = mk('div', 'mk-tu-block mk-scope-block');
    const hid = `mk-scope-h-${sid}`;
    const h = mk('h5', 'mk-tu-h', SCOPE_COPY.title);
    h.id = hid;
    refs.chips = mk('div', 'mk-tu-chips');
    refs.chips.setAttribute('role', 'list');
    refs.chips.setAttribute('aria-labelledby', hid);
    refs.add = mk('button', 'btn btn-sm mk-tu-add-projects', SCOPE_COPY.add);
    refs.add.prepend(icon(doc, 'plus', 12));
    refs.add.type = 'button';
    refs.add.setAttribute('aria-haspopup', 'dialog');
    refs.add.setAttribute('aria-expanded', 'false');
    refs.add.addEventListener('click', () => (popover ? popover.close() : openPopover()));
    const row = mk('div', 'mk-tu-chiprow');
    row.append(refs.chips, refs.add);
    const nameId = `mk-scope-n-${sid}`;
    const nameLabel = mk('label', 'sr-only', SCOPE_COPY.byName);
    nameLabel.htmlFor = nameId;
    refs.name = mk('input', 'input mk-scope-name');
    refs.name.id = nameId;
    refs.name.type = 'text';
    refs.name.placeholder = SCOPE_COPY.byNamePlaceholder;
    refs.name.autocomplete = 'off';
    refs.name.setAttribute('aria-describedby', `${nameId}-msg`);
    refs.name.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addByName(); } });
    const go = mk('button', 'btn btn-sm mk-scope-addname', SCOPE_COPY.byNameButton);
    go.type = 'button';
    go.addEventListener('click', addByName);
    refs.nameMsg = mk('p', 'form-msg err mk-scope-msg');
    refs.nameMsg.id = `${nameId}-msg`;
    refs.nameMsg.setAttribute('role', 'alert');
    const byName = mk('div', 'mk-tu-chiprow mk-scope-byname');
    byName.append(nameLabel, refs.name, go);
    b.append(h, row, byName, refs.nameMsg, mk('p', 'hint', SCOPE_COPY.hint));
    renderChips();
    return b;
  }
  function paint() {
    if (info.connection !== 'saved') { el.replaceChildren(mk('h4', 'subsection-title', SCOPE_COPY.title), mk('p', 'hint mk-tu-new', notSavedLine(tracker))); return; }
    el.replaceChildren(block());
  }

  async function load() {
    const r = await api('GET', `${base}?${query}`);
    if (destroyed) return { available: false };
    if (!r?.ok || !r.data?.available) { el.hidden = true; return { available: false }; }
    info = r.data;
    projects = list(info.projects).filter((p) => p && p.value).map((p) => ({ value: String(p.value), label: String(p.label || p.value) }));
    baseline = JSON.stringify(collect());
    el.hidden = false;
    paint();
    return { available: true, saved: !!info.saved, connection: info.connection };
  }

  return {
    el,
    load,
    dirty: () => !!info && info.connection === 'saved' && JSON.stringify(collect()) !== baseline,
    body: () => ({ sourceId, ...(profile ? { profile } : {}), ...collect() }),
    markSaved(sent) {
      baseline = JSON.stringify({ projects: sent.projects });
      if (info) info = { ...info, saved: true };
    },
    destroy() {
      destroyed = true;
      popover?.close(false);
    },
  };
}
