const row = (words) => Object.freeze(words);

export const PAUSE_WORDS = Object.freeze({
  usage_limit: row({ short: 'Usage limit', lower: 'usage limit', sentence: 'Usage limit reached', title: 'Usage limit reached',
    group: 'the usage limit was reached', feed: 'usage limit reached' }),
  cost_pipeline: row({ short: 'Cost limit', lower: 'cost limit', sentence: 'Cost limit reached', title: 'Cost cap reached',
    group: 'the run cost limit was reached', feed: 'its cost limit was reached' }),
  cost_total: row({ short: 'Total budget', lower: 'total budget', sentence: 'Total budget reached', title: 'Cost cap reached',
    group: 'the total cost limit was reached', feed: 'the total budget was reached' }),
  cost_pipeline_policy: row({ short: 'Team cap', lower: 'team cap', sentence: 'Team cap reached', title: 'Cost cap reached',
    feed: 'the team cost cap was reached' }),
  cost_total_policy: row({ short: 'Team total', lower: 'team total', sentence: 'Team total reached', title: 'Cost cap reached',
    feed: 'the team cost cap was reached' }),
  drain: row({ short: 'Restart', lower: 'restart', sentence: 'Paused for a restart', feed: 'worca was stopping' }),
  model_confirm: row({ short: 'Confirm model', lower: 'confirm model', title: 'Confirm the model to continue' }),
  error: row({ lower: 'error', title: 'Run paused on an error', feed: 'it hit an error' }),
  recoverable: row({ lower: 'recoverable', title: 'Run paused on an error', feed: 'it hit an error' }),
  night_guardrail: row({ title: 'Night guardrail reached', feed: 'an Away mode limit was reached' }),
  time_limit: row({ title: 'A step hit its time limit' }),
  terminated: row({ title: 'Run paused when worca was stopped' }),
});

export function pauseWord(reason, form) {
  const words = typeof reason === 'string' && Object.hasOwn(PAUSE_WORDS, reason) ? PAUSE_WORDS[reason] : null;
  return words && Object.hasOwn(words, form) ? words[form] : '';
}
