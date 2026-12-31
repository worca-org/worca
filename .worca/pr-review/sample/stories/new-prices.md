=== story {"title": "Use the new prices", "words": ["new prices"], "usd": 0.87}
=== plan
# Plan: Use the new prices

## Goal and scope
Bread costs 2.65 and milk 1.35 from the new year on.

## Contracts
- `src/prices.mjs`: the two new prices.
- `docs/prices.md`: one line that says since when.

## Clarifications (Q&A)
- No questions were needed.
=== change
diff --git a/docs/prices.md b/docs/prices.md
--- a/docs/prices.md
+++ b/docs/prices.md
@@ -1,6 +1,7 @@
 # Prices
 
 - Prices are in euros, with the tax.
+- Bread costs 2.65 and milk 1.35 since the new year.
 - A sum is rounded once, at the end, to whole cents. Half a cent goes up.
 - A discount comes off the items, never off the delivery.
 - Delivery is 3.90 €; it is free when the items come to 50.00 € or more. Missing amount = 50 − items.
diff --git a/src/prices.mjs b/src/prices.mjs
--- a/src/prices.mjs
+++ b/src/prices.mjs
@@ -1,9 +1,9 @@
 export const PRODUCTS = [
   { id: 'apple', name: 'Apple', price: 0.5, stock: 120 },
-  { id: 'bread', name: 'Bread', price: 2.4, stock: 18 },
+  { id: 'bread', name: 'Bread', price: 2.65, stock: 18 },
   { id: 'butter', name: 'Butter', price: 2.95, stock: 9 },
   { id: 'cheese', name: 'Cheese', price: 4.2, stock: 6 },
-  { id: 'milk', name: 'Milk', price: 1.2, stock: 40 },
+  { id: 'milk', name: 'Milk', price: 1.35, stock: 40 },
 ];
 
 export const productOf = (id) => PRODUCTS.find((p) => p.id === id) ?? null;
=== said
Bread costs 2.65 and milk 1.35 now, and `docs/prices.md` says since when.

I did not run the tests. Two of them have the old prices in their sums and may need a new number.
=== review {"issues": [{"severity": "critical", "title": "Two tests fail", "detail": "test/cart.test.mjs expects 6 and gets 6.65. test/orders.test.mjs expects 6.3 and gets 6.55. Both have the old price of bread in their sum.", "location": "test/cart.test.mjs:6"}], "summary": "The prices are right, but two tests still expect the old ones."}
# Review: use the new prices

Verdict: one critical issue.

## Issues
- **critical:** `npm test` fails. Two tests still expect the sums with the old prices.
=== fix
diff --git a/test/cart.test.mjs b/test/cart.test.mjs
--- a/test/cart.test.mjs
+++ b/test/cart.test.mjs
@@ -3,7 +3,7 @@ import { test } from 'node:test';
 import { total } from '../src/cart.mjs';
 
 test('adds up the items and the delivery', () => {
-  assert.deepEqual(total([{ id: 'bread', count: 2 }, { id: 'milk', count: 1 }]), { items: 6, delivery: 3.9, sum: 9.9, missing: 44 });
+  assert.deepEqual(total([{ id: 'bread', count: 2 }, { id: 'milk', count: 1 }]), { items: 6.65, delivery: 3.9, sum: 10.55, missing: 43.35 });
 });
 
 test('an empty cart costs nothing', () => {
diff --git a/test/orders.test.mjs b/test/orders.test.mjs
--- a/test/orders.test.mjs
+++ b/test/orders.test.mjs
@@ -15,7 +15,7 @@ test('gives every order the next number', () => {
 });
 
 test('keeps what was paid', () => {
-  assert.equal(fresh().add(order).sum, 6.3);
+  assert.equal(fresh().add(order).sum, 6.55);
 });
 
 test('refuses an order without an address', () => {
=== fixed
The two tests expect the sums with the new prices. `npm test` passes: 8 tests, 0 failures.
=== review {"issues": [], "summary": "The tests fit the new prices."}
# Review: use the new prices, second round

Verdict: clean. `npm test`: 8 of 8 pass.
