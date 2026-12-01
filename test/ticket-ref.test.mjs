// test/ticket-ref.test.mjs — the one id grammar Requirements uses (src/shared/ticket-ref.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REF_KINDS, DEFAULT_REF, KEY_MAX, refOfCaps, parseTicketRef, isTicketKey, normaliseKey, projectOfKey, keyFileStem } from '../src/shared/ticket-ref.mjs';
import { GITHUB_REF_ROWS } from './helpers/ticket-ref-fixtures.mjs';

test('parses owner/repo#N and the GitHub links to one key', () => {
  for (const { text, key } of GITHUB_REF_ROWS) {
    const p = parseTicketRef(text);
    assert.equal(p ? p.key : null, key, text);
    if (p) { assert.equal(p.ref, 'github-issue'); assert.equal(p.repo, key.split('#')[0]); }
  }
});

test('link and id give one key, with the form that was typed', () => {
  assert.equal(parseTicketRef('octo/hello#12').form, 'ref');
  assert.equal(parseTicketRef('https://github.com/octo/hello/issues/12').form, 'link');
  assert.equal(parseTicketRef('https://github.com/octo/hello/issues/12').number, 12);
  assert.equal(parseTicketRef('https://github.com/octo/hello/issues/12').key, parseTicketRef('octo/hello#12').key);
});

test('refuses a repository of . or .., a long owner, a long number', () => {
  for (const t of ['octo/.#1', 'octo/..#1', `${'a'.repeat(40)}/r#1`, 'octo/r#1234567890', '-octo/r#1', 'octo/r s#1']) assert.equal(parseTicketRef(t), null, t);
  assert.equal(parseTicketRef(`${'a'.repeat(39)}/${'r'.repeat(100)}#999999999`).key.length <= KEY_MAX, true);
});

test('Jira keys and links read as pastedKeyOf did', () => {
  assert.deepEqual(parseTicketRef('shop-124'), { ref: 'jira-key', key: 'SHOP-124', form: 'key' });
  assert.deepEqual(parseTicketRef(' SHOP_X-1 '), { ref: 'jira-key', key: 'SHOP_X-1', form: 'key' });
  assert.deepEqual(parseTicketRef('https://acme.atlassian.net/browse/shop-9'), { ref: 'jira-key', key: 'SHOP-9', form: 'link' });
  assert.deepEqual(parseTicketRef('https://acme.atlassian.net/jira/software/projects/S/boards/1?selectedIssue=S-3'), { ref: 'jira-key', key: 'S-3', form: 'link' });
  for (const t of ['hello world', '12', 'SHOP', '-1', '', '   ', null, undefined, 5]) assert.equal(parseTicketRef(t), null, String(t));
});

test('a bare word shaped like a Jira key is form key (utf-8, bug-42, v-2)', () => {
  for (const t of ['utf-8', 'bug-42', 'v-2']) assert.equal(parseTicketRef(t).form, 'key', t);
  assert.equal(parseTicketRef('utf-8').key, 'UTF-8');
});

test('isTicketKey, normaliseKey and projectOfKey per kind', () => {
  assert.equal(isTicketKey('jira-key', 'SHOP-1'), true);
  assert.equal(isTicketKey('jira-key', 'octo/hello#1'), false);
  assert.equal(isTicketKey('github-issue', 'octo/hello#1'), true);
  assert.equal(isTicketKey('github-issue', 'https://github.com/octo/hello/issues/1'), false);
  assert.equal(isTicketKey('github-issue', 'SHOP-1'), false);
  assert.equal(isTicketKey('github-issue', 5), false);
  assert.equal(normaliseKey('jira-key', ' shop-1 '), 'SHOP-1');
  assert.equal(normaliseKey('jira-key', 'octo/hello#1'), null);
  assert.equal(normaliseKey('github-issue', 'https://github.com/Octo/Hello/issues/1'), 'Octo/Hello#1');
  assert.equal(normaliseKey('github-issue', 'Octo/Hello#1'), 'Octo/Hello#1');
  assert.equal(normaliseKey('github-issue', 'SHOP-1'), null);
  assert.equal(projectOfKey('jira-key', 'SHOP-124'), 'SHOP');
  assert.equal(projectOfKey('github-issue', 'octo/hello#12'), 'octo/hello');
});

test('refOfCaps takes a known ticketRef and otherwise a Jira key', () => {
  assert.deepEqual([...REF_KINDS], ['jira-key', 'github-issue']);
  assert.equal(refOfCaps({ ticketRef: 'github-issue' }), 'github-issue');
  assert.equal(refOfCaps({ ticketRef: 'azure' }), DEFAULT_REF);
  assert.equal(refOfCaps({}), DEFAULT_REF);
  assert.equal(refOfCaps(null), DEFAULT_REF);
});

test('stem has no separators; Jira keys are unchanged; two keys can share a stem', () => {
  assert.equal(keyFileStem('owner/repo#12'), 'owner-repo-12');
  assert.equal(keyFileStem('SHOP-124'), 'SHOP-124');
  assert.equal(keyFileStem('a\\b:c*d?e"f<g>h|i\u0001j'), 'a-b-c-d-e-f-g-h-i-j');
  assert.equal(keyFileStem('a-b/c#1'), keyFileStem('a/b-c#1'));
});
