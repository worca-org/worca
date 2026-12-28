import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { CUT_AHEAD, redactAskText, redactAskLines, redactHead, redactLastLines, redactTail, streamTail } from '../src/core/ask/redact.mjs';

test('null/undefined → "", plain text untouched; anthropic, github, aws keys redacted', async () => {
  await checkRows([
    { name: 'null/undefined → "", plain text untouched', run: () => {
      assert.equal(redactAskText(null), '');
      assert.equal(redactAskText(undefined), '');
      assert.equal(redactAskText('hello world 123'), 'hello world 123');
    } },
    { name: 'anthropic, github, aws keys', run: () => {
      assert.equal(redactAskText('key=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'), 'key=sk-ant-<redacted>');
      assert.equal(redactAskText('token ghp_abcdefghijklmnopqrstuvwxyz0123456789 ok'), 'token ghp_<redacted> ok');
      assert.equal(redactAskText('github_pat_11ABCDEFG0123456789_abcdefghijklmnop'), 'github_pat_<redacted>');
      assert.equal(redactAskText('AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE'), 'AWS_ACCESS_KEY_ID=AKIA<redacted>');
      assert.equal(redactAskText('AKIA1234 is too short'), 'AKIA1234 is too short');
    } },
  ]);
});

test('a text is masked before it is cut: no part of a login or of a private key is left on either side', () => {
  const LOGIN = 'https://bot:Sup3rSecretPw0rd@git.example.test/x';
  const KEY = ['-----BEGIN PRIVATE KEY-----', 'MIIEvQIBADANBgkq', 'hkiG9w0BAQEFAASC', '-----END PRIVATE KEY-----'];
  for (let cut = 1; cut < 60; cut++) {
    assert.doesNotMatch(redactHead(`see ${LOGIN} now`, cut), /Sup|bot:/, `the first ${cut}`);
    assert.doesNotMatch(redactTail(`see ${LOGIN} now`, cut), /w0rd|Pw0/, `the last ${cut}`);
    assert.doesNotMatch(redactHead(KEY.join('\n'), cut), /MIIE|hkiG/);
  }
  const after = '@git.example.test/x sk-ant-';
  assert.equal(redactTail(`${LOGIN.split('@')[0]}${after}${'a'.repeat(CUT_AHEAD + 400 - 'SecretPw0rd'.length - after.length)}`, 400), ' sk-ant-<redacted>', 'the long key shrinks, so the place where the text was cut is shown');
  assert.equal(redactHead('a plain text', 7), 'a plain');
  assert.equal(redactTail('a plain text', 4), 'text');
  assert.equal(redactHead(null, 5), '');
  assert.equal(redactHead('x '.repeat(400_000), 6), 'x x x ');
  assert.deepEqual(redactAskLines(['a', ...KEY, 'b']), ['a', '<redacted>', '<redacted>', '<redacted>', '<redacted>', 'b']);
  assert.deepEqual(redactAskLines([...KEY.slice(2), 'b']), ['<redacted>', '<redacted>', 'b']);
  assert.deepEqual(redactAskLines([]), []);
  assert.deepEqual(redactLastLines(['a', ...KEY, 'b'].join('\n'), 3), ['<redacted>', '<redacted>', 'b']);
  assert.deepEqual(redactLastLines(['1', '2', '3'], 2), ['2', '3']);
  assert.deepEqual(redactLastLines([...KEY.slice(0, 3), 'x'], 2), ['<redacted>', '<redacted>'], 'the first line of the key stands above them, the last is not there');
});

test('streamTail: a credential shows no part, wherever two chunks share it and wherever the stream is cut', () => {
  const key = ['xoxb', '1234567890', 'ABCDEFGHIJKLMNOPQRSTUVWX'].join('-');
  const mask = (s) => s.replace(/xoxb-[A-Za-z0-9-]+/g, '<key>');
  const said = `refused for ${key} today`;
  for (let at = 1; at < said.length; at++) {
    const t = streamTail(100, mask);
    t.add(said.slice(0, at)); t.add(said.slice(at));
    assert.equal(t.text(), 'refused for <key> today', `split at ${at}`);
  }
  for (const kept of [CUT_AHEAD + 100, 100]) {
    for (let of = 0; of <= key.length + 1; of++) {
      const t = streamTail(100, mask);
      t.add(said); t.add('\n'); t.add('x '.repeat(kept).slice(0, kept - ' today\n'.length - of));
      assert.doesNotMatch(t.text(), /[A-X]{2}|\d{2}/, `${of} characters of it kept, of ${kept}`);
      assert.ok(t.text().length <= 100);
    }
  }
  const short = streamTail(100, (s) => mask(s).replace(/(?:x )+/g, ''));
  short.add(`${said}\n${'x '.repeat((CUT_AHEAD + 80) / 2)}`); short.add('end');
  assert.equal(short.text(), 'end');
});

