export const UNSTABLE = 'unstable: it failed, then passed when repeated. ';
export const ON_BASE = 'already on the base: it fails the same way on the base branch. ';
export const SAME_ON_BASE = 'already on the base: the base branch shows the same. ';
export const MORE_THAN_BASE = '; the base branch shows less: ';
export const WARN_NOT_COMPARED = '; not compared with the base';
export const NEW_IN_PR = 'new in this pull request: it failed twice on the head and passed on the base branch. ';
export const NOT_COMPARED = '; not compared with the base: ';

const OWN_LABELS = [UNSTABLE, ON_BASE, SAME_ON_BASE, NEW_IN_PR].map((t) => t.slice(0, t.indexOf(':')));

const lead = (t) => t.replace(/^[\p{Cf}\p{Z}\s]+/u, '');
const spaced = (t) => t.replace(/[\p{Zs}\p{Cf}]/gu, (c) => (/\p{Cf}/u.test(c) ? '' : ' '));

export function stripOwnLabels(detail) {
  let text = lead(String(detail));
  for (let hit = true; hit;) {
    const flat = spaced(text.slice(0, 60)).toLowerCase();
    const label = OWN_LABELS.find((l) => flat.startsWith(l) && (flat[l.length] === ':' || flat.length === l.length || (l.includes(' ') && /^\s/.test(flat.slice(l.length)))));
    hit = Boolean(label);
    if (label) {
      let seen = 0;
      let at = 0;
      while (seen < label.length && at < text.length) { if (!/\p{Cf}/u.test(text[at])) seen++; at++; }
      text = lead(text.slice(at).replace(/^[\p{Cf}]*:/u, ''));
    }
  }
  return text;
}

const plainText = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ');

function labelled(prefix, own, suffix = '') {
  const head = plainText(prefix);
  const tail = plainText(suffix);
  return head + plainText(own).slice(0, Math.max(0, 500 - head.length - tail.length)) + tail;
}

export const isNotCompared = (c) => c?.status === 'fail' && typeof c.detail === 'string' && c.detail.includes(NOT_COMPARED);

const notCompared = (check, reason) => ({ ...check, status: 'fail', detail: labelled('', check.detail, NOT_COMPARED + reason) });

const amountOf = (c) => Number(/^(\d+) /.exec(c.detail ?? '')?.[1] ?? NaN);
export const isOpenWarning = (c) => c.status === 'warn' && c.kind === 'nonfunctional' && ![UNSTABLE, ON_BASE].some((t) => c.detail?.startsWith(t));

const missingOf = (c) => (/^missing: /.test(c.detail ?? '') ? c.detail.slice(9).split(', ') : null);
function noMoreThan(c, b) {
  const [now, was] = [missingOf(c), missingOf(b)];
  if (now && was) return now.every((x) => was.includes(x));
  return Number.isNaN(amountOf(c)) || Number.isNaN(amountOf(b)) ? c.detail === b.detail : amountOf(c) <= amountOf(b);
}

export function settleWarnings(checks, base) {
  const onBase = new Map((base ?? []).map((c) => [c.id, c]));
  return checks.map((c) => {
    if (!isOpenWarning(c)) return c;
    const b = onBase.get(c.id);
    const wider = b?.status === 'fail' && /(^|-)nf-overflow-/.test(b.id);
    if (!b || b.status === 'not-run' || (b.status === 'fail' && !wider)) return { ...c, detail: labelled('', c.detail, WARN_NOT_COMPARED) };
    if (b.status === 'pass') return c;
    return { ...c, detail: wider || noMoreThan(c, b) ? labelled(SAME_ON_BASE, c.detail) : labelled('', c.detail, MORE_THAN_BASE + plainText(b.detail).slice(0, 150)) };
  });
}

export function settleRepeat({ first, repeat, base, baseError }) {
  const by = (list) => new Map((list ?? []).map((x) => [x.id, x]));
  const again = by(repeat);
  const onBase = by(base);
  return first.map((c) => {
    if (c.status !== 'fail') return c;
    if (repeat === null) return notCompared(c, 'the checks ran out of time');
    const second = again.get(c.id);
    if (second?.status === 'pass') return { ...c, status: 'warn', detail: labelled(UNSTABLE, c.detail) };
    if (second?.status !== 'fail') return notCompared(c, 'it was not confirmed by a repeat');
    const shown = second;
    if (baseError) return notCompared(shown, baseError);
    if (!base) return notCompared(shown, 'the base gave no result for it');
    const b = onBase.get(c.id);
    if (!b) return notCompared(shown, 'the base gave no result for it');
    if (b.status === 'fail') return { ...shown, status: 'warn', detail: labelled(ON_BASE, shown.detail) };
    if (b.status === 'not-run') return notCompared(shown, 'the base did not run it');
    return { ...shown, detail: labelled(NEW_IN_PR, shown.detail) };
  }).map((c) => (c.detail === undefined ? (delete c.detail, c) : c));
}
