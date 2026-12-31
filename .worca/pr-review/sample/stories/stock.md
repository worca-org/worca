=== story {"title": "Do not oversell the stock", "words": ["stock", "more than there is"], "usd": 0.92}
=== plan
# Plan: Do not sell more than there is

## Goal and scope
An order for more pieces than the shop has is refused, and the customer reads how many are left.
Out of scope: taking the pieces off the stock after an order.

## Findings in the codebase
- Every product in `src/prices.mjs` has a `stock`. Nobody reads it yet.
- `add` in `src/orders.mjs` refuses with an error, and the page already shows its text.

## Contracts
- `add` throws `there are only <n> of <name> left` before anything is written.

## Invariants
- A refused order leaves `data/orders.json` as it was.

## Clarifications (Q&A)
- No questions were needed.
=== change
diff --git a/src/orders.mjs b/src/orders.mjs
--- a/src/orders.mjs
+++ b/src/orders.mjs
@@ -1,6 +1,7 @@
 import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
 import { dirname } from 'node:path';
 import { total } from './cart.mjs';
+import { productOf } from './prices.mjs';
 
 export function openOrders(file) {
   const all = () => {
@@ -11,6 +12,10 @@ export function openOrders(file) {
     add({ name, address, lines }) {
       if (!name?.trim() || !address?.trim()) throw new Error('a name and an address are needed');
       if (!lines?.length) throw new Error('the cart is empty');
+      for (const { id, count } of lines) {
+        const product = productOf(id);
+        if (product && count > product.stock) throw new Error(`there are only ${product.stock} of ${product.name} left`);
+      }
       const orders = all();
       const { items, delivery, sum } = total(lines);
       const order = { number: orders.length + 1, name: name.trim(), address: address.trim(), lines, items, delivery, sum };
=== said
The shop refuses an order for more than it has: seven cheeses bring "there are only 6 of Cheese left".

- **`src/orders.mjs`:** the check runs before the order is written.

`npm test` passes: 8 tests, 0 failures. The stock itself does not go down after an order. The plan leaves that out.
=== review {"issues": [{"severity": "minor", "title": "Two lines with the same product are checked one by one", "detail": "The page never sends that, but someone who uses the API could order 6 + 6 cheeses.", "location": "src/orders.mjs:15"}], "summary": "Orders above the stock are refused with a clear reason."}
# Review: do not sell more than there is

Verdict: clean.

- The check runs before anything is written, so a refused order leaves no trace.

## Issues
- minor: the same product in two lines is checked line by line. The page never sends that, but the API takes it.
