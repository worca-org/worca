import { REFUSAL_TEXT } from '../engines/claude-events.mjs';

export function humanErrorText(errorClass) {
  switch (errorClass) {
    case 'model': return "This model isn't available in your environment. Claude Code couldn't use it. Try another model, or add your custom model under Models › Catalogue (Expert mode).";
    case 'auth': return 'Authentication failed; check the credentials behind this model.';
    case 'usage_limit': return 'A usage limit was reached; wait for it to reset.';
    case 'rate_limit': return 'The endpoint is rate-limiting; try again shortly.';
    case 'quota': return 'A quota/billing problem was reported; check the account behind this model.';
    case 'network': return 'The endpoint was unreachable; check your connection and retry.';
    case 'refusal': return REFUSAL_TEXT;
    default: return null;
  }
}
