// Usage: node ci/setup-check.mjs --repo OWNER/NAME [--json]
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const WORKFLOW_FILES = Object.freeze([
  'pr-review.yml',
  'pr-review-labels.yml',
  'pr-review-reply-signal.yml',
  'pr-review-reply.yml',
  'pr-review-fix.yml',
  'pr-review-command.yml',
]);

const v = (name, required, def, meaning, example) => Object.freeze({ name, kind: 'variable', required, default: def, meaning, example });
const s = (name, required, def, meaning, example) => Object.freeze({ name, kind: 'secret', required, default: def, meaning, example });

const MORE_KEYS = Object.freeze([2, 3, 4, 5].map((n) => `PR_REVIEW_ANTHROPIC_API_KEY_${n}`));

export const SETTINGS = Object.freeze([
  v('PR_REVIEW_IMAGE', true, null, 'The Worca image, pinned by digest.', 'ghcr.io/worca-org/worca:VERSION, then its digest'),
  v('PR_REVIEW_PLUGIN_REF', true, null, 'The commit of the plugin, a full SHA.', '40 hex characters'),
  v('PR_REVIEW_PLUGIN_REPO', false, 'worca-org/worca', 'The repository that holds the plugin, as owner/name.', 'worca-org/worca'),
  v('PR_REVIEW_WORKFLOW', false, 'wfp_pr-review_default', 'The workflow a review runs.', 'wfp_pr-review_default'),
  v('PR_REVIEW_LABEL', false, 'worca-review', 'The trigger label.', 'worca-review'),
  v('PR_REVIEW_START', false, 'label', 'label or all: what starts a review.', 'all'),
  v('PR_REVIEW_RECHECK_LIMIT', false, '5', 'The most rechecks in a row after new commits. 0 turns them off.', '3'),
  v('PR_REVIEW_RECHECK_TOTAL', false, '15', 'The most reviews that new commits start for one pull request. 0 turns them off.', '10'),
  v('PR_REVIEW_RECHECK_WORKFLOW', false, 'wfp_pr-review_recheck', 'The workflow a recheck runs.', 'wfp_pr-review_recheck'),
  v('PR_REVIEW_COMMENT_ONLY', false, null, 'true posts a verdict that asks for changes as a comment.', 'true'),
  v('PR_REVIEW_COST_LIMIT_USD', false, '5', 'The most one review may cost, in US dollars.', '3'),
  v('PR_REVIEW_MONTHLY_BUDGET_USD', false, null, 'The most all reviews of a calendar month (UTC) may cost. Not set: no budget.', '100'),
  v('PR_REVIEW_EGRESS_ALLOW', false, 'api.anthropic.com', 'The hosts the run may reach.', 'api.anthropic.com'),
  v('PR_REVIEW_REPLIES', false, null, 'false turns off the answers to replies in review threads.', 'false'),
  v('PR_REVIEW_FIX_CONFLICTS', false, null, 'true turns on the conflict fix.', 'true'),
  v('PR_REVIEW_FORKS', false, 'true', 'Whether pull requests from forks are reviewed, when a person with write access asks. false turns it off.', 'false'),
  v('PR_REVIEW_APP_ID', false, null, "The reviewer app's Client ID or App ID. Set it together with PR_REVIEW_APP_PRIVATE_KEY.", 'Iv1.0123456789abcdef'),
  v('PR_REVIEW_ENVIRONMENT', false, null, 'The GitHub environment that holds the keys. Recommended.', 'pr-review'),
  s('PR_REVIEW_ANTHROPIC_API_KEY', true, null, 'The model key, with a spend limit of its own.', 'a key from the Anthropic console'),
  ...MORE_KEYS.map((name) => s(name, false, null, 'A further model key. The runs go round the keys that are set.', 'a key from the Anthropic console')),
  s('PR_REVIEW_APP_PRIVATE_KEY', false, null, "The reviewer app's private key, the whole .pem text.", 'the text of the .pem file'),
]);

export const REPO_RE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

