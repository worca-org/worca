import { openGuideDialog } from './guide-dialog.mjs';
import { guideFor, areaOfRoute } from './area-guides.mjs';
import { howtoButtonElement, nameHowtoButton, paintHowtoMark } from './howto-button.mjs';
import { isGuideSeen } from '../../../src/shared/how-it-works/areas.mjs';
import { pageTitle } from '../topnav.mjs';

const MODAL_ID = 'how-it-works-modal';
const TOUR_LABEL = 'Show me in the product';
const PAGE_CLASS = 'page-howto';
const WORKFLOWS_ID = 'wfv-howto-btn';
const WORKSPACES_BTN_ID = 'ws-howto-btn';
const LIST_AREAS = new Set(['chat', 'design']);

const nameOf = (area) => `How ${area === 'design' ? 'Design' : pageTitle(area)} works`;

function seenPatch(areaId) {
  return areaId === 'workspaces' ? { workspaceGuideSeen: true } : { guidesSeen: { [areaId]: true } };
}

function withSeen(status, areaId) {
  if (areaId === 'workspaces') return { ...status, workspaceGuideSeen: true };
  return { ...status, guidesSeen: { ...status.guidesSeen, [areaId]: true } };
}

function buildArt(doc, art) {
  if (!art || art.kind !== 'sample') return [];
  const fig = doc.createElement('figure');
  fig.className = 'wg-art';
  const ul = doc.createElement('ul');
  for (const text of art.items) {
    const li = doc.createElement('li');
    li.textContent = text;
    ul.append(li);
  }
  const cap = doc.createElement('figcaption');
  cap.className = 'wg-caption';
  cap.textContent = art.caption;
  fig.append(ul, cap);
  return [fig];
}

export function createHowItWorks({ doc, getStatus, setStatus, postPrefs, startTour, log = console.error }) {
  let route = null;
  let handle = null;
  let workflows = null;

  const currentArea = () => areaOfRoute(route);
  const byId = (id) => doc.getElementById(id);
  const isNew = (area) => !!area && isGuideSeen(getStatus(), area) === false;
  const pageButtons = () => [...doc.querySelectorAll(`.${PAGE_CLASS}[data-howto-area]`)];

  function button(area, { size = 'sm' } = {}) {
    if (!guideFor(area)) return null;
    const el = howtoButtonElement(doc, { cls: PAGE_CLASS, area, label: nameOf(area), size: size === 'md' ? 'md' : 'sm' });
    el.addEventListener('click', () => open(el.dataset.howtoArea));
    paintHowtoMark(el, isNew(area));
    return el;
  }

  function fillSlots() {
    for (const slot of doc.querySelectorAll('[data-howto-slot]')) {
      if (slot.querySelector(`.${PAGE_CLASS}`)) continue;
      const el = button(slot.dataset.howtoSlot, { size: slot.dataset.howtoSize });
      if (el) slot.append(el);
    }
  }

  function mount() {
    fillSlots();
    if (!byId(WORKFLOWS_ID)) {
      const host = byId('wfv-howto-slot');
      if (host) {
        const el = howtoButtonElement(doc, { id: WORKFLOWS_ID, cls: 'wfv-howto' });
        el.hidden = true;
        el.addEventListener('click', () => { const a = currentArea(); if (a) open(a); });
        host.append(el);
      }
    }
    workflows = byId(WORKFLOWS_ID);
  }

  function paintMarks() {
    for (const btn of pageButtons()) paintHowtoMark(btn, isNew(btn.dataset.howtoArea));
    paintHowtoMark(workflows, isNew('workflows'));
    paintHowtoMark(byId(WORKSPACES_BTN_ID), isNew('workspaces'));
  }

  function syncRoute(name) {
    if (name !== route && handle) handle.close('close');
    route = name;
    const area = currentArea();
    fillSlots();
    if (LIST_AREAS.has(area)) {
      for (const btn of pageButtons()) {
        if (!LIST_AREAS.has(btn.dataset.howtoArea) || btn.dataset.howtoArea === area) continue;
        btn.dataset.howtoArea = area;
        nameHowtoButton(btn, nameOf(area));
      }
    }
    if (workflows) workflows.hidden = area !== 'workflows';
    paintMarks();
  }

  async function markSeen(areaId) {
    const status = getStatus();
    if (status) setStatus(withSeen(status, areaId));
    try {
      const result = await postPrefs(seenPatch(areaId));
      if (result == null) log(`how-it-works: could not record "${areaId}" as seen`);
    } catch (err) {
      log(`how-it-works: could not record "${areaId}" as seen`, err);
    }
  }

  function open(areaId) {
    const guide = guideFor(areaId);
    if (!guide || handle) return;
    handle = openGuideDialog({
      doc,
      id: MODAL_ID,
      steps: guide.steps,
      buildArt,
      tour: guide.tour ? { label: TOUR_LABEL } : null,
      dataset: { area: areaId },
      onClose: (how) => {
        handle = null;
        if (how === 'tour' && guide.tour) {
          Promise.resolve(startTour(guide.tour)).catch((err) => log(`how-it-works: could not start the "${guide.tour}" tour`, err));
        }
      },
    });
    markSeen(areaId);
    paintMarks();
  }

  return { mount, syncRoute, paintMarks, open, markSeen, button };
}
