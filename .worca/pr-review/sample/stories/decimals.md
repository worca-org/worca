=== story {"title": "Show prices with two decimals", "words": ["two decimals"], "usd": 0.74}
=== plan
# Plan: Show every price with two decimals

## Goal and scope
The page says "2.4 €". It should say "2.40 €", for the products and for the sums.

## Decisions
1. Only the page changes. The API keeps its numbers.

## Contracts
- `public/app.js`: `euros(n)` turns a number into a text, and every price on the page goes through it.

## Clarifications (Q&A)
- No questions were needed.
=== change
diff --git a/public/app.js b/public/app.js
--- a/public/app.js
+++ b/public/app.js
@@ -2,6 +2,7 @@ const byId = (id) => document.getElementById(id);
 const post = (path, body) => fetch(path, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
 const products = await fetch('/api/products').then((r) => r.json());
 const cart = new Map();
+const euros = (n) => `${n.toFixed(2)} €`;
 
 const lines = () => [...cart].map(([id, count]) => ({ id, count }));
 const row = (text, button, press) => {
@@ -19,10 +20,10 @@ async function show() {
     return row(`${count} × ${name}`, 'Remove', () => { cart.delete(id); show(); });
   }));
   const { items, delivery, sum } = await post('/api/total', { lines: lines() });
-  byId('sum').textContent = cart.size ? `Items ${items} €, delivery ${delivery} €, together ${sum} €` : 'Nothing in it yet.';
+  byId('sum').textContent = cart.size ? `Items ${euros(items)}, delivery ${euros(delivery)}, together ${euros(sum)}` : 'Nothing in it yet.';
 }
 
-byId('products').replaceChildren(...products.map((p) => row(`${p.name}, ${p.price} €`, 'Add', () => { cart.set(p.id, (cart.get(p.id) ?? 0) + 1); show(); })));
+byId('products').replaceChildren(...products.map((p) => row(`${p.name}, ${euros(p.price)}`, 'Add', () => { cart.set(p.id, (cart.get(p.id) ?? 0) + 1); show(); })));
 byId('order').addEventListener('submit', async (e) => {
   e.preventDefault();
   const { name, address } = Object.fromEntries(new FormData(e.target));
=== said
Every price on the page has two decimals now: "Bread, 2.40 €" and "Items 6.00 €, delivery 3.90 €, together 9.90 €".

`npm test` passes: 8 tests, 0 failures.
=== review {"issues": [{"severity": "minor", "title": "There are two functions called euros", "detail": "src/money.mjs has one that nobody uses. The page cannot load it, so this one is needed.", "location": "public/app.js:5"}], "summary": "Every price on the page has two decimals."}
# Review: show every price with two decimals

Verdict: clean.

- All four prices on the page go through `euros`.

## Issues
- minor: `src/money.mjs` has an `euros` of its own that nobody uses. The page cannot load it, because the server gives out `public/` only.