const DEFAULT_LABEL = 'worca-review';
const FLAGS = ['--repo', '--json'];
const APP_ID_ONLY = 'PR_REVIEW_APP_ID is set, but PR_REVIEW_APP_PRIVATE_KEY is not. Set both, or neither to post as github-actions.';
const APP_KEY_ONLY = 'PR_REVIEW_APP_PRIVATE_KEY is set, but PR_REVIEW_APP_ID is not. Set both, or neither to post as github-actions.';
const NOT_SET_ENV = 'recommended: keep the keys in an environment, see "Keep the keys in an environment (recommended)" in the README';
const ENV_MISSING = 'The environment named by PR_REVIEW_ENVIRONMENT does not exist. GitHub would create it on the first run, without a branch rule.';
const ENV_NO_RULE = 'The environment named by PR_REVIEW_ENVIRONMENT has no branch rule, so a workflow on any branch can use it.';
const ENV_NO_DEFAULT = "The environment's branch rule does not name the default branch, so the jobs that hold the keys are refused.";
const ENV_MORE = "The environment's branch rule allows more than the default branch. Each branch it allows can use the keys.";
const ENV_PROTECTED = 'The environment allows protected branches only. Every protected branch can use the keys.';
const KEY_NOT_IN_ENV = (n) => `${n} is not in the environment, so a workflow on any branch can read it.`;
const KEY_ALSO_REPO = (n) => `${n} is still in the repository's own secrets too, where a workflow on any branch can read it. Delete it there.`;
const VAR_NOT_IN_ENV = (n) => `${n} is not an environment variable, so the jobs that hold the keys take the repository's value, which anyone with write access can change.`;
const ENV_KEYS = ['PR_REVIEW_ANTHROPIC_API_KEY', ...MORE_KEYS, 'PR_REVIEW_APP_PRIVATE_KEY'];
const ENV_VARIABLES = ['PR_REVIEW_IMAGE', 'PR_REVIEW_PLUGIN_REF', 'PR_REVIEW_PLUGIN_REPO'];
const FORKS_VALUE = 'PR_REVIEW_FORKS is neither true nor false, so pull requests from forks are not reviewed. Set it to true or false, or delete it for the default, true.';
const FORKS_UNREAD = 'The value of PR_REVIEW_FORKS could not be read. Any value but true turns the reviews of forks off.';
const VERDICTS = Object.freeze({
  ok: 'A review can start.',
  missing: 'Something required is missing or wrong.',
  unreadable: 'Some required settings could not be read.',
});

const defaultGh = (args) => spawnSync('gh', args, { encoding: 'utf8' });

const clean = (text) => String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim();
const firstLine = (text) => clean(String(text ?? '').split('\n')[0]);
const httpStatus = (r) => Number(/HTTP (\d{3})/.exec(r.stderr || '')?.[1]) || null;
const names = (r) => String(r.stdout || '').split('\n').map((l) => l.trim()).filter(Boolean);
const failed = (r) => r.error || r.status !== 0;
const reason = (r) => (httpStatus(r) ? `GitHub answered HTTP ${httpStatus(r)}` : firstLine(r.stderr) || 'the call failed');

function readList(gh, path, jq, { orgMissingIsEmpty = false } = {}) {
  const r = gh(['api', '--paginate', path, '--jq', jq]);
  if (!failed(r)) return { ok: true, names: names(r) };
  if (orgMissingIsEmpty && httpStatus(r) === 404) return { ok: true, names: [] };
  const why = httpStatus(r) === 403 ? 'listing it needs admin rights on the repository' : reason(r);
  return { ok: false, why };
}

function readValue(gh, args) {
  const r = gh(['api', ...args]);
  return failed(r) ? null : String(r.stdout || '').replace(/\r?\n$/, '');
}

function readVariableValue({ gh, base, found, setting }) {
  const value = found.here
    ? readValue(gh, [`${base}/actions/variables/${setting}`, '--jq', '.value'])
    : readValue(gh, ['--paginate', `${base}/actions/organization-variables`, '--jq', `.variables[] | select(.name == "${setting}") | .value`]);
  return value === null ? { failed: true } : { value };
}

// Why: gh puts the request URL, which holds the environment's name, in stderr; only the status is shown.
const envWhy = (r) => (httpStatus(r) === 403 ? 'listing it needs admin rights on the repository' : httpStatus(r) ? `GitHub answered HTTP ${httpStatus(r)}` : 'the call failed');

