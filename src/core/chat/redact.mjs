export const TELEGRAM_BOT_RE = /bot\d+:[A-Za-z0-9_-]+/g;
export const BEARER_RE = /(Bearer)([^\S\r\n]+|[^\S\r\n]*(?:(?:\r\n|\r(?!\n)|\n)[^\S\r\n]*)+(?=[._~+/-]*[A-Za-z0-9])(?![A-Za-z0-9._~+/-]*=*[^\S\r\n]*:))[A-Za-z0-9._~+/-]+=*/gi;
export const TELEGRAM_TOKEN_RE = /\b\d{6,}:[A-Za-z0-9_-]{30,}/g;
export const SLACK_APP_TOKEN_RE = /xapp-[A-Za-z0-9-]+/g;
export const DISCORD_BOT_TOKEN_RE = /\b[\w-]{23,28}\.[\w-]{6,7}\.[\w-]{27,}\b/g;
export const QUERY_TOKEN_RE = /([?&]|\b)(client_secret|access_token|token)=[^&\s]+/gi;
export const CHAT_TOKEN_SHAPES = Object.freeze([
  ['telegram-bot-token', 'a Telegram bot token', TELEGRAM_TOKEN_RE],
  ['slack-app-token', 'a Slack app-level token', SLACK_APP_TOKEN_RE],
  ['discord-bot-token', 'a Discord bot token', DISCORD_BOT_TOKEN_RE],
  ['query-credential', 'a credential in a URL query or form body', QUERY_TOKEN_RE],
]);

export const MESSENGER_PASSES = Object.freeze([
  [TELEGRAM_BOT_RE, 'bot<redacted>'],
  [TELEGRAM_TOKEN_RE, '<redacted>'],
  [/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+/g, 'hooks.slack.com/services/<redacted>'],
  [/xox[abeprs]-[A-Za-z0-9-]+/g, 'xox<redacted>'],
  [SLACK_APP_TOKEN_RE, 'xapp-<redacted>'],
  [/(discord(?:app)?\.com\/api\/webhooks\/)\d+\/[A-Za-z0-9_-]+/g, '$1<redacted>'],
  [DISCORD_BOT_TOKEN_RE, '<redacted>'],
  [BEARER_RE, '$1$2<redacted>'],
  [/\beyJ[A-Za-z0-9_-]{10,}(\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b)?/g, (all, rest) => (rest ? '<redacted-jwt>' : all)],
  [QUERY_TOKEN_RE, '$1$2=<redacted>'],
]);

export const redactMessengerTokens = (input) => MESSENGER_PASSES.reduce((s, [re, rep]) => s.replace(re, rep), String(input));
