import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { checkedFrom } from '../gate/evidence.mjs';
import { readBaseFile, DEFAULTS_DIR } from '../gate/criteria.mjs';
import { unreadFrom } from '../gate/earlier.mjs';
import { linkIssues } from '../gate/scan-checkout.mjs';
import { mergeIssues, cleanText } from '../assemble/merge.mjs';
import { scoreReview, validateScoreConfig, lensesOf, SEVERITIES } from '../assemble/score.mjs';
import { validateTemplate, renderComment, countPhrase, pointsRoom, RECHECK_PLACEHOLDERS } from '../assemble/template.mjs';
import { validateVoice, allPassed, browserLine, isUntried, quote, lightOf, signatureLine, lineComment, leftOutLine, oneLine, POINTS_MARK, PUSH } from '../assemble/voice.mjs';
import { stateOf } from '../assemble/state.mjs';
import { browserIssues, judgeInBrowser, withProof } from '../assemble/tryout.mjs';
import { detailsOf, howToSee, quietLine, say, settlePoints, sortPoints, storyEvidence, storyPoints, tried } from '../assemble/story.mjs';
import { checkWords, factsOf } from '../assemble/words.mjs';
import { isSerious, partsNotRead, raisedIn, reviewsIn, setAsideOf, setAsideLine } from '../assemble/set-aside.mjs';
import { notAboutTests, withoutTests } from '../assemble/tests-off.mjs';
import { readJudged, decidePoints, splitNew, keepRaised, capNew, pointOfIssue, recheckHeading, closedLines } from '../assemble/recheck.mjs';

const MAX_BYTES = 256 * 1024;
const safeDir = (d) => { const s = String(d || ''); return s && !s.startsWith('/') && !s.startsWith('-') && !s.split('/').includes('..') && !s.includes('\\'); };
const safeFile = (f) => { const s = String(f || ''); return s && !s.includes('/') && !s.includes('\\') && !s.includes('..') && !s.startsWith('-'); };

const NO_CHALLENGE = /^pr-challenge-none-cycle(\d+)\.md$/;

function cycleOf({ inputs, outputs }) {
  const from = (path, re) => re.exec(basename(String(path ?? '')))?.[1];
  return from(inputs?.challenged?.path, /^pr-challenged-cycle(\d+)\.md$/) ?? from(inputs?.challenged?.path, NO_CHALLENGE) ?? from(outputs?.issues?.path, /^pr-issues-cycle(\d+)\.json$/);
}

function challengeVerdict({ dir, inputs, outputs }) {
  const n = cycleOf({ inputs, outputs });
  if (n === undefined) throw new Error('prReviewAssemble: cannot tell which challenge result to read: the challenged input and the issues output carry no cycle');
  if (NO_CHALLENGE.test(basename(String(inputs?.challenged?.path ?? '')))) return { issues: [], dropped: [], opening: '', light: '' };
  const file = `pr-challenge-cycle${n}.json`;
  let text;
  try { text = readFileSync(join(dir, file), 'utf8'); } catch (err) {
    if (err?.code === 'ENOENT') throw new Error('prReviewAssemble: no challenge verdict in the run folder: the workflow must run prReviewChallenge before assemble');
    throw err;
  }
  let v;
  try { v = JSON.parse(text); } catch (err) {
    throw new Error(`prReviewAssemble: ${file} is not valid JSON (${err.message})`);
  }
  const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
  const bad = !isObj(v) ? 'it is not a JSON object'
    : !Array.isArray(v.issues) ? '"issues" is not a list'
      : v.issues.some((i) => !isObj(i) || !SEVERITIES.includes(String(i.severity ?? '').toLowerCase())) ? 'an issue has no known severity' : null;
  if (bad) throw new Error(`prReviewAssemble: ${file} is not a challenge result (${bad}), so no review is written`);
  v.opening = typeof v.opening === 'string' ? v.opening : '';
  v.light = typeof v.light === 'string' ? v.light : '';
  return v;
}

