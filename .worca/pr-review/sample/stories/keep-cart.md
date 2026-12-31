=== story {"title": "Keep the cart", "words": ["keep the cart", "cart after a reload"], "usd": 2.76}
=== plan
# Plan: Keep the cart after a reload

## Goal and scope
Someone who reloads the page, or comes back the next day, finds the same cart.

## Findings in the codebase
- `public/app.js` keeps the cart in a `Map` of product and count. `show()` runs after every change.

## Decisions
1. The browser keeps the cart (`localStorage`). The server knows nothing about it until an order is sent.
2. `show()` writes it, so no place that changes the cart can forget to.

## Contracts
- The key is `cart`, the value the list of pairs `[id, count]` as JSON.

## Invariants
- An order empties the kept cart too.

## Clarifications (Q&A)
- No questions were needed.
=== change
diff --git a/public/app.js b/public/app.js
--- a/public/app.js
+++ b/public/app.js
@@ -1,7 +1,7 @@
 const byId = (id) => document.getElementById(id);
 const post = (path, body) => fetch(path, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
 const products = await fetch('/api/products').then((r) => r.json());
-const cart = new Map();
+const cart = new Map(JSON.parse(localStorage.getItem('cart') ?? '[]'));
 
 const lines = () => [...cart].map(([id, count]) => ({ id, count }));
 const row = (text, button, press) => {
@@ -14,6 +14,7 @@ const row = (text, button, press) => {
 };
 
 async function show() {
+  localStorage.setItem('cart', JSON.stringify([...cart]));
   byId('cart').replaceChildren(...lines().map(({ id, count }) => {
     const { name } = products.find((p) => p.id === id);
     return row(`${count} × ${name}`, 'Remove', () => { cart.delete(id); show(); });
=== said
The cart is still there after a reload. `show()` keeps it on every change, and the page reads it when it opens.

`npm test` passes: 8 tests, 0 failures.
=== review {"issues": [{"severity": "major", "title": "A kept product that is no longer sold stops the page", "detail": "The cart is read as it was kept. When a product is gone from src/prices.mjs, products.find() finds nothing in show(), and reading its name throws. The page then shows no cart at all, on every visit.", "location": "public/app.js:4"}], "summary": "Keeping the cart works, but a product that is no longer sold stops the page."}
# Review: keep the cart after a reload

Verdict: one major issue.

- `show()` is the right place to write: every change of the cart goes through it.
- An order empties the cart before `show()` runs, so the kept cart is empty too.

## Issues
- **major:** a kept product that the shop no longer sells stops the page. `products.find(…)` finds nothing, and `const { name } = undefined` throws before the cart is drawn.
=== fix
diff --git a/public/app.js b/public/app.js
--- a/public/app.js
+++ b/public/app.js
@@ -1,7 +1,8 @@
 const byId = (id) => document.getElementById(id);
 const post = (path, body) => fetch(path, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
 const products = await fetch('/api/products').then((r) => r.json());
-const cart = new Map(JSON.parse(localStorage.getItem('cart') ?? '[]'));
+const kept = JSON.parse(localStorage.getItem('cart') ?? '[]');
+const cart = new Map(kept.filter(([id]) => products.some((p) => p.id === id)));
 
 const lines = () => [...cart].map(([id, count]) => ({ id, count }));
 const row = (text, button, press) => {
=== fixed
Products the shop no longer sells are left out when the page reads the kept cart, so the rest of the cart is still shown.

`npm test` passes: 8 tests, 0 failures.
=== review {"issues": [], "summary": "The issue of the first round is fixed, and nothing new came up."}
# Review: keep the cart after a reload, second round

Verdict: clean. The major issue of the first round is fixed: products that are gone are left out when the cart is read, before anything uses them.
