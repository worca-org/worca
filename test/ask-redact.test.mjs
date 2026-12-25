// test/ask-redact.test.mjs
// P1/T6: best-effort redaction for text that flows from tools to the model and
// from the model to the DB (ask-worca-design.md §6.1 redact.mjs, §6.6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { sep } from 'node:path';
import { scrubGitText } from '../src/core/git-text.mjs';
import { redactCredentialShapes } from '../src/shared/secret-redact.mjs';
import { checkRows } from './helpers/rows.mjs';
import { CUT_AHEAD, proseHead, redactAskText, redactAskLines, redactCutText, redactHead, redactLastLines, redactProse, redactTail, streamTail } from '../src/core/ask/redact.mjs';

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

test('PEM private key blocks collapse to a placeholder (any key type, multi-line)', () => {
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nABCD\n-----END RSA PRIVATE KEY-----';
  assert.equal(redactAskText(`before\n${pem}\nafter`),
    'before\n-----BEGIN PRIVATE KEY-----\n<redacted>\n-----END PRIVATE KEY-----\nafter');
  const ec = '-----BEGIN PRIVATE KEY-----\nxyz\n-----END PRIVATE KEY-----';
  assert.equal(redactAskText(ec), '-----BEGIN PRIVATE KEY-----\n<redacted>\n-----END PRIVATE KEY-----');
  assert.equal(redactAskText('-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----'),
    '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----', 'certificates are not secrets');
  const two = `${pem}\nKEEP THIS LINE\n${ec}`;
  assert.equal(redactAskText(two),
    '-----BEGIN PRIVATE KEY-----\n<redacted>\n-----END PRIVATE KEY-----\nKEEP THIS LINE\n-----BEGIN PRIVATE KEY-----\n<redacted>\n-----END PRIVATE KEY-----',
    'lazy match: the text between two key blocks survives');
});

test('every GitHub token prefix is redacted (gh auth token prints gho_)', () => {
  for (const pre of ['ghp', 'gho', 'ghs', 'ghu', 'ghr']) {
    assert.equal(redactAskText(`token ${pre}_abcdefghijklmnopqrstuvwxyz0123456789 end`), `token ${pre}_<redacted> end`, pre);
  }
  assert.equal(redactAskText('github_pat_11ABCDEFG0123456789_abcdefghijklmnop'), 'github_pat_<redacted>');
});

test('composes with chat/redact.mjs (messenger patterns still apply)', () => {
  assert.equal(redactAskText('Authorization: Bearer abc.def.ghi'), 'Authorization: Bearer <redacted>');
  assert.equal(redactAskText('xoxb-123-abc'), 'xox<redacted>');
});

test('a Bearer token is known on its own line or first on one below, and the lines stay', () => {
  const TOKEN = 'abcdEFGH0123.ijklMNOP4567.qrst';
  assert.equal(redactAskText(`-H "Authorization: Bearer ${TOKEN}"`), '-H "Authorization: Bearer <redacted>"');
  for (const gap of ['\n    ', '\r\n\t', '\n', '\r']) assert.equal(redactAskText(`Authorization: Bearer${gap}${TOKEN}==\nHost: x`), `Authorization: Bearer${gap}<redacted>\nHost: x`);
  for (const [what, was, now] of [
    ['a wrapped curl header, a quote right behind the token', `-H "Authorization: Bearer\n  ${TOKEN}" -d x`, '-H "Authorization: Bearer\n  <redacted>" -d x'],
    ['a comma right behind it', `{auth: Bearer\n${TOKEN}, x: 1}`, '{auth: Bearer\n<redacted>, x: 1}'],
    ['a no-break space', `Bearer\u00a0${TOKEN}`, 'Bearer\u00a0<redacted>'],
    ['an empty line between', `Bearer\n\n${TOKEN}`, 'Bearer\n\n<redacted>'],
    ['a short token on the next line', 'Bearer\n  abc123def', 'Bearer\n  <redacted>'],
    ['the scheme as it was written', `authorization: bearer ${TOKEN}`, 'authorization: bearer <redacted>'],
  ]) assert.equal(redactAskText(was), now, what);
  for (const s of ['scheme: bearer\nbearerFormat: JWT', 'scheme: bearer\r\n\r\nbearerFormat : JWT', '  scheme: bearer\n  x-a-long-extension-key-of-the-document: 1', 'the bearer\n\n- next item\n---']) assert.equal(redactAskText(s), s);
});

