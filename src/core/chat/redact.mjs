// src/core/chat/redact.mjs
// Secret scrubbing for every worker-originated string (log frames, status
// details, send errors) BEFORE it reaches the host logger or the UI
// (chat-connectivity-design.md §4.4). Ported from the pre-1.0
// integrations/index.js secret scrub, extended with generic Bearer/token
// scrubs for the platforms added in 1.0 (Teams AAD tokens, app secrets).
// Workers legitimately hold bot tokens; this is the belt-and-braces layer for
// the strings they emit, not a substitute for not logging secrets.

/** The two shapes that go by the word in front alone; an ordinary word can stand there too (redactProse, ask/redact.mjs). */
export const TELEGRAM_BOT_RE = /bot\d+:[A-Za-z0-9_-]+/g;
// The token stands on the same line after any space, or first on a line below (a folded header). The space stays, so text
// read line by line keeps its lines. Below, a word with a colon after it is a key (`scheme: bearer` above
// `bearerFormat: JWT`), and a dash or dots start a list or a rule.
export const BEARER_RE = /(Bearer)([^\S\r\n]+|[^\S\r\n]*(?:(?:\r\n|\r(?!\n)|\n)[^\S\r\n]*)+(?=[._~+/-]*[A-Za-z0-9])(?![A-Za-z0-9._~+/-]*=*[^\S\r\n]*:))[A-Za-z0-9._~+/-]+=*/gi;
/** Messenger token shapes only this module knows — exported for src/core/secret-scan.mjs (it reports, never redacts). */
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

/** Each shape with what stands in its place, in the order they run (a `$1`, or a function, as String.replace takes them). */
export const MESSENGER_PASSES = Object.freeze([
  // Telegram bot tokens (123456:ABC-...) — bare or inside api.telegram.org URLs
  [TELEGRAM_BOT_RE, 'bot<redacted>'],
  [TELEGRAM_TOKEN_RE, '<redacted>'],
  // Slack incoming-webhook URLs + xox* OAuth tokens + xapp app tokens
  [/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+/g, 'hooks.slack.com/services/<redacted>'],
  [/xox[abeprs]-[A-Za-z0-9-]+/g, 'xox<redacted>'],
  [SLACK_APP_TOKEN_RE, 'xapp-<redacted>'],
  // Discord webhook URLs + bot tokens (base64ish triplet)
  [/(discord(?:app)?\.com\/api\/webhooks\/)\d+\/[A-Za-z0-9_-]+/g, '$1<redacted>'],
  [DISCORD_BOT_TOKEN_RE, '<redacted>'],
  // Authorization header values and JWTs (Teams Bot Framework / AAD)
  [BEARER_RE, '$1$2<redacted>'],
  // The first part alone matches too and is put back: a run that starts no token is read once, not again from every
  // `eyJ` inside it (100 KB of `-eyJ` took seconds).
  [/\beyJ[A-Za-z0-9_-]{10,}(\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b)?/g, (all, rest) => (rest ? '<redacted-jwt>' : all)],
  // client_secret=... in URL-encoded bodies (AAD token endpoint)
  [QUERY_TOKEN_RE, '$1$2=<redacted>'],
]);

/** The messenger token shapes (Telegram, Slack, Discord, Bearer, JWT, token queries) of a worker string, marked `<redacted>`. */
export const redactMessengerTokens = (input) => MESSENGER_PASSES.reduce((s, [re, rep]) => s.replace(re, rep), String(input));