function readEnvironment({ gh, base, found, defaultBranch }) {
  if (!found.here && !found.org) return { configured: false, items: [] };
  const title = 'environment (from PR_REVIEW_ENVIRONMENT)';
  const unreadable = (name, message) => ({ kind: 'environment', name, state: 'unreadable', required: false, message });
  const item = (name, state, message) => ({ kind: 'environment', name, state, required: false, ...(message ? { message } : {}) });
  const value = readVariableValue({ gh, base, found, setting: 'PR_REVIEW_ENVIRONMENT' });
  if (value.failed || !value.value) {
    return { configured: true, secrets: null, variables: null, items: [unreadable(title, 'the setting that names it could not be read')] };
  }
  const env = `${base}/environments/${encodeURIComponent(value.value)}`;
  const out = { configured: true, secrets: null, variables: null, items: [] };
  const policy = gh(['api', env, '--jq', '.deployment_branch_policy']);
  if (failed(policy)) {
    if (httpStatus(policy) === 404) return { ...out, secrets: new Set(), variables: new Set(), items: [item(title, 'error', ENV_MISSING)] };
    return { ...out, items: [unreadable(title, envWhy(policy))] };
  }
  const answer = String(policy.stdout || '').trim();
  let rule = null;
  try { rule = answer === 'null' || answer === '' ? null : JSON.parse(answer); } catch { return { ...out, items: [unreadable(title, 'the call failed')] }; }
  if (!rule) out.items.push(item(title, 'error', ENV_NO_RULE));
  else {
    out.items.push(item(title, 'set'));
    const ruleName = 'environment branch rule';
    if (rule.protected_branches) out.items.push(item(ruleName, 'set'), item(ruleName, 'note', ENV_PROTECTED));
    else if (rule.custom_branch_policies) {
      const list = gh(['api', '--paginate', `${env}/deployment-branch-policies`, '--jq', '.branch_policies[] | "\\(.type)\\t\\(.name)"']);
      if (failed(list)) out.items.push(unreadable(ruleName, envWhy(list)));
      else {
        const entries = names(list).map((l) => l.split('\t'));
        const hasDefault = entries.some(([type, n]) => type === 'branch' && n === defaultBranch);
        if (!hasDefault) out.items.push(item(ruleName, 'error', ENV_NO_DEFAULT));
        else {
          out.items.push(item(ruleName, 'set'));
          if (entries.length > 1) out.items.push(item(ruleName, 'note', ENV_MORE));
        }
      }
    }
  }
  const secrets = gh(['api', '--paginate', `${env}/secrets`, '--jq', '.secrets[].name']);
  const variables = gh(['api', '--paginate', `${env}/variables`, '--jq', '.variables[].name']);
  if (!failed(secrets)) out.secrets = new Set(names(secrets));
  else out.items.push(unreadable('environment secrets', envWhy(secrets)));
  if (!failed(variables)) out.variables = new Set(names(variables));
  else out.items.push(unreadable('environment variables', envWhy(variables)));
  return out;
}

