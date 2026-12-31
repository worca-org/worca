=== story {"title": "Give every note a colour", "words": ["note a colour"], "usd": 0.96}
=== plan
# Plan: Give every note a colour

## Contracts
- `src/notes.mjs`: `COLOURS`, and `add(text, colour = 'yellow')`. Another colour is refused.

## Invariants
- `add(text)` without a colour works as before.

## Clarifications (Q&A)
- No questions were needed.
=== change
diff --git a/src/notes.mjs b/src/notes.mjs
--- a/src/notes.mjs
+++ b/src/notes.mjs
@@ -1,9 +1,12 @@
+export const COLOURS = ['yellow', 'green', 'blue', 'red'];
+
 export function openNotes(notes = []) {
   return {
     all: () => [...notes],
-    add(text) {
+    add(text, colour = 'yellow') {
       if (!text?.trim()) throw new Error('a note needs a text');
-      notes.push({ number: notes.length + 1, text: text.trim() });
+      if (!COLOURS.includes(colour)) throw new Error(`there is no colour "${colour}"`);
+      notes.push({ number: notes.length + 1, text: text.trim(), colour });
       return notes.at(-1);
     },
     find: (word) => notes.filter((n) => n.text.toLowerCase().includes(word.toLowerCase())),
=== said
A note can be yellow, green, blue or red. Without a colour it is yellow, and another colour is refused.

`npm test` passes: 2 tests, 0 failures.
=== review {"issues": [{"severity": "suggestion", "title": "Older notes have no colour", "detail": "Whoever shows them has to know that.", "location": "src/notes.mjs:11"}], "summary": "New notes have a colour, and a wrong one is refused."}
# Review: give every note a colour

Verdict: clean.

## Issues
- suggestion: notes from before have no colour. Whoever shows them has to know that.
