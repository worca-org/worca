// Usage: node labels-again.mjs, with the event in the environment
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createApi } from './budget.mjs';
import { isFork } from './forks.mjs';
import { reviewedHead, setState, takeOffReady, toolsOf } from './labels.mjs';
import { openPulls } from './reply-decide.mjs';
import { StateSearchError, findState, newerReview, settingsOf } from './review-decide.mjs';
import { GithubError } from './threads.mjs';

const unknown = (e) => e instanceof StateSearchError || (e instanceof GithubError && e.over === true);
const one = (v) => String(v ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 300);

export async function workOut({ tools, env, fetch, now, sleep, say, pr, claim = null, dry = false }) {
  const { repo, api } = tools;
  const artifacts = createApi({ fetch, base: env.GITHUB_API_URL || 'https://api.github.com', token: env.GH_TOKEN, now });
  const settings = settingsOf(env);
  if (isFork(pr, repo) && !(await api.reviews({ repo, number: pr.number })).some((r) => reviewedHead([r]) === pr.head?.sha)) {
    say(`PR review labels: #${pr.number} is a fork without a review of this head, nothing changed`);
    return dry ? null : 0;
  }
  const state = await findState({ api: artifacts, repo, number: pr.number, nowMs: now(), headRepoId: pr.head?.repo?.id });
  if (!state?.label || state.head !== pr.head?.sha || state.base !== pr.base?.ref) {
    say(`PR review labels: #${pr.number} has no stored result for this head and this base branch, nothing changed`);
    return dry ? null : 0;
  }
  const isOld = async (p) => newerReview({ api: artifacts, repo, pr: p, settings, state, reviews: await api.reviews({ repo, number: pr.number }) });
  if (await isOld(pr)) {
    say(`PR review labels: #${pr.number} has a newer review than the stored result, nothing changed`);
    return dry ? null : 0;
  }
  const done = await setState({
    tools, env, now, sleep, say, number: pr.number, head: state.head, baseRef: state.base, author: String(pr.user?.login ?? ''),
    own: state.login, waits: false, resultOf: () => state.label, isOld, claim, dry,
  });
  return dry && typeof done === 'number' ? null : done;
}

export async function main(env, { fetch = globalThis.fetch, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const say = (s) => process.stdout.write(`${s}\n`);
  try {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
    const tools = toolsOf({ fetch, env });
    const { repo, api, forks } = tools;
    const pulls = event.pull_request ? [await api.pullRequest({ repo, number: event.pull_request.number })] : await openPulls({ client: api, event, repo, forks });
    if (!pulls.length) say('PR review labels: no open pull request of this repository was found');
    let code = 0;
    for (const pr of pulls) {
      try {
        code = Math.max(code, await workOut({ tools, env, fetch, now, sleep, say, pr }));
      } catch (e) {
        say(`::error::PR review labels: #${pr.number}: ${one(e?.message ?? e)}`);
        code = 1;
        if (!unknown(e)) continue;
        try {
          await workOut({ tools, env, fetch, now, sleep, say, pr: await tools.api.pullRequest({ repo, number: pr.number }) });
        } catch (again) {
          if (unknown(again)) await takeOffReady({ tools, env, now, say, pr, text: `The result of the last review could not be worked out again. Set the label ${tools.label} again for a new review.` }).catch((x) => say(`::error::PR review labels: #${pr.number}: ${one(x?.message ?? x)}`));
        }
      }
    }
    return code;
  } catch (e) {
    say(`::error::PR review labels: ${one(e?.message ?? e)}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.env).then((c) => process.exit(c));
}
