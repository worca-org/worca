import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cutText, buildReview, foldReview, asComment, githubLength, morePointsLine, postReview, REVIEW_BODY_BUDGET } from '../src/core/automation-reviews.mjs';

const SENT_LIMIT = 61_500;
const fences = (s) => s.split('\n').filter((l) => /^ {0,3}(```|~~~)/.test(l)).length;
const big = (n, over = {}) => Array.from({ length: n }, (_, i) => ({ severity: 'minor', title: `T${i}`, detail: 'x\n\n'.repeat(2800) + 'y', location: `f${i}.js:1`, ...over }));

test('githubLength counts every newline twice', () => {
  assert.equal(githubLength('ab\ncd\n'), 8);
  assert.equal(githubLength(''), 0);
});

test('issues come in severity order, the label stays as written', () => {
  const r = buildReview([{ cycle: 1, issues: [
    { severity: 'Minor', title: 'c' }, { severity: 'critical', title: 'a' }, { severity: 'suggestion', title: 'd' }, { severity: 'MAJOR', title: 'b' }] }]);
  const order = r.body.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(-1));
  assert.deepEqual(order, ['a', 'b', 'c', 'd']);
  assert.match(r.body, /\*\*minor\*\*: c/);
});

test('prefix and count: dropped points are the tail, whole, with the note', () => {
  const issues = [...big(30, { severity: 'major', location: '' }), { severity: 'suggestion', title: 'LAST' }];
  const r = buildReview([{ cycle: 1, summary: 'SUM', issues }]);
  assert.ok(githubLength(r.body) <= REVIEW_BODY_BUDGET);
  const shown = r.body.split('\n').filter((l) => l.startsWith('- ')).length;
  const m = /^(\d+) more points are not shown\.$/m.exec(r.body);
  assert.ok(m);
  assert.equal(shown + Number(m[1]), 31);
  assert.ok(!r.body.includes('LAST'));
  assert.ok(r.body.startsWith('<!-- worca:automation -->\n### Worca review\n\nSUM'));
  assert.equal(r.body.split('\n').at(-1), m[0]);
});

test('the note reads in the singular for one point', () => {
  assert.equal(morePointsLine(1), '1 more point is not shown.');
  assert.equal(morePointsLine(2), '2 more points are not shown.');
});

test('an inline comment over budget is cut, not lost', () => {
  const r = buildReview([{ cycle: 1, issues: [{ severity: 'major', title: 'ok', location: 'a.js:1' },
    { severity: 'minor', title: 'huge', detail: 'z'.repeat(70_000), location: 'b.js:2' }] }]);
  assert.equal(r.comments.length, 2);
  assert.ok(githubLength(r.comments[1].body) <= 10_000);
  assert.doesNotMatch(r.body, /not shown/);
});

test('200 huge issues keep the head and marker', () => {
  const r = buildReview([{ cycle: 1, summary: 'S'.repeat(20_000), issues: big(200) }]);
  assert.ok(r.body.startsWith('<!-- worca:automation -->\n### Worca review\n\n'));
  assert.ok(githubLength(r.body) <= REVIEW_BODY_BUDGET);
});

test('a point with an open fence is cut and closed: the body keeps balanced fences', () => {
  const fenced = { severity: 'minor', title: 'F', location: 'a.js:1', detail: `\`\`\`js\n${'a\n'.repeat(40_000)}` };
  const r = buildReview([{ cycle: 1, summary: 'S', issues: [{ severity: 'major', title: 'first' }, fenced] }]);
  assert.equal(fences(r.comments[0].body) % 2, 0);
  assert.ok(githubLength(r.comments[0].body) <= 10_000);
});

test('a summary with no line that fits is cut at a space, else at the limit, never empty', () => {
  const spaced = cutText(`${'word '.repeat(5000)}`, 20_000);
  assert.ok(spaced.length > 0 && spaced.length <= 20_000 && spaced.endsWith('word'));
  assert.equal(cutText('x'.repeat(25_000), 20_000).length, 20_000);
  const r = buildReview([{ cycle: 1, summary: 'y'.repeat(25_000), issues: [] }]);
  assert.ok(r.body.includes('y'.repeat(100)));
});

