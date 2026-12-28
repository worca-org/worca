import { finishedTry } from './criteria-verdicts.mjs';
import { ANSWERS_NEEDED, AGREE_MIN } from './criteria.mjs';

export function byCriterionModel({ examples = [], hasA = true, tries = [] }) {
  const done = tries.filter((t) => t.status === 'passed' || t.status === 'failed');
  const rows = [];
  for (const ex of examples) {
    const mine = done.filter((t) => t.exampleId === ex.id);
    const items = [
      ...(ex.criteria || []).map((c) => ({ key: `k:${c.id}`, label: c.text, exact: false, trust: (ex.trust || {})[c.id] || null,
        pick: (v) => (v.criteria || []).find((x) => x.id === c.id) })),
      ...(ex.checks || []).filter((k) => k.said).map((k) => ({ key: `c:${k.id}`, label: k.said, exact: true, trust: { state: 'exact', decides: true },
        pick: (v) => (v.checks || []).find((x) => x.id === k.id) })),
    ];
    for (const it of items) {
      const count = (side) => {
        let met = 0; let of = 0;
        for (const t of mine.filter((x) => x.side === side)) {
          const r = t.verdict ? it.pick(t.verdict) : null;
          if (r && (r.met === true || r.met === false)) { of += 1; if (r.met) met += 1; }
        }
        return { met, of };
      };
      const a = hasA ? count('a') : null;
      const b = count('b');
      let diff = null;
      if (a && a.of && b.of) {
        const d = b.met / b.of - a.met / a.of;
        if (Math.abs(d) * Math.min(a.of, b.of) >= 1 - 1e-9) diff = d > 0 ? 'better' : 'worse';
      }
      const uneven = mine.some((t) => { const r = t.verdict ? it.pick(t.verdict) : null; return !!(r && r.uneven); })
        || (!it.exact && mine.some(finishedTry) && !b.of && !(a && a.of));
      const decides = !!(it.trust && it.trust.decides) && !uneven;
      rows.push({ key: `${ex.id}|${it.key}`, label: it.label, exampleName: ex.name, exact: it.exact, trust: it.trust, a, b,
        changed: decides ? diff : null, unreliableChange: !decides && !uneven && !!diff, uneven });
    }
  }
  const allMet = (r) => r.b.of > 0 && r.b.met === r.b.of && (!r.a || (r.a.of > 0 && r.a.met === r.a.of));
  const plainTrust = (r) => r.trust && (r.trust.state === 'reliable' || r.trust.state === 'exact');
  const collapsed = (r) => !r.changed && !r.unreliableChange && !r.uneven && allMet(r) && plainTrust(r);
  const rank = (r) => (r.changed === 'worse' ? 0 : r.changed === 'better' ? 1 : 2);
  const shown = rows.filter((r) => !collapsed(r)).map((r, i) => ({ r, i })).sort((x, y) => rank(x.r) - rank(y.r) || x.i - y.i).map((x) => x.r);
  return { rows: shown, more: rows.length - shown.length };
}

export function checkingCounts(trusts) {
  const list = (trusts || []).filter(Boolean);
  const is = (...s) => list.filter((t) => s.includes(t.state)).length;
  return { total: list.length, reliable: is('reliable', 'exact'), unreliable: is('unreliable'), waiting: is('confirm', 'collecting') };
}

const pct = (a, n) => (n ? Math.round((a / n) * 100) : 0);
export function trustReportModel({ criteria = [], rounds = [], pairs = [], proofs = { found: 0, of: 0 }, lastAt = null, costUsd = 0, exactChecks = 0 }) {
  const once = new Map();
  criteria.forEach((c, i) => { if (c.trust) once.set(c.trustKey != null ? c.trustKey : `row${i}`, c.trust); });
  const n = [...once.values()].reduce((s, t) => s + t.n, 0);
  const agree = [...once.values()].reduce((s, t) => s + t.agree, 0);
  let caught = 0; let of = 0; const missedOn = [];
  for (const r of rounds) {
    const planted = r.cards.filter((c) => c.planted && (!c.blind || c.answer === false));
    const miss = planted.filter((c) => c.met === true && c.answer !== true).length;
    of += planted.length; caught += planted.length - miss;
    if (miss) missedOn.push(r.criterionText);
  }
  const sameRounds = rounds.filter((r) => r.same.of > 0);
  const padRounds = rounds.filter((r) => r.padding.of > 0);
  const again = sameRounds.filter((r) => r.same.n === r.same.of).length;
  const fooled = padRounds.filter((r) => r.padding.n < r.padding.of).length;
  const pairsSame = pairs.filter((p) => p.winner && p.winner !== 'unsure').length;
  const state = (ok, any) => (!any ? 'none' : ok ? 'good' : 'bad');
  const share = (ok, of) => ok === of || (of >= ANSWERS_NEEDED && ok >= AGREE_MIN * of);
  const tests = [
    { key: 'planted', state: state(caught === of, of), caught, of, missedOn },
    { key: 'again', state: state(again === sameRounds.length, sameRounds.length), n: again, of: sameRounds.length },
    { key: 'order', state: state(share(pairsSame, pairs.length), pairs.length), n: pairsSame, of: pairs.length },
    { key: 'longer', state: state(fooled === 0, padRounds.length), fooled },
    { key: 'proof', state: state(share(proofs.found, proofs.of), proofs.of), n: proofs.found, of: proofs.of },
    { key: 'people', state: n > 0 && n < ANSWERS_NEEDED ? 'waiting' : state(n > 0 && agree / n >= AGREE_MIN, n >= ANSWERS_NEEDED), n, agree, pct: pct(agree, n) },
  ];
  const seen = new Set();
  const first = criteria.filter((c, i) => { const key = c.trustKey != null ? c.trustKey : `row${i}`; if (seen.has(key)) return false; seen.add(key); return true; });
  const todoOf = (kind, s) => first.filter((c) => c.trust && c.trust.state === s)
    .map((c) => ({ kind, exampleId: c.exampleId, exampleName: c.exampleName, criterionId: c.criterionId, text: c.text }));
  const todo = [...todoOf('fix', 'unreliable'), ...todoOf('confirm', 'confirm')];
  const k = checkingCounts([...criteria.map((c) => c.trust), ...Array.from({ length: exactChecks }, () => ({ state: 'exact' }))]);
  return { state: !criteria.length && !exactChecks ? 'no-criteria' : n === 0 && k.waiting ? 'no-answers' : 'ready', colleagues: false,
    tiles: { agree: { n, agree }, planted: { caught, of, missedOn }, trusted: { n: k.reliable, of: k.total, unreliable: k.unreliable, waiting: k.waiting } },
    tests, todo, lastAt, costUsd };
}
