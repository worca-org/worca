import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitPatchSections, parseFileSection, patchIndex, sectionKey } from '../src/shared/diff-view.mjs';
import { checkRows } from './helpers/rows.mjs';

test('section path resolution per shape: new/deleted, rename, binary, mode-only', async () => {
  await checkRows([
    { name: 'new + deleted files resolve path from the surviving side', run: () => {
      const txt = `diff --git a/gone.txt b/gone.txt
deleted file mode 100644
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/fresh.txt b/fresh.txt
new file mode 100644
--- /dev/null
+++ b/fresh.txt
@@ -0,0 +1 @@
+hi
`;
      const s = splitPatchSections(txt);
      assert.equal(s[0].path, 'gone.txt');
      assert.equal(s[1].path, 'fresh.txt');
    } },
    { name: 'rename keeps both paths', run: () => {
      const txt = `diff --git a/old-name.js b/new-name.js
similarity index 90%
rename from old-name.js
rename to new-name.js
--- a/old-name.js
+++ b/new-name.js
@@ -1 +1 @@
-x
+y
`;
      const [f] = splitPatchSections(txt);
      assert.equal(f.path, 'new-name.js');
      assert.equal(f.oldPath, 'old-name.js');
    } },
    { name: 'binary section is flagged, has no hunks, and STILL resolves a path', run: () => {
      const txt = `diff --git a/img.png b/img.png
index 111..222 100644
Binary files a/img.png and b/img.png differ
`;
      const [s] = splitPatchSections(txt);
      assert.equal(s.path, 'img.png', 'path falls back to the "diff --git" header');
      assert.ok(patchIndex([s]).get(sectionKey(null, 'img.png')), 'and is therefore indexable');
      const f = parseFileSection(s.raw);
      assert.equal(f.binary, true);
      assert.equal(f.hunks.length, 0);
    } },
    { name: 'mode-only section (no ---/+++ at all) still resolves a path', run: () => {
      const txt = `diff --git a/run.sh b/run.sh
old mode 100644
new mode 100755
`;
      const [s] = splitPatchSections(txt);
      assert.equal(s.path, 'run.sh');
      assert.equal(parseFileSection(s.raw).hunks.length, 0);
    } },
  ]);
});