function lookedAt(scan) {
  const whole = scan.recheck.reviewers ?? scan.reviewers;
  const lenses = scan.recheck.join?.lenses;
  if (!lenses) return whole;
  return Object.fromEntries(Object.keys(whole).map((lens) => [lens, { needed: whole[lens]?.needed !== false && lenses[lens]?.joins === true }]));
}

function inRepoOf(cwd, base) {
  const has = (rev, path) => spawnSync('git', ['cat-file', '-t', `${rev}:${path}`], { cwd, encoding: 'utf8' }).stdout?.trim() === 'blob';
  return (path) => has('HEAD', path) || (Boolean(base) && has(base, path));
}

function readScan(inputs) {
  let scan = null;
  try { scan = JSON.parse(readFileSync(inputs.scan.path, 'utf8')); } catch {}
  if (!scan || scan.version !== 1) throw new Error("prReviewAssemble: the gate's scan is missing or not version 1");
  return scan;
}

function baseFile({ cwd, base, dir, file, fallback, check, warn }) {
  const builtIn = () => check(readFileSync(join(DEFAULTS_DIR, fallback), 'utf8')).value;
  const path = `${String(dir).replace(/\/+$/, '')}/${file}`;
  let text = null;
  let problem = null;
  try { text = readBaseFile({ cwd, base, path }); } catch (err) { problem = `could not be read (${err.message})`; }
  if (text === null && !problem) {
    if (file !== fallback) warn(`${path} is not on ${base}; the plugin's default was used`);
    return { value: builtIn(), source: 'default' };
  }
  if (!problem) {
    const r = Buffer.byteLength(text) > MAX_BYTES ? { ok: false, errors: [`${file}: larger than 256 KiB`] } : check(text);
    if (r.ok) return { value: r.value, source: 'project' };
    problem = `is not valid (${r.errors[0]})`;
  }
  warn(`${path} on ${base} ${problem}; the plugin's default was used`);
  return { value: builtIn(), source: 'default' };
}

function checkScore(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch (err) { return { ok: false, errors: [`score.json: not valid JSON: ${err.message}`] }; }
  return validateScoreConfig(parsed);
}
const checkVoice = (text) => {
  let parsed;
  try { parsed = JSON.parse(text); } catch (err) { return { ok: false, errors: [`voice.json: not valid JSON: ${err.message}`] }; }
  return validateVoice(parsed);
};
const checkTemplate = (text) => { const v = validateTemplate(text); return v.ok ? { ok: true, value: text } : v; };
const checkRecheck = (text) => {
  const v = validateTemplate(text, { name: 'recheck.md', placeholders: RECHECK_PLACEHOLDERS, required: 'points' });
  return v.ok ? { ok: true, value: text } : v;
};
const HELD_WHY = 'The review was held; the point stays as it was.';

function verdictWord(policy, issues) {
  if (policy === 'never') return 'comment';
  const asks = policy === 'critical' ? ['critical'] : ['critical', 'major'];
  return issues.some((i) => asks.includes(i.severity)) ? 'request_changes' : 'comment';
}

