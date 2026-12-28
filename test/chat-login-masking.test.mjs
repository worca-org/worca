import { test } from 'node:test';
import assert from 'node:assert/strict';

import { commandView } from '../src/core/ask/commands.mjs';
import { ASK_EXTRA_PATTERNS, redactAskText } from '../src/core/ask/redact.mjs';
import { MESSENGER_PASSES } from '../src/core/chat/redact.mjs';
import { CREDENTIAL_PASSES, CREDENTIAL_SHAPES } from '../src/shared/secret-redact.mjs';

const mixed = (n) => 'aB3dE5gH7jK9mN1pQ3sT5vW7xY9zA2cD4fG6hJ8kL0nP2rS4'.repeat(3).slice(0, n);
const upper = (n) => 'Q7ZK2M9XW4RT8PB6VN3H'.repeat(3).slice(0, n);
const hex = (n) => '0a1b2c3d4e5f6789'.repeat(3).slice(0, n);
const letters = 'aBdEgHjKmNpQsTvWxYzAcDfGhJkLnPrS';
const jwt = [mixed(30), mixed(40), mixed(43)];
const login = Buffer.from('svc:hunter2-pass').toString('base64');

const TOKENS = [
  ['ghp_', mixed(36)], ['github_pat_', mixed(40)], ['glpat-', mixed(24)], ['xoxo-', mixed(24)], ['sk_live_', mixed(24)], ['AIza', mixed(35)],
  ['whsec_', mixed(24)], ['sk-proj-', mixed(48)], ['npm_', mixed(36)], ['pypi-', `AgEI${mixed(60)}`], ['glrt-', mixed(24)], ['hf_', letters],
  ['dckr_pat_', mixed(24)], ['hvs.', mixed(28)], ['SG.', `${mixed(22)}.${mixed(43)}`], ['AGE-SECRET-KEY-1', upper(58)], ['shpat_', hex(32)],
  ['dapi', hex(32)], ['NRAK-', upper(27)], ['lin_api_', mixed(40)],
];
const HIDDEN = [
  ...TOKENS.map(([prefix, secret]) => [`the key ${prefix}${secret} was refused`, secret]),
  [`sk-ant-api03-${mixed(48)}`, mixed(48)],
  [`AWS_ACCESS_KEY_ID=AKIA${upper(16)}`, upper(16)],
  [`bot123456:${mixed(35)}`, mixed(35)], [`telegram 12345678:${mixed(35)}`, mixed(35)],
  [`https://hooks.slack.com/services/T0123ABCD/B0123ABCD/${mixed(24)}`, mixed(24)],
  [`xoxb-1234567890-${mixed(24)}`, mixed(24)], [`xapp-1-A012-${mixed(24)}`, mixed(24)],
  [`https://discord.com/api/webhooks/123456789012/${mixed(40)}`, mixed(40)], [`${mixed(26)}.${mixed(6)}.${mixed(38)}`, mixed(38)],
  [`-H "Authorization: Bearer ${mixed(30)}"`, mixed(30)], [`Authorization: Bearer\n  ${mixed(30)}`, mixed(30)],
  [`GET /cb?access_token=${mixed(20)}&x=1`, mixed(20)],
  [`id eyJ${jwt[0]}.${jwt[1]}.${jwt[2]} end`, jwt.join('.')], [`id eyJ${hex(8)}.eyJ${hex(12)}.${hex(4)} end`, hex(12)],
  [`a\n-----BEGIN RSA PRIVATE KEY-----\n${mixed(64)}\n${hex(40)}\n-----END RSA PRIVATE KEY-----\nb`, `${mixed(64)}\n${hex(40)}`],
  ['DATABASE_URL=postgres://app:Sup3rSecretPw0rd@db:5432/app', 'Sup3rSecretPw0rd'],
  [`git clone https://${hex(20)}@git.example.test/x`, hex(20)], ['nats://s3cr3t-user@nats:4222', 's3cr3t-user'],
  [`//reg.corp/npm/:_password=${login}`, login],
  [`export GH_TOKEN=ghp_${mixed(36)}`, mixed(36)], [`{"apiKey": "ghp_${mixed(36)}"}`, mixed(36)], [`api_key: 'ghp_${mixed(36)}'`, mixed(36)],
];
const KEPT = [
  'commit 2b24b76f3a9d5e1c0b8f7a6d4c3e2b1a09f8e7d6', 'run 6ba7b810-9dad-11d1-80b4-00c04fd430c8',
  '/Users/someone/projects/acme-gateway/packages/billing/src/invoices/render-invoice-lines.test.mjs:120',
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'The password must have 8 characters, and the token is asked for once.', 'Password: must be 8 chars', 'ssh git@github.com',
  '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----', '//registry.npmjs.org/:_authToken=${NPM_TOKEN}', '.sk-spinner { }',
];

test('every known shape of a login is masked before the chat shows it, and ordinary text stays as it is', () => {
  const partLeft = (shown, secret) => Array.from({ length: secret.length - 6 }, (_, i) => secret.slice(i, i + 7)).find((part) => shown.includes(part));
  for (const [text, secret] of HIDDEN) assert.equal(partLeft(redactAskText(text), secret), undefined, text);
  for (const text of KEPT) assert.equal(redactAskText(text), text);

  const once = (re, text) => new RegExp(re.source, re.flags.replace('g', '')).exec(text);
  for (const [re] of [...MESSENGER_PASSES, ...ASK_EXTRA_PATTERNS, ...CREDENTIAL_PASSES]) assert.ok(HIDDEN.some(([text]) => once(re, text)), `no sample for ${re}`);
  const [, , tokenRe] = CREDENTIAL_SHAPES.find(([id]) => id === 'api-token');
  const known = once(new RegExp(`${tokenRe.source}|`), '').length - 1;
  const sampled = new Set(TOKENS.map(([prefix, secret]) => once(tokenRe, prefix + secret)?.slice(1).findIndex(Boolean)));
  assert.equal(sampled.size, known, 'one sample for each kind of token');

  const coloured = `\x1b[31mghp_\x1b[1m${mixed(36)}\x1b[0m\n`;
  assert.equal(partLeft(commandView({ command: 'gh auth token', sessionId: 't-1', seq: 1 }, coloured).tail, mixed(36)), undefined, 'colour codes inside a key');
});
