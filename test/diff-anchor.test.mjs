import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveAnchor, hunkContext, patchMembers } from '../src/core/diff-anchor.mjs';
import { checkRows } from './helpers/rows.mjs';

const SIMPLE = `diff --git a/src/a.js b/src/a.js
--- a/src/a.js
+++ b/src/a.js
@@ -1,3 +1,4 @@
 keep
-old
+new
+added
 line3
`;

const WS = `# proj-a-00000001
diff --git a/a.js b/a.js
--- a/a.js
+++ b/a.js
@@ -1 +1 @@
-one
+alpha

# proj-b-00000002
diff --git a/a.js b/a.js
--- a/a.js
+++ b/a.js
@@ -0,0 +1 @@
+beta
`;

const WS_SPLIT = `# proj-a-00000001
diff --git a/a.js b/a.js
--- a/a.js
+++ b/a.js
@@ -1 +1 @@
-one
+alpha

# proj-b-00000002
diff --git a/b.js b/b.js
--- a/b.js
+++ b/b.js
@@ -0,0 +1 @@
+beta
`;

test('workspace patches: patchMembers lists markers; resolveAnchor requires a known member and names the holders of a path', async () => {
  await checkRows([
    { name: 'patchMembers: markers only, in order, deduped', run: () => {
      assert.deepEqual(patchMembers(SIMPLE), []);
      assert.deepEqual(patchMembers(WS), ['proj-a-00000001', 'proj-b-00000002']);
    } },
    { name: 'resolveAnchor: a workspace patch REQUIRES the member and never infers it', run: () => {
      assert.throws(() => resolveAnchor(WS, { path: 'a.js', side: 'new', line: 1 }),
        /workspace run.*proj-a-00000001, proj-b-00000002/);
      assert.throws(() => resolveAnchor(WS, { path: 'a.js', side: 'new', line: 1, project: 'ghost-00000003' }),
        /unknown member project/);
      assert.equal(resolveAnchor(WS, { path: 'a.js', side: 'new', line: 1, project: 'proj-a-00000001' }).lineText, 'alpha');
      assert.equal(resolveAnchor(WS, { path: 'a.js', side: 'new', line: 1, project: 'proj-b-00000002' }).lineText, 'beta');
    } },
    { name: 'resolveAnchor: a member that does not hold the path names the ones that do', run: () => {
      assert.equal(resolveAnchor(WS_SPLIT, { path: 'b.js', side: 'new', line: 1, project: 'proj-b-00000002' }).lineText,
        'beta', 'precondition: member b really holds b.js and NOT a.js');
      assert.throws(() => resolveAnchor(WS_SPLIT, { path: 'a.js', side: 'new', line: 1, project: 'proj-b-00000002' }),
        /is in: proj-a-00000001/);
    } },
  ]);
});

test('resolveAnchor: add/ctx anchor on the new side, del on the old side', () => {
  assert.deepEqual(resolveAnchor(SIMPLE, { path: 'src/a.js', side: 'new', line: 2 }),
    { project: null, path: 'src/a.js', oldPath: 'src/a.js', side: 'new', line: 2, lineText: 'new' });
  assert.equal(resolveAnchor(SIMPLE, { path: 'src/a.js', side: 'new', line: 3 }).lineText, 'added');
  assert.equal(resolveAnchor(SIMPLE, { path: 'src/a.js', side: 'old', line: 2 }).lineText, 'old', 'the deleted row');
  assert.equal(resolveAnchor(SIMPLE, { path: 'src/a.js', side: 'old', line: 1 }).lineText, 'keep', 'a ctx row has both sides');
  assert.equal(resolveAnchor(SIMPLE, { path: 'src/a.js', side: 'new', line: 1 }).lineText, 'keep');
  assert.equal(resolveAnchor(SIMPLE, { path: 'src/a.js', side: 'new', line: 4 }).lineText, 'line3',
    'the trailing ctx row is newNo 4 (old 3) — the +1 the hunk header promises');
});

