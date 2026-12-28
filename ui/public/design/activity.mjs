import { OPEN_BUILD_STATUSES } from '../../../src/shared/design-names.mjs';

const PLAIN_TITLE = 'Design';

const realTitle = (t) => typeof t === 'string' && t.trim() !== '';
const waitingOf = (n) => (Number(n) > 0 ? Math.floor(Number(n)) : 0);

export function createDesignActivity({ loadTitle, onChange }) {
  const rows = new Map();
  const titles = new Map();
  const asked = new Set();

  const titleOf = (designId) => titles.get(designId) ?? PLAIN_TITLE;
  const learn = (designId, title) => {
    if (!realTitle(title)) return;
    titles.set(designId, title);
    const row = rows.get(designId);
    if (!row) return;
    row.title = title;
    onChange();
  };

  return {
    hello(list) {
      rows.clear();
      for (const d of Array.isArray(list) ? list : []) {
        if (!d || typeof d.designId !== 'string' || !d.designId) continue;
        if (realTitle(d.title)) titles.set(d.designId, d.title);
        rows.set(d.designId, { designId: d.designId, title: titleOf(d.designId), status: d.status, waiting: waitingOf(d.waiting) });
      }
    },
    frame(f) {
      if (f?.type !== 'design-build' || typeof f.designId !== 'string' || !f.designId) return false;
      const id = f.designId;
      if (!OPEN_BUILD_STATUSES.includes(f.status)) return rows.delete(id);
      const waiting = waitingOf(f.waiting);
      const row = rows.get(id);
      if (row) {
        if (row.status === f.status && row.waiting === waiting) return false;
        row.status = f.status;
        row.waiting = waiting;
        return true;
      }
      rows.set(id, { designId: id, title: titleOf(id), status: f.status, waiting });
      if (!titles.has(id) && !asked.has(id)) {
        asked.add(id);
        loadTitle(id).then((title) => learn(id, title), () => {});
      }
      return true;
    },
    items() {
      return [...rows.values()].map(({ designId, title, status, waiting }) => ({ designId, title, status, waiting }));
    },
  };
}