export function checkSetup({ repo, gh }) {
  const [owner, name] = repo.split('/');
  const base = `repos/${owner}/${name}`;
  const items = [];
  const info = gh(['api', base, '--jq', '{default_branch, admin: .permissions.admin, owner: .owner.type}']);
  if (info.error?.code === 'ENOENT') return { code: 2, fatal: 'gh is not installed or not on PATH.', items };
  if (failed(info)) return { code: 2, fatal: `GitHub could not be read: ${reason(info)}`, items };
  let meta;
  try { meta = JSON.parse(info.stdout); } catch { return { code: 2, fatal: 'GitHub could not be read: the answer was not JSON', items }; }
  items.push(meta.admin === true
    ? { kind: 'access', name: 'admin access to the repository', state: 'set', required: false }
    : { kind: 'access', name: 'admin access to the repository', state: 'unreadable', required: false, message: 'listing secrets needs admin rights on the repository' });

  const orgList = (kind) => (meta.owner === 'User' ? { ok: true, names: [] }
    : readList(gh, `${base}/actions/organization-${kind}`, `.${kind}[].name`, { orgMissingIsEmpty: true }));
  const lists = {
    variable: [readList(gh, `${base}/actions/variables`, '.variables[].name'), orgList('variables')],
    secret: [readList(gh, `${base}/actions/secrets`, '.secrets[].name'), orgList('secrets')],
  };
  const state = (kind, setting) => {
    const [own, org] = lists[kind];
    if (own.ok && own.names.includes(setting)) return { here: true };
    if (org.ok && org.names.includes(setting)) return { here: false, org: true };
    if (own.ok && org.ok) return {};
    return { why: (own.ok ? org : own).why };
  };

  const env = readEnvironment({ gh, base, found: state('variable', 'PR_REVIEW_ENVIRONMENT'), defaultBranch: meta.default_branch });
  const have = {};
  for (const st of SETTINGS) {
    const found = state(st.kind, st.name);
    const label = { kind: st.kind, name: st.name, required: st.required };
    if (found.here || found.org) { have[st.name] = found; items.push({ ...label, state: 'set' }); continue; }
    if (st.kind === 'secret' && env.secrets?.has(st.name)) { have[st.name] = { environment: true }; items.push({ ...label, state: 'set' }); continue; }
    if (st.kind === 'secret' && env.configured && !env.secrets && !found.why) { items.push({ ...label, state: 'unreadable', message: 'the environment could not be read' }); continue; }
    if (found.why) { items.push({ ...label, state: 'unreadable', message: found.why }); continue; }
    items.push(st.required ? { ...label, state: 'missing' } : { ...label, state: 'optional', ...(st.default ? { default: st.default } : {}), ...(st.name === 'PR_REVIEW_ENVIRONMENT' ? { message: NOT_SET_ENV } : {}) });
  }
  const unreadableApp = (n) => items.find((i) => i.name === n)?.state === 'unreadable';
  if (!unreadableApp('PR_REVIEW_APP_ID') && !unreadableApp('PR_REVIEW_APP_PRIVATE_KEY')) {
    if (have.PR_REVIEW_APP_ID && !have.PR_REVIEW_APP_PRIVATE_KEY) items.push({ kind: 'variable', name: 'PR_REVIEW_APP_ID', state: 'error', required: false, message: APP_ID_ONLY });
    if (have.PR_REVIEW_APP_PRIVATE_KEY && !have.PR_REVIEW_APP_ID) items.push({ kind: 'secret', name: 'PR_REVIEW_APP_PRIVATE_KEY', state: 'error', required: false, message: APP_KEY_ONLY });
  }

  if (have.PR_REVIEW_FORKS) {
    const { value, failed: unread } = readVariableValue({ gh, base, found: have.PR_REVIEW_FORKS, setting: 'PR_REVIEW_FORKS' });
    if (unread || !['true', 'false'].includes(value.toLowerCase())) items.push({ kind: 'variable', name: 'PR_REVIEW_FORKS', state: 'note', required: false, message: unread ? FORKS_UNREAD : FORKS_VALUE });
  }

  items.push(...env.items);
  if (env.secrets) {
    for (const key of ENV_KEYS.filter((n) => have[n])) {
      if (env.secrets.has(key)) {
        items.push({ kind: 'environment secret', name: key, state: 'set', required: false });
        if (have[key].here) items.push({ kind: 'environment secret', name: key, state: 'note', required: false, message: KEY_ALSO_REPO(key) });
      } else items.push({ kind: 'environment secret', name: key, state: 'note', required: false, message: KEY_NOT_IN_ENV(key) });
    }
  }
  if (env.variables) {
    for (const n of ENV_VARIABLES) {
      items.push(env.variables.has(n)
        ? { kind: 'environment variable', name: n, state: 'set', required: false }
        : { kind: 'environment variable', name: n, state: 'note', required: false, message: VAR_NOT_IN_ENV(n) });
    }
  }

  items.push(labelItem({ gh, base, have, lists }));

  const files = gh(['api', `${base}/contents/.github/workflows?ref=${encodeURIComponent(meta.default_branch)}`, '--jq', '.[].name']);
  const present = !failed(files) ? names(files) : httpStatus(files) === 404 ? [] : null;
  for (const file of WORKFLOW_FILES) {
    const item = { kind: 'file', name: file, required: file === 'pr-review.yml' };
    if (present === null) items.push({ ...item, state: 'unreadable', message: reason(files) });
    else if (present.includes(file)) items.push({ ...item, state: 'set' });
    else items.push({ ...item, state: item.required ? 'missing' : 'optional', message: FILE_NEEDS[file] });
  }
  return { code: exitCode(items), items };
}

