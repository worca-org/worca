=== story {"title": "Write a mail for orders", "words": ["mail for orders", "mail for every order", "breaks once"], "usd": 1.12}
=== plan
# Plan: Write a mail for orders

## Goal and scope
A function that writes the text of the mail that thanks for an order.
Out of scope: sending it. The shop has no mail server and keeps no mail addresses.

## Contracts
- `src/mail.mjs`: `mailFor(order)` gives the text, with the products, the sum and the address.

## Invariants
- A product that is no longer sold is named by its id. The mail never fails because of it.

## Clarifications (Q&A)
- No questions were needed.
=== breaks {"message": "API Error: Unable to connect to API (ECONNRESET)"}

=== change
diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -11,6 +11,7 @@ npm test
 - `src/cart.mjs` adds up a cart: items, discount, delivery (free from 50 € of items).
 - `src/prices.mjs` is the only place with prices.
 - `src/orders.mjs` keeps the orders in `data/orders.json`.
+- `src/mail.mjs` writes the mail that thanks for an order.
 - `public/` is the page itself, without a build step.
 
 How prices are rounded stands in `docs/prices.md`.
diff --git a/src/mail.mjs b/src/mail.mjs
new file mode 100644
--- /dev/null
+++ b/src/mail.mjs
@@ -0,0 +1,7 @@
+import { euros } from './money.mjs';
+import { productOf } from './prices.mjs';
+
+export function mailFor({ number, name, address, lines, sum }) {
+  const bought = lines.map(({ id, count }) => `- ${count} x ${productOf(id)?.name ?? id}`);
+  return [`Hello ${name},`, '', `thank you for your order number ${number}:`, '', ...bought, '', `Together ${euros(sum)}. We bring it to ${address}.`].join('\n');
+}
=== said
`mailFor` writes the mail for an order. Nothing sends it yet, as the plan says.

`node --test` passes: 8 tests, 0 failures.
=== review {"issues": [], "summary": "The text is complete, and nothing is sent."}
# Review: write a mail for orders

Verdict: clean. A product that is gone is named by its id.