const quoted = (p) => `\`${cleanText(p).replace(/[\u0000-\u001f\u007f`]/g, ' ').slice(0, 80)}\``;
const diffSentence = (scan, reasons) => {
  const c = scan.diffCut;
  if (!reasons.includes('diff') || !c || !Number.isInteger(c.count) || c.count < 1) return '';
  const list = (x) => (Array.isArray(x) ? x.filter((p) => typeof p === 'string') : []);
  const binary = list(c.binary);
  const shown = [...list(c.cut), ...list(c.left).filter((p) => !binary.includes(p))].slice(0, 5);
  const total = c.count - binary.length;
  const more = total - shown.length;
  const size = total < 1 ? '' : `The diff was too large to read in full: ${shown.map(quoted).join(', ')}${more > 0 ? `, and ${more} more` : ''} ${shown.length + (more > 0 ? more : 0) === 1 ? 'was' : 'were'} left out or cut.`;
  const bin = binary.slice(0, 5);
  const moreBin = binary.length - bin.length;
  const asBinary = bin.length ? `The diff shows these files as binary, so they were not read: ${bin.map(quoted).join(', ')}${moreBin > 0 ? `, and ${moreBin} more` : ''}.` : '';
  return [size, asBinary].filter(Boolean).join(' ');
};
const beforeSentence = (scan) => {
  const u = scan.unreadBefore;
  const total = u ? u.paths.length + u.more : 0;
  if (!total) return '';
  const shown = u.paths.slice(0, 5).map(quoted);
  const more = total - shown.length;
  const named = [...shown, ...(more > 0 ? [shown.length ? `and ${more} more` : `${more} file${more === 1 ? '' : 's'}`] : [])].join(', ');
  return `An earlier review could not read all of the diff, and this one did not read that part either: ${named}.`;
};
const coverageSentence = (scan) => {
  if (['done', 'not-needed'].includes(scan.evidence?.tryout?.status)) return '';
  const n = (scan.notCovered?.count ?? 0) - (isUntried(scan.evidence) ? scan.evidence.untried?.count ?? 0 : 0);
  return Number.isInteger(n) && n > 0 ? `No browser check covers ${n} changed file${n === 1 ? '' : 's'}.` : '';
};
const notCheckedText = (scan, reasons, setAside) => {
  const unknown = scan.conflict?.status === 'unknown' ? `I could not tell whether this pull request has a conflict with ${quote(scan.conflict.base)}.` : '';
  const good = [setAsideLine(setAside.length), coverageSentence(scan)].filter(Boolean).join(' ');
  const diff = [diffSentence(scan, reasons), beforeSentence(scan)].filter(Boolean).join(' ');
  return [good ? `**Good to know:** ${good}` : '', diff || unknown ? `**Not checked:** ${[diff, unknown].filter(Boolean).join(' ')}` : ''].filter(Boolean).join('\n\n');
};
const CLOSING_MARK = '<!-- worca:closing -->';
export default async function ({ inputs, outputs, params, ctx, log, words: answer = null }) {
  let scan = null;
  let scanError = null;
  try { scan = readScan(inputs); } catch (err) { scanError = err; }
  const held = linkIssues(scan?.linksOut);
  const challenge = held.length ? { issues: held, dropped: [] } : challengeVerdict({ dir: ctx.pipelineDir, inputs, outputs });
  if (scanError) throw scanError;
  if (!safeDir(params.criteriaDir)) throw new Error('prReviewAssemble: "criteriaDir" must be a folder inside the repository');
  if (!safeFile(params.template)) throw new Error('prReviewAssemble: "template" must be a file name, with no "/" or ".."');

  const warnings = [];
  const from = { cwd: ctx.cwd, base: scan.base, dir: params.criteriaDir, warn: (w) => { warnings.push(w); log('warn', w); } };
  const config = baseFile({ ...from, file: 'score.json', fallback: 'score.json', check: checkScore });
  const earlier = Array.isArray(scan.recheck?.points) ? scan.recheck.points : null;
  const rechecking = earlier !== null && held.length === 0;
  const template = baseFile({ ...from, file: params.template, fallback: 'comment.md', check: checkTemplate });
  const voice = baseFile({ ...from, file: 'voice.json', fallback: 'voice.json', check: checkVoice });
  const recheckTemplate = rechecking ? baseFile({ ...from, file: 'recheck.md', fallback: 'recheck.md', check: checkRecheck }) : null;

  const reviews = held.length ? [] : reviewsIn(ctx.pipelineDir, cycleOf({ inputs, outputs }));
  const notRead = held.length ? [] : partsNotRead(scan.diffParts, ctx.pipelineDir, cycleOf({ inputs, outputs }));
  if (notRead.length) {
    scan.diffCut = { cut: [], binary: [], ...scan.diffCut, count: (scan.diffCut?.count ?? 0) + notRead.length, left: [...(scan.diffCut?.left ?? []), ...notRead].slice(0, 200) };
    scan.unread = unreadFrom([...(scan.unread?.paths ?? []), ...notRead], scan.unread?.more ?? 0);
  }
  const noTests = scan.reviewsTests === false && !held.length;
  const judged = noTests ? withoutTests(challenge.issues, scan.gateSpots) : { kept: challenge.issues, dropped: [] };
  const merged = mergeIssues({ ...challenge, issues: [...judged.kept, ...(held.length ? [] : browserIssues(scan.evidence?.tryout, earlier))], dropped: [...(Array.isArray(challenge.dropped) ? challenge.dropped : []), ...judged.dropped] }, { minSeverity: held.length ? undefined : params.minSeverity, inRepo: inRepoOf(ctx.cwd, scan.base) });
  const dropped = merged.dropped;
  const settled = held.length ? { kept: merged.issues, dropped: [], before: [], held: [] } : settlePoints(withProof(merged.issues, scan.evidence?.tryout), scan.evidence?.tryout);
  dropped.push(...settled.dropped);
  let issues = settled.kept;
  let decided = [];
  let judgeWarning = null;
  const setAside = [];
  if (rechecking) {
    const again = (i) => (scan.recheck.settled ?? []).includes(i.id) && !isSerious(i);
    dropped.push(...issues.filter(again).map((i) => ({ title: i.title, lens: i.lens, location: i.location, reason: 'settled in its thread' })));
    const split = splitNew(issues.filter((i) => !again(i)), earlier);
    dropped.push(...split.dropped);
    const read = readJudged({ dir: ctx.pipelineDir, cycle: cycleOf({ inputs, outputs }) });
    judgeWarning = read.warning;
    decided = keepRaised(judgeInBrowser(decidePoints(earlier, read.judged), scan.evidence?.tryout), split.again);
    const capped = capNew(split.fresh, decided.filter((p) => p.status === 'open' || p.status === 'partly').length);
    issues = capped.fresh;
    dropped.push(...capped.dropped);
    setAside.push(...split.fresh.filter((i) => isSerious(i) && !issues.includes(i)).map((i) => ({ severity: i.severity, title: i.title, lens: i.lens, location: i.location, answered: true, reason: 'over the limit of points' })));
    if (judgeWarning) { warnings.push(judgeWarning); log('warn', judgeWarning); }
  }
  const all = settled.kept;
  if (!held.length) {
    const raised = raisedIn(reviews);
    const aside = setAsideOf(noTests ? withoutTests(raised, scan.gateSpots).kept : raised, { kept: merged.issues, dropped: merged.dropped, openEarlier: decided.some((p) => p.status === 'open' || p.status === 'partly') });
    setAside.push(...(noTests ? notAboutTests(aside, merged.dropped) : aside));
  }
  if (held.length && earlier) {
    const capped = capNew(splitNew(all, earlier).fresh, earlier.length);
    issues = capped.fresh;
    dropped.push(...capped.dropped);
  }
  const counted = rechecking ? [...issues, ...decided.filter((p) => p.status === 'open' || p.status === 'partly')] : all;
  const s = rechecking
    ? scoreReview({ issues: counted, scan: { ...scan, reviewers: lookedAt(scan) }, config: config.value, areas: decided.flatMap(lensesOf) })
    : scoreReview({ issues: counted, scan, config: config.value, held: held.length > 0 });
  const checked = checkedFrom(scan);
  if (notRead.length && !checked.reasons.includes('diff')) Object.assign(checked, { notFullyChecked: true, reasons: [...checked.reasons, 'diff'] });
  const unanswered = setAside.filter((p) => !p.answered).length;
  if (unanswered) Object.assign(checked, { notFullyChecked: true, reasons: [...checked.reasons, 'challenge'] });
  const { humour, wording, ideas } = voice.value;
  const shown = ideas ? issues : issues.filter((i) => i.severity === 'critical' || i.severity === 'major');
  const leftOutText = leftOutLine(issues.filter((i) => !shown.includes(i)));
  const counts = { critical: 0, major: 0, minor: 0, suggestion: 0 };
  for (const i of counted) if (shown.includes(i) || !issues.includes(i)) counts[i.severity] += 1;
  const allPoints = rechecking ? [...decided, ...shown.map(pointOfIssue)] : null;
  const heading = rechecking ? recheckHeading(allPoints) : '';
  const state = stateOf({
    scored: s, config: config.value, issues: counted, shown: counted.filter((i) => shown.includes(i) || !issues.includes(i)), evidence: scan.evidence, reasons: checked.reasons, held: held.length > 0, conflict: scan.conflict, unanswered,
    recheck: rechecking ? { heading, fresh: shown.filter((i) => i.severity === 'critical' || i.severity === 'major').length } : null,
  });
  const open = rechecking ? allPoints.some((p) => ['new', 'open', 'partly'].includes(p.status)) : shown.length > 0;
  const clean = !rechecking && !held.length && counted.length === 0 && s.score !== null;
  const brief = clean && /\{\{\s*opening\s*\}\}/.test(String(template.value));
  const story = held.length ? null : tried(scan.evidence);
  const praise = !story && (state.key === 'changes' || (state.key === 'ready' && shown.length > 0)) && !rechecking
    ? [oneLine(challenge.opening, 200), lightOf({ light: challenge.light, issues: counted, tone: voice.value.tone, humour })] : [];
  const listed = sortPoints(rechecking ? [...decided.filter((p) => p.status === 'open' || p.status === 'partly'), ...shown] : shown);
  const gone = rechecking ? decided.filter((p) => p.status === 'fixed' || p.status === 'withdrawn') : [];
  const facts = held.length ? null : factsOf({ state, title: state.title, points: listed, closed: gone, story, evidence: scan.evidence, opening: oneLine(challenge.opening, 200), recheck: rechecking, reasons: checked.reasons, conflict: scan.conflict?.status === 'conflict', wording });
  const words = facts && answer ? checkWords(answer, facts) : { status: '', points: new Map(), threads: new Map(), refused: [] };
  if (words.refused.length) log('warn', `left out, because it did not fit the result: ${words.refused.join(', ')}`);
  const opening = words.status || [story ? say(story.summary, 320) : '', state.sentence, ...praise].filter(Boolean).join(' ');
  const notChecked = notCheckedText(scan, checked.reasons, setAside);
  const closed = rechecking ? closedLines(allPoints) : '';
  const keepsEvidence = /\{\{\s*evidence\s*\}\}/.test(String((recheckTemplate ?? template).value));
  const browser = story ? storyEvidence(scan.evidence, { lenses: rechecking ? {} : s.lenses, points: counted, before: settled.before, held: settled.held }) : brief && !scan.evidence?.tryout && (allPassed(scan.evidence) || (scan.evidence?.status === 'passed' && !scan.evidence.total)) ? '' : [browserLine(scan.evidence), brief || rechecking || held.length ? '' : quietLine(s.lenses, counted)].filter(Boolean).join('\n\n');
  const details = detailsOf([closed, howToSee(listed, { tried: Boolean(story) }), browser, notChecked]);
  const values = {
    status: state.mark,
    title: state.title, score: s.score, band: state.band,
    areas: brief ? '' : held.length ? [leftOutText, shown.length ? POINTS_MARK : ''].filter(Boolean).join('\n\n')
      : [storyPoints(listed, { wording, words: words.points }), leftOutText, shown.length ? POINTS_MARK : ''].filter(Boolean).join('\n\n'),
    counts: countPhrase(counts) || 'No points',
    closing: held.length ? '' : `${open && state.key !== 'ready' ? `${PUSH} ` : ''}${CLOSING_MARK}`,
    dropped: dropped.length, liveCheck: scan.liveCheck?.why ?? '', base: scan.base ?? '', head: String(scan.head ?? '').slice(0, 7),
    evidence: details,
    notChecked: keepsEvidence ? '' : notChecked,
    opening, signature: signatureLine(voice.value), commit: String(scan.head ?? '').slice(0, 7),
  };
  const newPoints = rechecking && shown.length > 0;
  const used = [leftOutText, newPoints ? POINTS_MARK : ''].reduce((n, t) => n + (t ? t.length + 2 : 0), 0) + 40;
  const rechecked = rechecking ? { heading: state.title, points: [storyPoints(listed, { wording, words: words.points, room: pointsRoom(recheckTemplate.value, { ...values, heading: state.title }) - used }), leftOutText, newPoints ? POINTS_MARK : ''].filter(Boolean).join('\n\n') } : {};
  const text = (recheckTemplate ?? template).value;
  const rendered = renderComment(text, { ...rechecked, ...values }).trim();
  const verdict = verdictWord(params.requestChanges, counted);
  const criteria = { sources: { score: config.source, voice: voice.source, template: template.source, ...(rechecking ? { recheck: recheckTemplate.source } : {}) }, warnings };

  const percents = Object.entries(s.lenses).filter(([, l]) => l.applies).map(([k, l]) => `${k} ${l.percent}%`).join(', ');
  writeFileSync(outputs.review.path, [
    rendered, '', '## Points', '',
    ...(issues.length ? issues.flatMap((i) => [`### ${i.title}`, '', `Severity: ${i.severity}`, `Location: ${i.location ? `\`${i.location}\`` : '(none)'}`,
      `Consequence: ${i.consequence}`, `Evidence: ${i.evidence || '(none given)'}`, '']) : ['No points.', '']),
    '## Audit', '',
    `Verdict: ${verdict}`,
    `Lenses: ${percents || '(none applies)'}`,
    `Criteria: score.json (${config.source}), ${rechecking ? 'recheck.md' : cleanText(params.template)} (${(recheckTemplate ?? template).source})`,
    ...warnings.map((w) => `Warning: ${cleanText(w)}`),
    ...(rechecking ? ['', '## Earlier points', '', ...decided.map((p) => `- ${p.id} ${p.status}: ${cleanText(p.why)}`)] : []),
    '', `Dropped: ${dropped.length}`,
    ...dropped.map((d) => `- ${d.title || '(no title)'} (${d.lens || 'no lens'}, ${d.location || 'no location'}): ${d.reason}`), '',
    `Set aside: ${setAside.length}`,
    ...setAside.map((p) => `- ${p.severity}: ${p.title} (${p.lens || 'no lens'}, ${p.location || 'no location'}): ${p.reason}`), '',
  ].join('\n'), 'utf8');
  writeFileSync(outputs.issues.path, `${JSON.stringify({ version: 1, score: s.score, band: s.band, state: state.key, ...(state.key === 'small' && state.problems ? { small: state.problems } : {}), verdict, ...checked, lenses: s.lenses, issues, dropped, setAside, unread: scan.unread, criteria }, null, 2)}\n`, 'utf8');

  writeFileSync(join(ctx.pipelineDir, `pr-assembled-cycle${cycleOf({ inputs, outputs }) ?? 0}.json`), `${JSON.stringify({ cwd: ctx.cwd, inputs, outputs, params })}\n`, 'utf8');

  if (facts) writeFileSync(join(ctx.pipelineDir, `pr-facts-cycle${cycleOf({ inputs, outputs }) ?? 0}.json`), `${JSON.stringify(facts)}\n`, 'utf8');

  if (outputs.points) {
    const list = rechecking ? allPoints.map(({ done, ...p }) => p)
      : held.length && earlier ? [...earlier.map((p) => ({ ...p, why: HELD_WHY })), ...shown.map(pointOfIssue)]
        : shown.map(pointOfIssue);
    writeFileSync(outputs.points.path, `${JSON.stringify({ version: 1, from: scan.recheck?.from ?? null, head: scan.head, points: list }, null, 2)}\n`, 'utf8');
  }

  const tally = (st) => decided.filter((p) => p.status === st).length;
  return {
    summary: rechecking
      ? `${shown.length} new, ${tally('open')} open, ${tally('partly')} partly fixed, ${tally('fixed')} fixed; score ${s.score ?? '–'} (${state.band}); ${verdict}`
      : `${shown.length} points; score ${s.score ?? '–'} (${state.band}); ${verdict}`,
    ...(answer ? { threads: Object.fromEntries(words.threads) } : {}),
    verdict: {
      summary: rendered,
      ownText: true,
      issues: shown.map((i) => ({ severity: i.severity, title: i.title, detail: i.detail, location: i.location, comment: lineComment(i, { wording, text: words.points.get(i.id) }) })),
      verdict,
      ...checked,
      ...(s.score === null ? {} : { score: s.score }),
      ...(rechecking ? { openBefore: decided.filter((p) => (p.status === 'open' || p.status === 'partly') && (p.severity === 'critical' || p.severity === 'major')).length } : {}),
    },
  };
}