const FILE_NEEDS = Object.freeze({
  'pr-review.yml': 'no review starts without it',
  'pr-review-labels.yml': 'without it there are no state labels',
  'pr-review-reply-signal.yml': 'without it there are no answers to replies, and an approval does not set the state label at once',
  'pr-review-reply.yml': 'without it there are no answers to replies',
  'pr-review-fix.yml': 'without it there is no conflict fix',
  'pr-review-command.yml': 'without it the comments worca review and worca approve do nothing',
});

function labelItem({ gh, base, have, lists }) {
  const start = valueOf('PR_REVIEW_START');
  const label = valueOf('PR_REVIEW_LABEL');
  const required = start.value !== 'all';
  const listsUnreadable = !lists.variable[0].ok || !lists.variable[1].ok;
  const source = have.PR_REVIEW_LABEL ? '(from PR_REVIEW_LABEL)' : `(default ${DEFAULT_LABEL})`;
  const item = { kind: 'label', name: `trigger label ${source}`, required };
  if (listsUnreadable) return { ...item, state: 'unreadable', message: 'the repository variables could not be read, so the label name is not known' };
  if (required && (start.failed || label.failed)) return { ...item, state: 'unreadable', message: 'the setting that names it could not be read' };
  const lab = readList(gh, `${base}/labels`, '.[].name');
  if (!lab.ok) return { ...item, state: 'unreadable', message: lab.why };
  if (lab.names.includes(label.value || DEFAULT_LABEL)) return { ...item, state: 'set' };
  return { ...item, state: required ? 'missing' : 'optional' };

  function valueOf(setting) {
    const found = have[setting];
    if (!found) return { value: null };
    return readVariableValue({ gh, base, found, setting });
  }
}

function exitCode(items) {
  if (items.some((i) => i.state === 'error' || (i.state === 'missing' && i.required))) return 1;
  if (items.some((i) => i.state === 'unreadable' && i.required)) return 2;
  return 0;
}

const WORDS = { set: 'set', missing: 'missing', optional: 'not set', unreadable: 'not readable', error: 'error', note: 'note' };

export function formatLines(items) {
  const lines = items.map((i) => {
    const word = WORDS[i.state].padEnd(12);
    if (i.state === 'error' || i.state === 'note') return `${word} ${i.message}`;
    const role = [i.kind, ...(i.state === 'missing' ? ['required'] : i.state === 'optional' ? ['optional'] : [])];
    if (i.state === 'optional' && i.kind !== 'file') role.push(i.default ? `default ${i.default}` : 'not set by default');
    const head = `${word} ${i.name} (${role.join(', ')})`;
    return i.message && i.state !== 'set' ? `${head}${i.state === 'unreadable' ? ': ' : ' - '}${i.message}` : head;
  });
  const code = exitCode(items);
  lines.push(VERDICTS[code === 0 ? 'ok' : code === 1 ? 'missing' : 'unreadable']);
  return lines;
}

function parseArgs(argv) {
  const out = { repo: null, json: false };
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!FLAGS.includes(arg)) return { problem: `setup-check: unknown argument ${clean(arg)}` };
    if (seen.has(arg)) return { problem: `setup-check: ${arg} is given twice` };
    seen.add(arg);
    if (arg === '--json') out.json = true;
    else if (i + 1 < argv.length) out.repo = argv[++i];
  }
  const [, name] = String(out.repo).split('/');
  if (!out.repo || !REPO_RE.test(out.repo) || name === '.' || name === '..') return { problem: 'setup-check: --repo OWNER/NAME is required' };
  return out;
}

export async function main(argv, { gh = defaultGh, out = process.stdout, err = process.stderr } = {}) {
  const args = parseArgs(argv);
  if (args.problem) {
    err.write(`${args.problem}\nArguments: --repo OWNER/NAME [--json]\n`);
    return 2;
  }
  const result = await checkSetup({ repo: args.repo, gh });
  if (result.fatal) {
    err.write(`setup-check: ${result.fatal}\n`);
    return 2;
  }
  out.write(args.json ? `${JSON.stringify({ repo: args.repo, code: result.code, items: result.items })}\n` : `${formatLines(result.items).join('\n')}\n`);
  return result.code;
}

const isMain = () => {
  try { return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};

if (isMain()) {
  process.exit(await main(process.argv.slice(2)));
}
