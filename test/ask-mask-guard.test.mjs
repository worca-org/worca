// test/ask-mask-guard.test.mjs
// maskTagged and restoreMarks: text the chat read redacted goes back to the store with its credentials, each one where the
// chat put its tag, or not at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { holdsForeignMark, holdsHidingMark, restoreMarks } from '../src/core/ask/mask-guard.mjs';
import { maskTagged, redactAskText } from '../src/core/ask/redact.mjs';
import { MARK_KEY_FILE, redactTagged } from '../src/core/ask/mark-tags.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const url = (pw) => `  postgres://app:${pw}@db/app`;
const section = (name, pw) => `${name}\nhost: db\n${url(pw)}\nuser: app\n`;
const refused = (r, why, what) => assert.deepEqual([what, r.ok, r.why], [what, false, why]);
const kept = (r, value, what) => assert.deepEqual(r, { ok: true, value }, what);
const GHP = `ghp_${'A1b2C3d4E5'.repeat(4)}`;

test('each hidden value has a tag of its own, the same one every time, and the text without the tags is the plain redaction', () => {
  const key = (type) => `-----BEGIN ${type}PRIVATE KEY-----\r\nMIIE\r\n-----END ${type}PRIVATE KEY-----`;
  const jwt = `eyJ${'h'.repeat(40)}.eyJ${'p'.repeat(40)}.${'s'.repeat(43)}`;
  for (const s of [url('a1'), GHP, `token=${GHP}&x=1`, `https://x:${GHP}@github.com/o`, `authorization: bearer\n  ${GHP}`, `Bearer ${jwt} ${jwt}`, key('RSA '), `a ${key('')} b`, `AKIAIOSFODNN7EXAMPLE${GHP}`,
    'xoxb-1-abc', 'https://discordapp.com/api/webhooks/12/ab_c', 'nats://tok@n:1', '*** <redacted> ghp_*** https://***@h', '']) {
    const { text, hidden } = maskTagged(s, (raw) => `${raw.length}`.padStart(8, '0'));
    assert.equal(text.replace(/#\d{8}/g, ''), redactAskText(s), s);
    assert.equal(redactAskText(redactTagged(s)), redactTagged(s), `shown again: ${s}`);
    let back = text;
    for (const h of hidden) back = back.replace(h.shown, () => h.raw);
    assert.equal(back, s, 'every mark stands for exactly what it replaced');
  }
  const [a, b, again] = [url('a1'), url('b2'), url('a1')].map(redactTagged);
  assert.equal(a, again);
  assert.notEqual(a, b);
  assert.match(a, /^ {2}postgres:\/\/\*\*\*#[0-9a-f]{8}@db\/app$/);
});

test('the tags\' secret: one per install, for its owner only, and an empty or cut file is replaced once for every process', async () => {
  const URL_OF = new URL('../src/core/ask/mark-tags.mjs', import.meta.url).href;
  const tagIn = (home, before = '') => new Promise((done, fail) => execFile(process.execPath, ['--input-type=module', '-e',
    `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; ${before}; const { markTag } = await import(${JSON.stringify(URL_OF)}); process.stdout.write([markTag('v'), markTag('v')].join(' '));`],
  { env: { ...process.env, WORCA_HOME: home } }, (err, stdout, stderr) => (err ? fail(err) : done({ tags: stdout.split(' '), stderr }))));
  const homeWith = (text) => { const home = tmpDir('worca-mark-key-'); mkdirSync(join(home, '.worca-cc')); if (text !== null) writeFileSync(join(home, '.worca-cc', MARK_KEY_FILE), text); return home; };
  const seen = new Set();
  for (const text of [null, '', 'a1b2']) {
    const home = homeWith(text);
    // Two at once, then a later one: whichever put its key in place, the later ones all know it.
    await Promise.all([tagIn(home), tagIn(home)]);
    const [one, two] = [await tagIn(home), await tagIn(home)];
    assert.deepEqual([...one.tags, ...two.tags], Array(4).fill(one.tags[0]), JSON.stringify(text));
    seen.add(one.tags[0]);
    if (process.platform !== 'win32') assert.equal(statSync(join(home, '.worca-cc', MARK_KEY_FILE)).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(join(home, '.worca-cc')).filter((n) => n.startsWith(MARK_KEY_FILE)), [MARK_KEY_FILE], 'no temp file is left');
  }
  assert.equal(seen.size, 3, 'another install has another secret: a tag tells nobody the value');
  // The other process puts its key in place right after this one saw that there was none: that key counts.
  const raced = homeWith(null);
  const theirs = 'b'.repeat(64);
  const { tags } = await tagIn(raced, `const real = fs.readFileSync; let n = 0; fs.readFileSync = (p, ...a) => { try { return real(p, ...a); } finally { if (String(p).endsWith('${MARK_KEY_FILE}') && ++n === 2) fs.writeFileSync(p, '${theirs}'); } }; syncBuiltinESMExports()`);
  assert.equal(readFileSync(join(raced, '.worca-cc', MARK_KEY_FILE), 'utf8'), theirs);
  assert.equal(tags[0], (await tagIn(homeWith(theirs))).tags[0]);
  // A full disk: one process agrees with itself, says so once, and leaves nothing that stands in a later one's way.
  const full = homeWith(null);
  const out = await tagIn(full, "const real = fs.writeFileSync; fs.writeFileSync = (p, ...a) => { real(p, ''); throw new Error('no space left'); }; syncBuiltinESMExports()");
  assert.equal(out.tags[0], out.tags[1]);
  assert.equal(out.stderr.match(/no secret can be kept in .*no space left/g)?.length, 1, out.stderr);
  assert.deepEqual(readdirSync(join(full, '.worca-cc')), []);
  const [a, b] = [await tagIn(full), await tagIn(full)];
  assert.equal(a.tags[0], b.tags[0]);
});

test('a value goes back in where its tag stands, whatever happened to the text around it', () => {
  const TWO = `# Logins\nstaging, production\n${section('staging', 'st4ge')}---\n${section('production', 'pr0d')}Ask Ana for access.\n`;
  const seen = redactTagged(TWO);
  const [staging, production] = [['staging', 'st4ge'], ['production', 'pr0d']].map(([n, pw]) => redactTagged(section(n, pw)));
  const [S, P] = [section('staging', 'st4ge'), section('production', 'pr0d')];
  for (const [what, sent, want] of [
    ['sent back as it was', seen, TWO],
    ['another line edited, a heading renamed', seen.replace('Ana', 'Bo').replace('\nstaging\n', '\nstage (eu)\n'), TWO.replace('Ana', 'Bo').replace('\nstaging\n', '\nstage (eu)\n')],
    ['\\r\\n line ends', seen.replaceAll('\n', '\r\n'), TWO.replaceAll('\n', '\r\n')],
    ['the sections swapped over a neutral line, their headings restyled', `# Logins\n${production.replace('production', 'PRODUCTION')}---\n${staging.replace('staging', 'STAGING')}`, `# Logins\n${P.replace('production', 'PRODUCTION')}---\n${S.replace('staging', 'STAGING')}`],
    ['the same with the headings as they were, both names in a list above', `staging, production\n${production}---\n${staging}`, `staging, production\n${P}---\n${S}`],
    ['one section taken out, one copied', `${production}${production}`, `${P}${P}`],
    ['the line around the value changed', redactTagged(url('st4ge')).trim().replace('postgres://', 'DB: postgresql://').replace('/app', '/other'), 'DB: postgresql://app:st4ge@db/other'],
  ]) kept(restoreMarks(sent, TWO), want, what);
  const key = '-----BEGIN RSA PRIVATE KEY-----\nMIIE\nabcd\n-----END RSA PRIVATE KEY-----';
  const note = `Key:\n${key}\nToken: ${GHP}\n`;
  kept(restoreMarks(`Token first: ${redactTagged(GHP)}\r\n${redactTagged(key).replace(/\n/g, '\r\n  ')}\r\n`, note), `Token first: ${GHP}\r\n${key.replace(/\n/g, '\r\n')}\r\n`, 'a private key, indented by the chat');
});

test('a private key whose first line the chat moved in or out keeps its other lines under it', () => {
  const block = (pad) => ['-----BEGIN PRIVATE KEY-----', 'MIIE', '  odd', '', '-----END PRIVATE KEY-----'].map((l) => (l ? pad + l : l)).join('\n');
  const yaml = (pad) => `tls:\n${pad.slice(2)}key: |\n${block(pad)}\nport: 1\n`;
  for (const [from, to] of [['    ', '        '], ['    ', '  '], ['  ', '  '], ['  ', '\t\t']]) {
    const stored = yaml(from);
    const sent = redactTagged(stored).replace(`${from}-----BEGIN`, () => `${to}-----BEGIN`);
    kept(restoreMarks(sent, stored), stored.replace(block(from), () => block(to)), JSON.stringify([from, to]));
  }
  // A first line that stands after a word has no indent of its own: the block goes back as it was stored.
  const stored = yaml('    ');
  kept(restoreMarks(redactTagged(stored).replace('    -----BEGIN', '    pem: -----BEGIN'), stored), stored.replace('    -----BEGIN', '    pem: -----BEGIN'), 'behind a word');
  // One value stored at two depths, and one that was never indented the same way throughout, are what they were.
  const uneven = `a:\n    -----BEGIN PRIVATE KEY-----\n  MIIE\n  -----END PRIVATE KEY-----\n`;
  kept(restoreMarks(redactTagged(uneven), uneven), uneven, 'uneven');
});

test('a mark that cannot be filled in is refused with the reason, never stored over a credential', () => {
  const db = `Login\n${url('n3w')}\ntoken ${GHP}\n`;
  const old = `Login\n${url('0ld')}\n`;
  refused(restoreMarks(redactAskText(db), db), 'untagged', 'a mark without its tag');
  refused(restoreMarks(redactAskText(db), null, { known: [db], all: [db] }), 'untagged', 'of another note, saved under a new name');
  refused(restoreMarks(redactTagged(old), db), 'unknown', 'a text read before the login changed');
  kept(restoreMarks(redactTagged(old), db, { known: [db, old] }), old, 'an older text of this chat gets its own login, never the new one');
  refused(restoreMarks(redactTagged(old), db, { all: [db, old] }), 'elsewhere', 'a value this write may not take');
  refused(restoreMarks(redactTagged(GHP).replace('ghp_', 'gho_'), db), 'broken', 'another prefix');
  refused(restoreMarks(redactTagged(GHP).replace('ghp_', ''), db), 'broken', 'no prefix');
  refused(restoreMarks(`${redactTagged(db)}${redactAskText(url('n3w'))}`, db), 'untagged', 'one of two without its tag');
  refused(restoreMarks(redactTagged(db), db, { tagOf: () => '00000000' }), 'unknown', 'two values with one tag');
});

test('a token whose hidden form carries a second mark goes back whole; a second mark that is left alone does not', () => {
  for (const s of ['Slack: Bearer xoxb-1234567890-abcdefghij\n', 'Socket mode: Bearer xapp-1-A0123-4567890-abcdef0123456789\n']) {
    const seen = redactTagged(s);
    assert.match(seen, /<redacted#[0-9a-f]{8}><redacted>/, 'one value, two marks, one tag');
    for (const strict of [false, true]) kept(restoreMarks(`${seen}more\n`, s, { strict }), `${s}more\n`, s);
    refused(restoreMarks(`${seen}and <redacted>\n`, s), 'untagged', 'the same mark beside it, of its own');
  }
});

test('a note that changed since the chat read it is named as that, wherever else its value could have come from', () => {
  const now = `Login\n${url('n3w')}\n`;
  const old = `Login\n${url('0ld')}\n`;
  refused(restoreMarks(redactTagged(old), now, { all: [now, old], stale: [old] }), 'changed');
  kept(restoreMarks(redactTagged(old), now, { known: [now, old], all: [now, old], stale: [old] }), old, 'a value another text of the chat still holds');
});

test('the login of an npm registry goes back whole, and its mark without the tag is refused', () => {
  const text = '//reg.corp/:_authToken=0paque-t0ken\n//reg.corp/:_password="aHVudGVyMg=="\n';
  const seen = redactTagged(text);
  assert.match(seen, /^\S+_authToken=\*{3}#[0-9a-f]{8}\n\S+_password="\*{3}#[0-9a-f]{8}"\n$/);
  assert.deepEqual(restoreMarks(`# moved\n${seen}`, text), { ok: true, value: `# moved\n${text}` });
  for (const line of redactAskText(text).trim().split('\n')) refused(restoreMarks(line, text), 'untagged', line);
});

test('a mark that is the text\'s own, or hides nothing, stays; with `strict` only its own, as many as it holds', () => {
  const own = 'echo "AKIA***"\n<redacted#00000001> stays\n';
  for (const strict of [false, true]) kept(restoreMarks(`${own}more\n`, own, { strict }), `${own}more\n`);
  kept(restoreMarks('The log shows AKIA*** twice: AKIA***\n', own), 'The log shows AKIA*** twice: AKIA***\n');
  refused(restoreMarks('AKIA*** AKIA***', own, { strict: true }), 'foreign');
  refused(restoreMarks('<redacted#00000001> <redacted#00000001>', own), 'unknown');
  // Its own mark and one that hides something, alike: as many go through as the text holds itself.
  const both = `AKIA***\n${url('a1')}\nlog of postgres://***@db\n`;
  kept(restoreMarks(redactTagged(both), both, { strict: true }), both);
  refused(restoreMarks(redactAskText(both), both), 'untagged');
});

test('a tagged mark is refused where nothing is ever filled in', () => {
  const mark = redactTagged(url('a1'));
  assert.equal(holdsForeignMark(mark, url('a1')), true);
  assert.equal(holdsHidingMark(mark, 'Weekly report'), true, 'free text: it hides what another tool showed');
  assert.equal(holdsHidingMark('The log shows AKIA***', 'Weekly report'), false);
  assert.equal(holdsHidingMark(mark, mark), false, 'the stored text\'s own');
});