test('a cut inside a four-backtick block closes it with four', () => {
  const text = `\`\`\`\`md\n${'a \`\`\` b\n'.repeat(3000)}`;
  const out = cutText(text, 5000);
  assert.ok(out.endsWith('\n````'));
  assert.ok(githubLength(out) <= 5000);
});

test('an oversized point in the middle is cut and the points after it are shown, with no note', () => {
  const issues = [{ severity: 'major', title: 'A' }, { severity: 'major', title: 'B', detail: 'b'.repeat(100_000) }, { severity: 'major', title: 'C' }];
  const r = buildReview([{ cycle: 1, issues }]);
  assert.match(r.body, /\*\*major\*\*: A/);
  assert.match(r.body, /\*\*major\*\*: C/);
  assert.match(r.body, /\*\*major\*\*: B/);
  assert.doesNotMatch(r.body, /not shown/);
});

test('a summary over 20,000 is cut outside a fence', () => {
  const summary = `intro\n\`\`\`\n${'code line\n'.repeat(3000)}\`\`\`\ntail`;
  const r = buildReview([{ cycle: 1, summary, issues: [] }]);
  assert.equal(fences(r.body) % 2, 0);
  assert.ok(r.body.length < 20_200);
});

test('fold keeps global severity order and one note', () => {
  const issues = [{ severity: 'minor', title: 'm', location: 'a.js:1' }, { severity: 'critical', title: 'c' }, { severity: 'major', title: 'j', location: 'b.js:1' }];
  const folded = foldReview(buildReview([{ cycle: 1, issues }]));
  assert.equal(folded.comments.length, 0);
  const order = folded.body.split('\n').filter((l) => l.startsWith('- ')).map((l) => /\*\*(\w+)\*\*/.exec(l)[1]);
  assert.deepEqual(order, ['critical', 'major', 'minor']);
  const huge = foldReview(buildReview([{ cycle: 1, issues: big(60) }]));
  assert.ok(githubLength(huge.body) <= REVIEW_BODY_BUDGET);
  assert.equal(huge.body.split('\n').filter((l) => /more points? (is|are) not shown/.test(l)).length, 1);
});

test('worst case: 200 x 8,600 chars, fold and asComment, every sent body <= 61,500', async () => {
  const issues = Array.from({ length: 200 }, (_, i) => ({ severity: 'major', title: `T${i}`, detail: `${'d'.repeat(8_000)}\n`.repeat(1), location: `f${i}.js:${i + 1}` }));
  const sent = [];
  const answers = [{ ok: false, status: 422 }, { ok: false, status: 422 }, { ok: true }];
  const host = {
    getPr: async () => ({ ok: true, pr: { state: 'open', head: { sha: 'a'.repeat(40) } } }),
    ownLogins: async () => ({ logins: ['me'] }), reviewBodies: async () => ({ ok: true, items: [] }),
    review: async (a) => { sent.push(a.review); return answers.shift(); },
  };
  const reviews = [{ cycle: 1, verdict: 'request_changes', summary: 'S'.repeat(20_000), issues }];
  const out = await postReview({ host, repo: 'o/r', number: 1, reviews, verdictFields: true, key: 'k'.repeat(80), tail: 't'.repeat(1000) });
  assert.equal(out.ok, true);
  assert.equal(sent.length, 3);
  for (const r of sent) {
    assert.ok(githubLength(r.body) <= SENT_LIMIT, String(githubLength(r.body)));
    for (const c of r.comments) assert.ok(githubLength(c.body) <= REVIEW_BODY_BUDGET);
  }
  assert.ok(githubLength(asComment(foldReview(buildReview(reviews, { verdictFields: true })), 'x'.repeat(500)).body) <= SENT_LIMIT);
});