test('resolveAnchor: every refusal (bad path/side/line, binary section, fractional line) is an AnchorError with an actionable message', async () => {
  await checkRows([
    { name: 'resolveAnchor: every refusal is an AnchorError with an actionable message', run: () => {
      const bad = (input, re) => assert.throws(() => resolveAnchor(SIMPLE, input), (e) => {
        assert.equal(e.name, 'AnchorError');
        assert.match(e.message, re);
        return true;
      }, JSON.stringify(input));
      bad({ path: 'nope.js', side: 'new', line: 1 }, /not a file of this run's diff/);
      bad({ path: 'src/a.js', side: 'sideways', line: 1 }, /side must be/);
      bad({ path: 'src/a.js', side: 'new', line: 0 }, /positive integer/);
      bad({ path: 'src/a.js', side: 'new', line: 99 }, /no new-side line 99/);
      bad({ path: 'src/a.js', side: 'old', line: 4 }, /no old-side line 4/);
      bad({ path: '', side: 'new', line: 1 }, /path is required/);
      bad({ path: 'src/a.js', side: 'new', line: 1, project: 'proj-a-00000001' }, /single project/);
    } },
    { name: 'resolveAnchor: binary and hunk-less sections are refused', run: () => {
      const bin = 'diff --git a/x.png b/x.png\nBinary files a/x.png and b/x.png differ\n';
      assert.throws(() => resolveAnchor(bin, { path: 'x.png', side: 'new', line: 1 }), /no textual diff/);
    } },
    { name: 'resolveAnchor: a fractional line is refused, not silently truncated', run: () => {
      for (const line of [3.9, '3.9', 2.5, 1.0000001]) {
        assert.throws(() => resolveAnchor(SIMPLE, { path: 'src/a.js', side: 'new', line }),
          /line must be a positive integer/, JSON.stringify(line));
      }
      assert.equal(resolveAnchor(SIMPLE, { path: 'src/a.js', side: 'new', line: '2' }).lineText, 'new');
      assert.equal(resolveAnchor(SIMPLE, { path: 'src/a.js', side: 'new', line: 2.0 }).lineText, 'new');
    } },
  ]);
});

test('resolveAnchor: a protected path is refused on BOTH rename sides', () => {
  const renamed = `diff --git a/config/.env b/config/env.sample
similarity index 90%
rename from config/.env
rename to config/env.sample
--- a/config/.env
+++ b/config/env.sample
@@ -1 +1 @@
-SECRET=1
+SECRET=changeme
`;
  assert.throws(() => resolveAnchor(renamed, { path: 'config/env.sample', side: 'new', line: 1 }),
    /protected path/, 'blocked on the OLD name even though the new name is innocent');
});

test('resolveAnchor: past the 500k parse cap early rows resolve and a tail row is refused naming the CAP; inside the cap the plain message stays', async () => {
  const filler = Array.from({ length: 60_000 }, (_, i) => ` line ${i} ${'x'.repeat(10)}`).join('\n');
  const big = `diff --git a/big.txt b/big.txt\n--- a/big.txt\n+++ b/big.txt\n@@ -1,60000 +1,60000 @@\n${filler}\n`;
  assert.ok(big.length > 500_000, 'fixture really is over the cap');
  await checkRows([
    { name: 'resolveAnchor: a row past the 500k parse cap fails exactly as it fails to render', run: () => {
      assert.doesNotThrow(() => resolveAnchor(big, { path: 'big.txt', side: 'new', line: 1 }));
      assert.throws(() => resolveAnchor(big, { path: 'big.txt', side: 'new', line: 59_999 }), /no new-side line/);
    } },
    { name: 'resolveAnchor: past the parse cap the refusal says CAP, not "no such line"', run: () => {
      assert.throws(() => resolveAnchor(big, { path: 'big.txt', side: 'new', line: 59_999 }), (e) => {
        assert.match(e.message, /first 500000 characters/, 'names the cap that actually stopped the read');
        assert.match(e.message, /get_run_diff can page to it/, 'and says the row may still be readable there');
        return true;
      });
      const short = `diff --git a/s.txt b/s.txt\n--- a/s.txt\n+++ b/s.txt\n@@ -1,1 +1,1 @@\n-a\n+b\n`;
      assert.throws(() => resolveAnchor(short, { path: 's.txt', side: 'new', line: 9 }),
        (e) => { assert.match(e.message, /has no new-side line 9 in this run's diff$/); return true; });
    } },
  ]);
});

const QUOTED_RENAME = `diff --git "a/old\\tsecret.pem" b/plain.txt
similarity index 63%
rename from "old\\tsecret.pem"
rename to plain.txt
index 1781c2d..e9005ee 100644
--- "a/old\\tsecret.pem"
+++ b/plain.txt
@@ -1,3 +1,3 @@
 AAA
 SECRET=hunter2
-CCC
+CCC-edited
`;

const QUOTED_BOTH = `diff --git "a/tab\\tname.pem" "b/tab\\tname.pem"
index 04ec35a..d455f7f 100644
--- "a/tab\\tname.pem"
+++ "b/tab\\tname.pem"
@@ -1,3 +1,3 @@
 x
-y
+yy
 z
`;

test('resolveAnchor: a C-quoted path is refused — the floor cannot read it, so it fails CLOSED', () => {
  assert.throws(() => resolveAnchor(QUOTED_RENAME, { path: 'plain.txt', side: 'old', line: 2 }),
    (e) => {
      assert.equal(e.name, 'AnchorError');
      assert.match(e.message, /git-quoted name/);
      assert.doesNotMatch(e.message, /hunter2/, 'the refusal never echoes the row it refused');
      return true;
    });
  assert.throws(() => resolveAnchor(QUOTED_RENAME, { path: 'plain.txt', side: 'new', line: 3 }), /git-quoted name/);
  assert.throws(() => resolveAnchor(QUOTED_BOTH, { path: '"b/tab\\tname.pem"', side: 'new', line: 2 }), /git-quoted name/);
  assert.throws(() => resolveAnchor(QUOTED_BOTH, { path: 'tab\tname.pem', side: 'new', line: 2 }),
    /is not a file of this run's diff/);
});

test('hunkContext: `radius` rows either side, clipped at the hunk edges, with side markers', () => {
  assert.deepEqual(hunkContext(SIMPLE, { path: 'src/a.js', side: 'new', line: 2 }, 1),
    ['-old', '+new', '+added']);
  assert.deepEqual(hunkContext(SIMPLE, { path: 'src/a.js', side: 'new', line: 3 }, 3),
    [' keep', '-old', '+new', '+added', ' line3']);
  assert.deepEqual(hunkContext('not a patch', { path: 'x', side: 'new', line: 1 }), []);
  assert.deepEqual(hunkContext(SIMPLE, { path: 'src/a.js', side: 'new', line: 99 }, 3), [],
    'an unresolvable anchor yields no context, never a guess');
});

test('resolveAnchor: the "holders" hint never names a member whose section is guarded', () => {
  const ws = `# alpha-00000001
diff --git a/.env b/.env
--- a/.env
+++ b/.env
@@ -1 +1 @@
-TOKEN=old
+TOKEN=new

# beta-00000002
diff --git a/b.js b/b.js
--- a/b.js
+++ b/b.js
@@ -0,0 +1 @@
+beta
`;
  assert.throws(() => resolveAnchor(ws, { project: 'beta-00000002', path: '.env', side: 'new', line: 1 }), (e) => {
    assert.match(e.message, /is not a file of this run's diff/, 'no existence oracle for a file get_run_diff never lists');
    assert.doesNotMatch(e.message, /alpha-00000001/, 'and the owning member is not named either');
    return true;
  });
  assert.throws(() => resolveAnchor(ws, { project: 'alpha-00000001', path: 'b.js', side: 'new', line: 1 }),
    /is in: beta-00000002/);
});
