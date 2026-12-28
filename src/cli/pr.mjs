import { stat, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';

import { ghApi } from '../core/git-info.mjs';
import { postReview } from '../core/automation-reviews.mjs';
import { runVerdicts, parseVerdictText, parsePrTarget, reviewHostFor, MAX_VERDICT_BYTES } from '../core/pr-post.mjs';
import { resolveRunRef } from './runs.mjs';

export const PR_HELP = `worca pr: post a review on a pull request

Usage:
  worca pr post --pr <url> --run <id> [--head <sha>] [--dry-run] [--json]
  worca pr post --pr <url> --verdict <file> [--head <sha>] [--dry-run] [--json]
  worca pr post --verdict <file> --dry-run [--json]
  worca pr conflict check|prepare|verify|push [--json]

Options:
  --pr <url>        The GitHub or Azure DevOps pull request
  --run <id>        Post the implementation review a run wrote (any unique id prefix)
  --verdict <file>  Post a verdict file (JSON, up to 1 MiB) instead
  --head <sha>      The commit the review is about
  --key <text>      Tells two reviews of one head apart (default: the --run id, else a hash of the --verdict file)
  --as <login>      The login Worca posts as, when it cannot be read from the host
  --dry-run         Build and print the review; post nothing
  --json            One JSON object on stdout

Worca posts a comment, or requests changes when the verdict asks; it never approves.
Exit: 0 posted, already there or dry run, 1 not posted (unreadable or refused), 2 usage, 3 superseded or closed.
`;

const OPTIONS = {
  pr: { type: 'string' },
  run: { type: 'string' },
  verdict: { type: 'string' },
  head: { type: 'string' },
  key: { type: 'string' },
  as: { type: 'string' },
  'dry-run': { type: 'boolean' },
  json: { type: 'boolean' },
};

const eventLabel = (event) => (event === 'REQUEST_CHANGES' ? 'Request changes' : 'Comment');

export async function cmdPr(argv, { out, c, fail }) {
  const verb = argv[0];
  if (verb === undefined || verb === 'help' || verb === '--help' || verb === '-h') { process.stdout.write(PR_HELP); return 0; }
  if (verb === 'conflict') {
    const { cmdPrConflict } = await import('./pr-conflict.mjs');
    return cmdPrConflict(argv.slice(1), { out, c, fail });
  }
  if (verb !== 'post') fail(`unknown pr command "${verb}" (see: worca pr help)`);

  let values;
  try { ({ values } = parseArgs({ args: argv.slice(1), options: OPTIONS, strict: true, allowPositionals: false })); } catch (err) { fail(err.message); }

  const dryRun = !!values['dry-run'];
  if ((values.run === undefined) === (values.verdict === undefined)) fail('give exactly one of --run <id> or --verdict <file>');
  if (!values.pr && !dryRun) fail('--pr <url> is required (or use --dry-run)');
  if (values.head !== undefined && !/^[0-9a-f]{7,40}$/i.test(values.head)) fail('--head must be a commit SHA');

  if (values.key !== undefined && !/^[A-Za-z0-9._:-]{1,80}$/.test(values.key)) fail('--key must be 1 to 80 letters, digits or . _ : -');
  if (values.as !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,99}$/.test(values.as)) fail('--as must be a login');

  let reviews;
  let runId = null;
  let verdictKey = null;
  if (values.run !== undefined) {
    const id = resolveRunRef(values.run, fail);
    runId = id;
    reviews = runVerdicts(id);
    if (!reviews.length) { process.stderr.write(`worca: run ${id} wrote no review\n`); return 1; }
  } else {
    let text;
    try {
      const st = await stat(values.verdict);
      if (!st.isFile()) { process.stderr.write('worca: the verdict file is not a regular file\n'); return 2; }
      if (st.size > MAX_VERDICT_BYTES) { process.stderr.write('worca: the verdict file is not valid: the verdict file is larger than 1 MiB\n'); return 2; }
      text = await readFile(values.verdict, 'utf8');
    } catch (err) {
      process.stderr.write(`worca: cannot read the verdict file: ${err.message}\n`);
      return 2;
    }
    const parsed = parseVerdictText(text);
    if (!parsed.ok) { process.stderr.write(`worca: the verdict file is not valid: ${parsed.error}\n`); return 2; }
    reviews = parsed.reviews;
    verdictKey = `verdict-${createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
  }

  let target = null;
  if (values.pr) {
    target = parsePrTarget(values.pr);
    if (!target.ok) fail(target.error);
  }

  const r = await postReview({
    host: target ? reviewHostFor(target.repo, { ghApi, as: values.as ?? null }) : null,
    repo: target?.repo ?? null,
    number: target?.number ?? null,
    commitId: values.head || null,
    reviews,
    verdictFields: true,
    post: !dryRun,
    key: values.key ?? (runId && /^[A-Za-z0-9._:-]{1,80}$/.test(runId) ? runId : null) ?? verdictKey,
  });
  const url = target?.url ?? null;

  if (r.skipped) {
    const closed = r.skipped === 'closed';
    if (values.json) out(JSON.stringify({ ok: false, posted: false, dryRun, pr: url, skipped: r.skipped, merged: !!r.merged, head: r.head, review: r.review }, null, 2));
    process.stderr.write(closed ? `Not posted: the pull request is ${r.merged ? 'merged' : 'closed'}.\n` : `Not posted: the pull request has moved on (head is now ${String(r.head).slice(0, 7)}).\n`);
    return 3;
  }

  if (!r.ok) {
    if (values.json) {
      out(JSON.stringify({ ok: false, posted: false, dryRun, pr: url, error: r.error, ...(r.unread ? { unread: true } : {}), review: r.review }, null, 2));
    }
    process.stderr.write(`worca: the review was not posted: ${r.error}\n`);
    return 1;
  }

  if (r.alreadyPosted) {
    const review = r.review;
    if (values.json) {
      out(JSON.stringify({ ok: true, posted: false, alreadyPosted: true, dryRun, pr: url, event: review.event, changesRequested: !!r.changesRequested,
        ...(review.score !== undefined ? { score: review.score } : {}), review: { event: review.event, body: review.body, comments: review.comments } }, null, 2));
    } else out(`A review of this head is already on ${url}; not posted again.`);
    return 0;
  }

  const review = r.review;
  if (values.json) {
    out(JSON.stringify({
      ok: true, posted: !!r.posted, dryRun, pr: url, event: review.event, changesRequested: !!r.changesRequested,
      ...(review.score !== undefined ? { score: review.score } : {}),
      review: { event: review.event, body: review.body, comments: review.comments },
    }, null, 2));
    return 0;
  }

  if (dryRun) {
    out(`Dry run: this review would be posted on ${url ?? 'no PR given'}`);
    out(`Event: ${eventLabel(review.event)}`);
    if (review.score !== undefined) out(`Score: ${review.score}`);
    out(`Inline comments: ${review.comments.length}`);
    out('');
    out(review.body);
    return 0;
  }
  out(r.changesRequested ? `Review posted on ${url}, changes requested.` : `Review posted on ${url}.`);
  if (r.vote?.ok === false) out(`The request for changes was not recorded: ${r.vote.error}`);
  return 0;
}
