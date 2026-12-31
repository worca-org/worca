=== story {"title": "Sell pears", "words": ["sell pears"], "usd": 0.41}
=== plan
# Plan: Sell pears

## Contracts
- `src/prices.mjs`: `pear`, 0.65 a piece, 80 in stock. The page shows it without another change.

## Clarifications (Q&A)
- No questions were needed.
=== change
diff --git a/src/prices.mjs b/src/prices.mjs
--- a/src/prices.mjs
+++ b/src/prices.mjs
@@ -4,6 +4,7 @@ export const PRODUCTS = [
   { id: 'butter', name: 'Butter', price: 2.95, stock: 9 },
   { id: 'cheese', name: 'Cheese', price: 4.2, stock: 6 },
   { id: 'milk', name: 'Milk', price: 1.2, stock: 40 },
+  { id: 'pear', name: 'Pear', price: 0.65, stock: 80 },
 ];
 
 export const productOf = (id) => PRODUCTS.find((p) => p.id === id) ?? null;
=== said
The shop sells pears now, 0.65 a piece. `npm test` passes: 8 tests, 0 failures.
=== review {"issues": [], "summary": "One new line in the list of products."}
# Review: sell pears

Verdict: clean. One line, and the id is not used twice.