test('text made to stall the patterns is read in one pass: the JWT and private-key shapes never rescan it', () => {
  for (const [name, s] of [['eyJ', '-eyJ'.repeat(25_600)], ['a header, then a long run', `${'-eyJ'.repeat(12_800)}.${'b'.repeat(51_200)}`],
    ['BEGIN', '-----BEGIN PRIVATE KEY-----\n'.repeat(3_700)], ['one long run', 'a'.repeat(2_000_000)],
    ['Bearer, then line breaks', `Bearer${'\n '.repeat(100_000)}`], ['Bearer, then one long key', `Bearer\n${'bearer'.repeat(50_000)}:`],
    ['Bearer, then spaces', `Bearer${' '.repeat(100_000)}\n${' '.repeat(100_000)}`], ['Bearer lines', 'Bearer\nBearer:'.repeat(20_000)],
    ['Bearer, then a few Windows line ends', `Bearer${'\r\n'.repeat(26)}:`], ['Bearer, then many of them', `Bearer${'\r\n '.repeat(60_000)}`], ['and old Mac ones', `Bearer${'\r'.repeat(100_000)}`]]) {
    const t = performance.now();
    assert.equal(redactAskText(s), s, name);
    assert.ok(performance.now() - t < 200, `${name}: ${Math.round(performance.now() - t)} ms`);
  }
});

test('a log with thousands of first or last key lines on one line is marked in one pass', () => {
  const [begin, end] = ['BEGIN', 'END'].map((w) => `-----${w} RSA PRIVATE KEY-----`.repeat(20_000));
  for (const [name, lines] of [['last lines', ['x', end, 'y']], ['first lines', ['x', begin, 'y']], ['both', [end + begin]]]) {
    const { user, system } = process.cpuUsage();
    const out = redactAskLines(lines);
    const now = process.cpuUsage();
    assert.equal(out.length, lines.length, name);
    assert.ok(!out.join('').includes('PRIVATE KEY'), name);
    assert.ok(now.user + now.system - user - system < 600_000, `${name}: ${Math.round((now.user + now.system - user - system) / 1000)} ms`);
  }
});

test('a JWT is masked wherever it starts in a run, however long its payload, and an unfinished one is left', () => {
  const seg = (c, n) => c.repeat(n);
  const jwt = `eyJ${seg('h', 40)}.${seg('p', 20_000)}.${seg('s', 43)}`;
  assert.equal(redactAskText(`id_token ${jwt} end`), 'id_token <redacted-jwt> end');
  assert.equal(redactAskText(`x-${jwt}`), 'x-<redacted-jwt>');
  // Two parts are no token; the whole one right behind them still is.
  assert.equal(redactAskText(`eyJ${seg('h', 12)}.${seg('p', 4)} ${jwt}`), `eyJ${seg('h', 12)}.${seg('p', 4)} <redacted-jwt>`);
  // Header and payload lengths only this pattern takes: the shared one wants a second eyJ.
  assert.equal(redactAskText('eyJhbGciOiJI1.abcdefghij.klmnopqrst'), '<redacted-jwt>');
  // And lengths only the shared one takes: a short payload, and no signature.
  assert.equal(redactAskText('id eyJhbGciOiJ.eyJzdWIi.c2ln end'), 'id eyJ*** end');
  assert.equal(redactAskText('id eyJhbGciOiJub25lIn0.eyJzdWIiOiJhIn0. end'), 'id eyJ*** end');
});

