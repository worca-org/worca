// Usage: --result <dir> --pr <url> --head <sha> --repo <owner/name> --fork <true|false> [--comment-only true] [--budget <json>] [--key <text>] [--login <name>].
// Exit: 0 once the check is published, 1 when the check-run call fails, 2 on a bad argument, 3 when the check is published and the job is worth a re-run.
import { readFileSync, statSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseOutcomeText, checkFor, cleanReason } from './outcome.mjs';
import { parseHeld, budgetCheck } from './budget.mjs';

const MAX_OUTCOME_BYTES = 1024;
const MAX_VERDICT_BYTES = 1024 * 1024;

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function readOutcome(dir) {
  const file = join(dir, 'outcome.json');
  let text;
  try {
    if (statSync(file).size > MAX_OUTCOME_BYTES) return { invalid: 'the outcome file is larger than 1024 bytes' };
    text = readFileSync(file, 'utf8');
  } catch { return null; }
  const parsed = parseOutcomeText(text);
  return parsed.ok ? parsed.outcome : { invalid: parsed.error };
}

function readVerdictField(dir) {
  const file = join(dir, 'verdict.json');
  try {
    if (statSync(file).size > MAX_VERDICT_BYTES) return undefined;
    const v = JSON.parse(readFileSync(file, 'utf8'))?.verdict;
    return typeof v === 'string' && /^[a-z_]{1,32}$/.test(v) ? v : undefined;
  } catch { return undefined; }
}

// Why: `worca pr post` reads other spellings as request_changes too, so every verdict but `comment` is replaced.
function commentCopyOf(dir) {
  try {
    const file = join(dir, 'verdict.json');
    if (statSync(file).size > MAX_VERDICT_BYTES) return null;
    const obj = JSON.parse(readFileSync(file, 'utf8'));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || obj.verdict === 'comment') return null;
    const out = join(mkdtempSync(join(tmpdir(), 'pr-review-post-')), 'verdict.json');
    writeFileSync(out, JSON.stringify({ ...obj, verdict: 'comment' }));
    return out;
  } catch { return null; }
}

export async function main(argv, { spawn = spawnSync } = {}) {
  const result = arg(argv, '--result');
  const pr = arg(argv, '--pr');
  const head = arg(argv, '--head');
  const repo = arg(argv, '--repo');
  const fork = arg(argv, '--fork') === 'true';
  const commentOnly = arg(argv, '--comment-only') === 'true';
  if (!result || !pr || !/^[0-9a-f]{40}$/i.test(head ?? '') || !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) {
    process.stderr.write('post-check: --result, --pr, a 40-hex --head and an owner/name --repo are required\n');
    return 2;
  }

  let held = null;
  try { held = parseHeld(arg(argv, '--budget')); } catch {
    process.stderr.write('post-check: --budget is not a valid budget decision\n');
    return 2;
  }

  let outcome = null;
  let post;
  let verdictField;
  if (held && !fork) return publish(spawn, repo, head, { conclusion: 'neutral', ...budgetCheck(held) });
  if (!fork) {
    outcome = readOutcome(result);
    if (outcome?.outcome === 'verdict') {
      const posted = (commentOnly && commentCopyOf(result)) || join(result, 'verdict.json');
      const key = arg(argv, '--key');
      const login = arg(argv, '--login');
      const r = spawn('worca', ['pr', 'post', '--pr', pr, '--verdict', posted, '--head', head, '--json',
        ...(key ? ['--key', key] : []), ...(login ? ['--as', login] : [])], { encoding: 'utf8' });
      let json = {};
      try { json = JSON.parse(String(r.stdout ?? '')) ?? {}; } catch { json = {}; }
      const exit = r.status ?? 1;
      const err = String(r.stderr ?? '');
      const last = err.split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? '';
      const reason = cleanReason(typeof json.error === 'string' && json.error ? json.error : last.replace(/^worca: /, ''));
      if (reason) process.stderr.write(`post-check: worca pr post: ${reason}\n`);
      post = { exit, json, reason, mismatch: exit === 2 && /Unknown option '--/.test(err) };
      verdictField = readVerdictField(dirname(posted));
    }
  }

  const check = checkFor({ fork, outcome, post, verdictField });
  const code = publish(spawn, repo, head, check);
  return code === 0 && check.retry ? 3 : code;
}

function publish(spawn, repo, head, check) {
  const gh = spawn('gh', [
    'api', `repos/${repo}/check-runs`, '-X', 'POST',
    '-f', 'name=PR review',
    '-f', `head_sha=${head}`,
    '-f', 'status=completed',
    '-f', `conclusion=${check.conclusion}`,
    '-f', `output[title]=${check.title}`,
    '-f', `output[summary]=${check.summary}`,
  ], { encoding: 'utf8' });
  if (gh.status !== 0) {
    process.stderr.write(`post-check: the check-run call failed (exit ${gh.status ?? 'none'})\n`);
    return 1;
  }
  process.stdout.write(`PR review: ${check.conclusion}: ${check.title}\n`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
