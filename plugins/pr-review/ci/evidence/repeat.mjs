export const UNSTABLE = 'unstable: it failed, then passed when repeated. ';
export const ON_BASE = 'already on the base: it fails the same way on the base branch. ';
export const NEW_IN_PR = 'new in this pull request: it failed twice on the head and passed on the base branch. ';
export const NOT_COMPARED = '; not compared with the base: ';

const clip = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 500);

const notCompared = (check, reason) => ({ ...check, status: 'fail', detail: clip(`${check.detail ?? ''}${NOT_COMPARED}${reason}`) });

export function settleRepeat({ first, repeat, base, baseError }) {
  const by = (list) => new Map((list ?? []).map((x) => [x.id, x]));
  const again = by(repeat);
  const onBase = by(base);
  return first.map((c) => {
    if (c.status !== 'fail') return c;
    if (repeat === null) return notCompared(c, 'the checks ran out of time');
    const second = again.get(c.id);
    if (second && second.status !== 'fail') return { ...c, status: 'warn', detail: clip(`${UNSTABLE}${c.detail ?? ''}`) };
    const shown = second ?? c;
    if (baseError) return notCompared(shown, baseError);
    if (!base) return notCompared(shown, 'the base gave no result for it');
    const b = onBase.get(c.id);
    if (!b) return notCompared(shown, 'the base gave no result for it');
    if (b.status === 'fail') return { ...shown, status: 'warn', detail: clip(`${ON_BASE}${shown.detail ?? ''}`) };
    if (b.status === 'not-run') return notCompared(shown, 'the base did not run it');
    return { ...shown, detail: clip(`${NEW_IN_PR}${shown.detail ?? ''}`) };
  }).map((c) => (c.detail === undefined ? (delete c.detail, c) : c));
}