test('the logins only the user-token and NATS shapes know are masked, and a plain user name stays', () => {
  assert.equal(redactAskText('git clone https://a1b2c3d4e5f6a7b8c9d0@git.example.test/x'), 'git clone https://***@git.example.test/x');
  assert.equal(redactAskText('nats://s3cr3t@nats:4222 and nats://app:pw@nats:4222'), 'nats://***@nats:4222 and nats://***@nats:4222');
  assert.equal(redactAskText('git clone https://deploy@git.example.test/x'), 'git clone https://deploy@git.example.test/x');
});

test('a diff hunk keeps its structure around the redaction', () => {
  const diff = 'diff --git a/.envrc b/.envrc\n+export KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz\n-old\n';
  assert.equal(redactAskText(diff), 'diff --git a/.envrc b/.envrc\n+export KEY=sk-ant-<redacted>\n-old\n');
});

test('the credential shapes the messenger patterns miss: an npm token, a database login in a URL', () => {
  const npm = `npm_${'a1B2c3D4e5'.repeat(3)}a1B2c3`;
  assert.equal(redactAskText(`//registry.npmjs.org/:_authToken=${npm}`), '//registry.npmjs.org/:_authToken=npm_***');
  assert.equal(redactAskText('DATABASE_URL=postgres://u:pw@db:5432/app'), 'DATABASE_URL=postgres://***@db:5432/app');
  // A login holding a token the GitHub pattern already marked loses the whole login, so no part of it is left.
  assert.equal(redactAskText('git push https://x:ghp_abcdefghijklmnopqrstuvwxyz0123456789@github.com/o/r'), 'git push https://***@github.com/o/r');
  for (const s of [`a ${npm} b`, 'postgres://u:pw@db', 'AKIAIOSFODNN7EXAMPLE', 'nats://tok@nats:4222']) {
    const once = redactAskText(s);
    assert.equal(redactAskText(once), once, `a second pass changes nothing: ${s}`);
  }
  // Ordinary prose and config words stay: only the credential shapes run, no key=value rule.
  assert.equal(redactAskText('Password: must be 8 chars'), 'Password: must be 8 chars');
  assert.equal(redactAskText('ssh git@github.com and see ?sig=abc'), 'ssh git@github.com and see ?sig=abc');
});

test('the login of an npm registry goes, in chat, git and error text alike; the same names in code and prose stay', () => {
  const login = Buffer.from('svc:hunter2-pass').toString('base64');   // made here, so that no scanner takes the file for a leak
  for (const [line, shown = line] of [
    ['npm error //reg.corp/:_authToken=0paque-t0ken rest', 'npm error //reg.corp/:_authToken=*** rest'],
    [`-//localhost:4873/:_auth=${login}\n+//reg.corp/npm/:_password=${login}`, '-//localhost:4873/:_auth=***\n+//reg.corp/npm/:_password=***'],
    ['npm config set "//reg.corp/:_authToken=0paque"', 'npm config set "//reg.corp/:_authToken=***"'],
    ['//reg.corp/:_password="aHVudGVyMg=="', '//reg.corp/:_password="***"'],   // as npm itself writes it
    ['if (line.startsWith("//reg.corp/:_authToken=")) return;'], ['"//reg.corp/:_authToken="+token+"\\n"'],
    ['//registry.npmjs.org/:_authToken=${NPM_TOKEN}'], ['//reg.corp/:username=svc'],
    [`_auth=${login}`], ['this._password = value1;'], ['constructor(private readonly _auth: OAuth2Client) {}'], ['connect(_auth=auth1)'],
    ['Authorization: Basic authentication is off'], ["headers: { 'x-api-key': key1, 'x-api-version': '2' },"],
  ]) for (const mask of [redactCredentialShapes, scrubGitText, redactAskText, redactProse]) {
    assert.equal(mask(line), shown, mask.name);
    assert.equal(mask(shown), shown, `${mask.name} twice`);
  }
});

test('a token glued after an AWS key id is masked in the same pass as the key id', () => {
  const glued = 'AKIAIOSFODNN7EXAMPLEghp_abcdefghijklmnopqrstuvwxyz0123456789';
  assert.equal(redactAskText(glued), 'AKIA***ghp_***');
});

