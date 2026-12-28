import { CLAUDE_SIGNED_OUT_CODE } from '../preflight.mjs';
import { REFUSAL_TEXT } from '../engines/claude-events.mjs';
import { chatLine } from '../../shared/cli-finding.mjs';
import { cliChecksApply, checkAddress, checkCli, withCommandNames } from '../cli-check.mjs';
import { remoteModeOf } from '../remote-access.mjs';
import { shellCheckApplies, testShellFile, shellFinding, shellTestEnv } from '../shell-file-check.mjs';

const URL_TOKEN_RE = /[a-z][\w+.-]*:\/\/\S+/gi;
const PATH_TOKEN_RE = /(?:[A-Za-z]:)?(?:[\\/][\w.@~-]+)*[\\/]([\w.@-]+)/g;

export function humanErrorText(errorClass) {
  switch (errorClass) {
    case 'model': return "This model isn't available in your environment. Claude Code couldn't use it. Try another model, or add your custom model under Models › Catalogue (Expert mode).";
    case 'auth': return 'Authentication failed; check the credentials behind this model.';
    case 'usage_limit': return 'A usage limit was reached; wait for it to reset.';
    case 'rate_limit': return 'The endpoint is rate-limiting; try again shortly.';
    case 'quota': return 'A quota/billing problem was reported; check the account behind this model.';
    case 'network': return 'The endpoint was unreachable; check your connection and retry.';
    case 'cli': return "The CLI can't run.";
    case 'refusal': return REFUSAL_TEXT;
    default: return null;
  }
}

export function replyCliChecks({ mock, relay, injected }) {
  return !mock && (!!injected || (relay ? shellCheckApplies() : cliChecksApply({ remoteMode: remoteModeOf() })));
}

export function replyStartTest(engine, cliCheck) {
  return (cliCheck ?? checkCli)(engine, { force: true }).catch(() => null);
}

export async function diagnoseReplyFailure({ err, engine, model, mock, relay, timedOut, deps }) {
  const cliChecks = () => replyCliChecks({ mock, relay, injected: deps.cliCheck });
  const cli = err?.errorClass === 'cli' && err.cliFinding ? err.cliFinding : null;
  const addressChecked = !cli && err?.errorClass === 'network' && engine === 'claude' && !mock && !!(deps.checkAddress || cliChecksApply());
  const addr = addressChecked ? await (deps.checkAddress ?? checkAddress)(model) : null;
  const notInstalled = (err && typeof err.notInstalled === 'string' && err.notInstalled) || null;
  let signedOut;
  let found = null;
  let probed = addressChecked;
  if (!cli && !addr && !err?.errorClass && !notInstalled && !timedOut && cliChecks()) {
    probed = true;
    signedOut = engine === 'claude' ? await deps.failedBecauseSignedOut({ message: err?.message || String(err), model }).catch(() => false) : false;
    if (!signedOut) found = await replyStartTest(engine, deps.cliCheck);
  }
  return { cliFinding: cli ?? addr ?? found, errorClass: found ? 'cli' : (err?.errorClass ?? undefined), notInstalled, signedOut, probed };
}

export function errorNoticeBlock({ message, cliErrorText, errorClass, cliFinding, notInstalled, engine, clean, max }) {
  const cli = withCommandNames(cliErrorText);
  const extra = cli && message && !String(message).includes(cli) ? cli : null;
  const joined = [message, extra].filter((s) => s && String(s).trim()).join('\n');
  const unlinked = cliFinding?.reason === 'address' ? joined.replace(URL_TOKEN_RE, 'ANTHROPIC_BASE_URL') : joined;
  const detail = cliFinding ? unlinked.replace(PATH_TOKEN_RE, (_m, name) => name) : joined;
  const setup = cliFinding ? (cliFinding.state === 'missing' || cliFinding.state === 'signin') : !!notInstalled;
  return {
    kind: 'notice',
    text: cliFinding ? chatLine(cliFinding) : notInstalled || humanErrorText(errorClass),
    ...(setup && (cliFinding || notInstalled) ? { claudeSetup: true, setupEngine: cliFinding?.engine || engine } : {}),
    errorClass,
    detail: detail ? clean(detail).slice(-max) : null,
  };
}

export function lateShellWanted({ shellCheck, errorClass, cliFinding, notInstalled, signedOut, code, timedOut, engine, mock, relay, injected }) {
  return !!shellCheck && !errorClass && !cliFinding && !notInstalled && !signedOut && code !== CLAUDE_SIGNED_OUT_CODE && !timedOut
    && engine === 'claude' && !mock && (!!injected || (relay ? shellCheckApplies() : cliChecksApply({ remoteMode: remoteModeOf() })));
}

export function lateShellNotice({ messageId, store, onOutOfTurn, shellFileTest }) {
  Promise.resolve()
    .then(() => (shellFileTest ?? testShellFile)({ env: shellTestEnv() }))
    .then((result) => {
      const finding = shellFinding(result);
      if (!finding) return;
      const stored = store.getMessage(messageId);
      if (!stored) return;
      const text = chatLine(finding);
      const message = store.setMessageBlocks(messageId, [...(Array.isArray(stored.blocks) ? stored.blocks : []), { kind: 'notice', text, finding }]);
      if (message) onOutOfTurn({ type: 'ask-message', message });
    })
    .catch(() => {});
}
