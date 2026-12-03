// test/github-source-issue-body.test.mjs — the one body contract for GitHub fingerprints and last lines: a hidden marker
// after the footer, and the pure helpers around it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MARKER_PREFIX, withMarker, stripMarker, markerOf, lastLineOf, bodyFingerprint }
  from '../plugins/github-source/connector/issue-body.mjs';

const sha = (s) => createHash('sha256').update(s).digest('hex');

test('withMarker places the marker comment after the text, trailing whitespace dropped', () => {
  assert.equal(MARKER_PREFIX, 'worca-export:');
  assert.equal(withMarker('Body\n\n', 'rexp_a'), 'Body\n\n<!-- worca-export:rexp_a -->\n');
});

test('T3.8 lastLineOf sees the footer, not the marker', () => {
  const body = withMarker('Text\n\nFrom Worca F-1 · exported 2026-12-10', 'rexp_a');
  assert.ok(lastLineOf(body).startsWith('From Worca F-1 ·'));
  assert.equal(lastLineOf(''), '');
});

test('T3.9 bodyFingerprint ignores the marker and matches the old plain hash', () => {
  const x = 'Hello\n\nFrom Worca F-1';
  assert.equal(bodyFingerprint(withMarker(x, 'rexp_a')), bodyFingerprint(x));
  assert.equal(bodyFingerprint('a\r\nb\r\n'), sha('a\nb'));
  assert.equal(bodyFingerprint(null), bodyFingerprint(''));
});

test('T3.10 markerOf finds a marker with text after it; stripMarker removes every marker wherever it sits', () => {
  const body = 'Top <!-- worca-export:one -->\nmid\n<!-- worca-export:two -->\nadded by a person\n';
  assert.equal(markerOf(body), 'one');
  assert.equal(markerOf('no marker'), null);
  assert.equal(markerOf(null), null);
  assert.ok(!stripMarker(body).includes('worca-export'));
  assert.equal(stripMarker('a\r\n<!-- worca-export:x -->\r\nb\r\n'), 'a\n\nb');
});