test('a text is masked before it is cut: no part of a login or of a private key is left on either side', () => {
  const LOGIN = 'https://bot:Sup3rSecretPw0rd@git.example.test/x';
  const KEY = ['-----BEGIN PRIVATE KEY-----', 'MIIEvQIBADANBgkq', 'hkiG9w0BAQEFAASC', '-----END PRIVATE KEY-----'];
  for (let cut = 1; cut < 60; cut++) {
    assert.doesNotMatch(redactHead(`see ${LOGIN} now`, cut), /Sup|bot:/, `the first ${cut}`);
    assert.doesNotMatch(redactTail(`see ${LOGIN} now`, cut), /w0rd|Pw0/, `the last ${cut}`);
    assert.doesNotMatch(redactHead(KEY.join('\n'), cut), /MIIE|hkiG/);
  }
  assert.equal(redactHead('a plain text', 7), 'a plain');
  assert.equal(redactTail('a plain text', 4), 'text');
  assert.equal(redactHead(null, 5), '');
  // Only a little past the cut is read, and what is cut off there is not taken for whole.
  assert.equal(redactHead('x '.repeat(400_000), 6), 'x x x ');
  // Lines stay lines: a key over four of them is marked on each, also when the list starts inside it.
  assert.deepEqual(redactAskLines(['a', ...KEY, 'b']), ['a', '<redacted>', '<redacted>', '<redacted>', '<redacted>', 'b']);
  assert.deepEqual(redactAskLines([...KEY.slice(2), 'b']), ['<redacted>', '<redacted>', 'b']);
  assert.deepEqual(redactAskLines([]), []);
  assert.deepEqual(redactLastLines(['a', ...KEY, 'b'].join('\n'), 3), ['<redacted>', '<redacted>', 'b']);
  assert.deepEqual(redactLastLines(['1', '2', '3'], 2), ['2', '3']);
  assert.deepEqual(redactLastLines([...KEY.slice(0, 3), 'x'], 2), ['<redacted>', '<redacted>'], 'the first line of the key stands above them, the last is not there');
});

test('streamTail: a credential shows no part, wherever two chunks share it and wherever the stream is cut', () => {
  // Joined at run time: GitHub's push protection refuses a commit with a token-shaped literal.
  const key = ['xoxb', '1234567890', 'ABCDEFGHIJKLMNOPQRSTUVWX'].join('-');
  const mask = (s) => s.replace(/xoxb-[A-Za-z0-9-]+/g, '<key>');
  const said = `refused for ${key} today`;
  for (let at = 1; at < said.length; at++) {
    const t = streamTail(100, mask);
    t.add(said.slice(0, at)); t.add(said.slice(at));
    assert.equal(t.text(), 'refused for <key> today', `split at ${at}`);
  }
  // Both cuts, one character at a time: where the raw text is let go, and where the shown one starts.
  for (const kept of [CUT_AHEAD + 100, 100]) {
    for (let of = 0; of <= key.length + 1; of++) {
      const t = streamTail(100, mask);
      t.add(said); t.add('\n'); t.add('x '.repeat(kept).slice(0, kept - ' today\n'.length - of));
      assert.doesNotMatch(t.text(), /[A-X]{2}|\d{2}/, `${of} characters of it kept, of ${kept}`);
      assert.ok(t.text().length <= 100);
    }
  }
  // A mask that makes the text much shorter brings the raw cut into what is shown.
  const short = streamTail(100, (s) => mask(s).replace(/(?:x )+/g, ''));
  short.add(`${said}\n${'x '.repeat((CUT_AHEAD + 80) / 2)}`); short.add('end');
  assert.equal(short.text(), 'end');
});

test('a first or a last line of a private key that stands alone hides as many lines as a key has, not the whole log', () => {
  const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i}`);
  const [BEGIN, END] = ['-----BEGIN PRIVATE KEY-----', '-----END PRIVATE KEY-----'];
  const hidden = (shown) => shown.filter((l) => l === '<redacted>').length;
  for (const [what, src, n] of [
    ['a first line alone', ['a', BEGIN, ...lines(500)], 201], ['a last line alone', [...lines(500), END, 'b'], 201],
    ['a first line alone, a key further down', [BEGIN, ...lines(500), BEGIN, 'MIIE', END, 'b'], 204],
    ['a whole key of any length', ['a', BEGIN, ...lines(500), END, 'b'], 502],
  ]) {
    const shown = redactAskLines(src);
    assert.deepEqual([shown.length, hidden(shown)], [src.length, n], what);
    for (const [i, l] of src.entries()) if (shown[i] !== '<redacted>') assert.equal(shown[i], l, what);
    assert.doesNotMatch(shown.join('\n'), /PRIVATE KEY|MIIE/, what);
  }
  const log = lines(500).join('\n');
  assert.equal(redactCutText(`${BEGIN}\n${log}\nhalf-a-wo`, { tail: true }), `<redacted>\n${lines(500).slice(200).join('\n')}\n`);
  assert.equal(redactCutText(`cut\n${log}\n${END}\nnext`, { head: true }), `${lines(500).slice(0, 300).join('\n')}\n<redacted>\nnext`);
  assert.match(redactHead(`${BEGIN}\n${lines(5000).join('\n')}`, 5000), /^<redacted>\nline 200\n/);
  const t = process.cpuUsage();
  redactAskLines(Array.from({ length: 60_000 }, (_, i) => (i % 2 ? BEGIN : 'x')));
  redactAskLines(Array.from({ length: 60_000 }, (_, i) => (i % 2 ? END : 'x')));
  const used = process.cpuUsage(t);
  assert.ok((used.user + used.system) / 1000 < 3000, 'many lone lines are read once');
});

test('no module cuts a text before it masks it: a cut through a credential leaves a part no pattern knows', () => {
  const root = new URL('../', import.meta.url);
  const found = [];
  for (const top of ['src/', 'ui/']) for (const f of readdirSync(new URL(top, root), { recursive: true }).filter((n) => /\.m?js$/.test(n)).map((n) => top + n.split(sep).join('/'))) {
    if (f === 'src/core/ask/redact.mjs') continue;   // it reads a little past each cut
    const s = readFileSync(new URL(f, root), 'utf8');
    for (const m of s.matchAll(/\b(?:redact(?:AskText|AskLines|Prose|Tagged)|maskTagged)\(/g)) {
      const from = m.index + m[0].length;
      let to = from;
      for (let open = 1; to < s.length && open; to++) open += s[to] === '(' ? 1 : s[to] === ')' ? -1 : 0;
      if (/\.(?:slice|substring|substr)\(/.test(s.slice(from, to))) found.push(`${f}:${s.slice(0, m.index).split('\n').length}`);
    }
  }
  assert.deepEqual(found, []);
});

test('a name or a question keeps its plain words after "bearer", "token=" and "bot12:"; a credential there still goes', () => {
  for (const s of ['Add bearer authentication to the API', 'Should the API accept Bearer tokens or session cookies?', 'Bearer tokens only', 'Bearer token-based auth',
    'Drop the bearer/session split', 'Bearer JWTs, not cookies', 'Move bearer auth.', 'Read `token=` from the query', 'Rename token=value to key', 'Handle token=<your-token> in links',
    'bot12: say hello', 'bot12:restart the queue', 'Reject a Bearer\nheader that is empty']) assert.equal(redactProse(s), s, s);
  for (const [s, shown] of [
    ['Use Bearer abc123def for now', 'Use Bearer <redacted> for now'], ['Bearer abcdefghijklmnopqrstuvwxyz', 'Bearer <redacted>'], ['Bearer sEcReTwOrD', 'Bearer <redacted>'],
    ['Bearer abcd-efgh-ijkl-mnop', 'Bearer <redacted>'], ['open https://x.test/?token=hunter now', 'open https://x.test/?token=<redacted> now'],
    ['?client_secret=horse&access_token=battery', '?client_secret=<redacted>&access_token=<redacted>'], ['bot12:AAHdqTcvCH1vGWJ says hi', 'bot<redacted> says hi'],
    ['Rotate ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'Rotate ghp_<redacted>'], ['Read https://me:hunter@db.test', 'Read https://***@db.test'],
    ['Bearer auth of `<redacted#1f3a9c20>`', 'Bearer auth of `<redacted#1f3a9c20>`'],
  ]) assert.equal(redactProse(s), shown, s);
  // What the model reads, and an error, keep the strict reading: there a plain word after the scheme can be a password.
  assert.equal(redactAskText('Authorization: Bearer horse'), 'Authorization: Bearer <redacted>');
  // Cut like redactHead: masked first, and the word the reading ends in goes.
  assert.equal(proseHead('Add bearer authentication to the API', 26), 'Add bearer authentication ');
  assert.equal(proseHead('Log in with Bearer abc123def456 on every call', 25), 'Log in with Bearer <redac');
  assert.equal(proseHead(null, 5), '');
  const t = performance.now();
  for (const s of [`Bearer ${'-'.repeat(200_000)}a1`, `token=${'a-'.repeat(100_000)}1`, 'token=\u00e9'.repeat(30_000)]) redactProse(s);
  assert.ok(performance.now() - t < 500, 'long values are read once');
});

test('text that was cut before it came loses the word at the cut and the rest of a private key, and nothing else', () => {
  assert.equal(redactCutText('9j0K1l2 and more\nnext', { head: true }), 'next', 'a short first line goes whole: it can hold a value that lost its name');
  assert.equal(redactCutText(`9j0K1l2 ${'w '.repeat(600)}\nnext`, { head: true }), ` ${'w '.repeat(600)}\nnext`);
  assert.equal(redactCutText('done, then https://bot:Sup3rSec', { tail: true }), 'done, then ');
  assert.equal(redactCutText('hkiG9w0B\n-----END PRIVATE KEY-----\nnext', { head: true }), '<redacted>\nnext');
  assert.equal(redactCutText('one\n-----BEGIN PRIVATE KEY-----\nMIIEvQ', { tail: true }), 'one\n<redacted>');
  assert.equal(redactCutText('whole text'), 'whole text');
});

test('a key of 32 characters or more that starts with sk- is masked, one a person made of plain words too', () => {
  const mixed = 'aB3dE5gH7jK9mN1pQ3sT5vW7xY9zA2cD4fG6hJ8kL0nP2rS4';   // 48 characters
  const keys = {
    OpenAI: `sk-${mixed}`,
    'OpenAI, a project': `sk-proj-${mixed}_${mixed}-T3BlbkFJ${mixed}`,
    'OpenAI, a service account': `sk-svcacct-${mixed}-T3BlbkFJ${mixed}`,
    'OpenAI, an administrator': `sk-admin-${mixed}-T3BlbkFJ${mixed}`,
    Anthropic: `sk-ant-api03-${mixed}-${mixed}AA`,
    'Claude Code sign-in': `sk-ant-oat01-${mixed}-${mixed}AA`,
    OpenRouter: `sk-or-v1-${'0a1b2c3d4e5f6789'.repeat(4)}`,
    'DeepSeek, Qwen': `sk-${'0a1b2c3d4e5f6789'.repeat(2)}`,
    'a provider of lower-case letters only': `sk-${'abcdefghijklmnopqrstuvwx'.repeat(2)}`,
    Langfuse: 'sk-lf-1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d',
    'a LiteLLM gateway, chosen by a person': 'sk-acme-gateway-master-key-for-production',
  };
  for (const [who, key] of Object.entries(keys)) {
    for (const text of [`401: the key ${key} was refused`, `{"key":"${key}"}`, `--key=${key}\n`]) {
      const shown = redactAskText(text);
      assert.match(shown, /sk-[a-z0-9-]*(?:\*\*\*|<redacted>)/, `${who}: ${shown}`);
      for (let i = 12; i + 8 <= key.length; i += 4) assert.ok(!shown.includes(key.slice(i, i + 8)), `${who}: ${shown}`);
    }
  }
  assert.equal(redactAskText('.sk-spinner { } .task-list-with-a-very-long-name-that-goes-on-and-on { }'), '.sk-spinner { } .task-list-with-a-very-long-name-that-goes-on-and-on { }');
});
