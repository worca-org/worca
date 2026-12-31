=== story {"title": "Add the voucher WELCOME10", "words": ["voucher", "welcome10", "discount code"], "usd": 2.18}
=== brief
Add one voucher code, WELCOME10, that takes ten percent off the items of a cart.

Rules (docs/prices.md): the discount comes off the items only, never the delivery (DELIVERY = 3.9 in src/cart.mjs). A sum is rounded once, at the end, to whole cents, half a cent up. So compute the discount unrounded and round only the final figures; do not round the discount first. An empty cart stays { items: 0, delivery: 0, sum: 0 } whatever the code. The sum must never go below the delivery.

Starting points (leads from reading the code; verify them):
- src/cart.mjs: `total(lines)` returns `{ items, delivery, sum }` with `sum = cents(items + DELIVERY)`. Give it an optional code argument and add a `discount` field; `items`, `delivery` and `sum` keep their meaning (items = before the discount, sum = items - discount + delivery). The README already says this file adds "items, discount, delivery".
- src/prices.mjs is "the only place with prices": keep the voucher table (WELCOME10 -> 10 percent) there or beside it, so more codes can be added later.
- src/server.mjs: `POST /api/total` and `POST /api/orders` should read an optional `code` from the body and pass it on. An unknown code should be refused with the existing 400 error path (error text in JSON), not silently ignored. Treat the code case-insensitively and ignore surrounding spaces; an empty code means no voucher.
- src/orders.mjs: `add({ name, address, lines })` saves `...total(lines)`; it should take the code too, so the saved order records the code and the discount.
- public/index.html and public/app.js: add a voucher input next to the cart; `show()` sends it with `/api/total` and the order submit sends it too. The summary line (`Items ... €, delivery ... €, together ... €`) should show the discount when there is one, and show the error text for a bad code instead of breaking.

Out of scope: other vouchers, expiry, use limits, fixed-amount vouchers. Update README/docs/prices.md only if a line there becomes wrong.
=== question {"question": "Does the voucher count before or after the check for free delivery?", "why": "A cart of 52 € falls to 46.80 € with the voucher. One answer keeps the free delivery, the other takes it away.", "options": ["Before: 52 € of items keeps the free delivery", "After: the delivery costs 3.90 € again"], "swaps": [null, ["const free = items >= FREE_DELIVERY_FROM;", "const free = items * (1 - share) >= FREE_DELIVERY_FROM;"]]}

=== plan
# Plan: Add the voucher WELCOME10

## Goal and scope
WELCOME10 takes ten percent off the items. The delivery stays as it is.
Out of scope: more vouchers, an end date, a limit on how often one is used.

## Findings in the codebase
- `total(lines)` in `src/cart.mjs` is the only place that adds up. The page and the orders both use it.
- `docs/prices.md`: a sum is rounded once, at the end.

## Decisions
1. The vouchers stand in `src/prices.mjs`, the only place with prices.
2. Big and small letters are the same, and spaces around the code do not count.
3. A code nobody knows is refused with the reason. It is not ignored.

## Contracts
- `src/prices.mjs`: `VOUCHERS = { WELCOME10: 0.1 }`.
- `src/cart.mjs`: `total(lines, code)` also gives `discount`, only when there is one.
- `src/server.mjs`: `/api/total` and `/api/orders` read `code`.
- `src/orders.mjs`: an order keeps the code and the discount.
- `public/`: a field for the voucher, and the discount in the sum.

## Invariants
- Without a code every sum is the same as today.
- The discount never touches the delivery.
=== change
diff --git a/docs/prices.md b/docs/prices.md
--- a/docs/prices.md
+++ b/docs/prices.md
@@ -2,5 +2,6 @@
 
 - Prices are in euros, with the tax.
 - A sum is rounded once, at the end, to whole cents. Half a cent goes up.
+- The voucher WELCOME10 takes ten percent off the items.
 - A discount comes off the items, never off the delivery.
 - Delivery is 3.90 €; it is free when the items come to 50.00 € or more. Missing amount = 50 − items.
diff --git a/public/app.js b/public/app.js
--- a/public/app.js
+++ b/public/app.js
@@ -20,10 +20,11 @@ async function show() {
     const { name } = products.find((p) => p.id === id);
     return row(`${count} × ${name}`, 'Remove', () => { cart.delete(id); show(); });
   }));
-  const { items, delivery, sum, missing } = await post('/api/total', { lines: lines() });
+  const { items, delivery, sum, missing, discount, error } = await post('/api/total', { lines: lines(), code: byId('code').value });
+  if (error) { byId('sum').textContent = `That did not work: ${error}`; return; }
   const shipping = delivery === 0 ? 'delivery free' : `delivery ${delivery} €`;
   const hint = missing > 0 ? ` Add ${missing} € more for free delivery.` : '';
-  byId('sum').textContent = cart.size ? `Items ${items} €, ${shipping}, together ${sum} €.${hint}` : 'Nothing in it yet.';
+  byId('sum').textContent = cart.size ? `Items ${items} €, ${discount ? `voucher −${discount} €, ` : ''}${shipping}, together ${sum} €.${hint}` : 'Nothing in it yet.';
 }
 
 function list() {
@@ -35,10 +36,11 @@ function list() {
 
 byId('search').addEventListener('input', list);
 list();
+byId('code').addEventListener('change', show);
 byId('order').addEventListener('submit', async (e) => {
   e.preventDefault();
   const { name, address } = Object.fromEntries(new FormData(e.target));
-  const order = await post('/api/orders', { name, address, lines: lines() });
+  const order = await post('/api/orders', { name, address, lines: lines(), code: byId('code').value });
   byId('answer').textContent = order.error ? `That did not work: ${order.error}` : `Thank you. Your order has the number ${order.number}.`;
   if (!order.error) { cart.clear(); show(); }
 });
diff --git a/public/index.html b/public/index.html
--- a/public/index.html
+++ b/public/index.html
@@ -12,6 +12,7 @@
   <section aria-label="Cart">
     <h2>Cart</h2>
     <ul id="cart"></ul>
+    <input id="code" placeholder="Voucher" aria-label="Voucher">
     <p id="sum"></p>
     <form id="order">
       <input name="name" placeholder="Name" required>
diff --git a/src/cart.mjs b/src/cart.mjs
--- a/src/cart.mjs
+++ b/src/cart.mjs
@@ -1,5 +1,5 @@
 import { cents } from './money.mjs';
-import { productOf } from './prices.mjs';
+import { VOUCHERS, productOf } from './prices.mjs';
 
 export const DELIVERY = 3.9;
 export const FREE_DELIVERY_FROM = 50;
@@ -12,10 +12,19 @@ export function itemsTotal(lines) {
   }, 0);
 }
 
-export function total(lines) {
+function shareOf(code) {
+  const name = String(code ?? '').trim().toUpperCase();
+  if (!name) return 0;
+  if (!Object.hasOwn(VOUCHERS, name)) throw new Error(`there is no voucher "${name}"`);
+  return VOUCHERS[name];
+}
+
+export function total(lines, code) {
+  const share = shareOf(code);
   if (!lines.length) return { items: 0, delivery: 0, sum: 0, missing: 0 };
   const items = cents(itemsTotal(lines));
+  const discount = cents(items * share);
   const free = items >= FREE_DELIVERY_FROM;
   const delivery = free ? 0 : DELIVERY;
-  return { items, delivery, sum: cents(items + delivery), missing: free ? 0 : cents(FREE_DELIVERY_FROM - items) };
+  return { items, delivery, sum: cents(items - discount + delivery), missing: free ? 0 : cents(FREE_DELIVERY_FROM - items), ...(discount ? { discount } : {}) };
 }
diff --git a/src/orders.mjs b/src/orders.mjs
--- a/src/orders.mjs
+++ b/src/orders.mjs
@@ -8,12 +8,12 @@ export function openOrders(file) {
   };
   return {
     all,
-    add({ name, address, lines }) {
+    add({ name, address, lines, code }) {
       if (!name?.trim() || !address?.trim()) throw new Error('a name and an address are needed');
       if (!lines?.length) throw new Error('the cart is empty');
       const orders = all();
-      const { items, delivery, sum } = total(lines);
-      const order = { number: orders.length + 1, name: name.trim(), address: address.trim(), lines, items, delivery, sum };
+      const { items, delivery, sum, discount } = total(lines, code);
+      const order = { number: orders.length + 1, name: name.trim(), address: address.trim(), lines, items, delivery, sum, ...(discount ? { discount, code: code.trim().toUpperCase() } : {}) };
       mkdirSync(dirname(file), { recursive: true });
       writeFileSync(file, JSON.stringify([...orders, order], null, 2));
       return order;
diff --git a/src/prices.mjs b/src/prices.mjs
--- a/src/prices.mjs
+++ b/src/prices.mjs
@@ -6,4 +6,6 @@ export const PRODUCTS = [
   { id: 'milk', name: 'Milk', price: 1.2, stock: 40 },
 ];
 
+export const VOUCHERS = { WELCOME10: 0.1 };
+
 export const productOf = (id) => PRODUCTS.find((p) => p.id === id) ?? null;
diff --git a/src/server.mjs b/src/server.mjs
--- a/src/server.mjs
+++ b/src/server.mjs
@@ -27,7 +27,10 @@ export function shop({ orders = openOrders(join(import.meta.dirname, '..', 'data
         res.writeHead(200, { 'content-type': `${type}; charset=utf-8` });
         res.end(readFileSync(join(publicDir, name)));
       } else if (req.url === '/api/products') send(200, PRODUCTS);
-      else if (req.url === '/api/total' && req.method === 'POST') send(200, total((await bodyOf(req)).lines));
+      else if (req.url === '/api/total' && req.method === 'POST') {
+        const { lines, code } = await bodyOf(req);
+        send(200, total(lines, code));
+      }
       else if (req.url === '/api/orders' && req.method === 'POST') send(201, orders.add(await bodyOf(req)));
       else send(404, { error: 'not found' });
     } catch (e) { send(400, { error: e.message }); }
=== said
The voucher works: with WELCOME10 the page takes ten percent off the items and shows the discount. A code nobody knows brings "there is no voucher".

- **`src/cart.mjs`:** `total` takes a code and gives the discount.
- **`src/orders.mjs`:** an order keeps the code and what it took off.
- **`public/`:** a field for the voucher below the cart.

`npm test` passes: 8 tests, 0 failures.
=== review {"issues": [{"severity": "major", "title": "The discount is rounded before the sum", "detail": "docs/prices.md: a sum is rounded once, at the end. One butter (2.95 €) with WELCOME10 comes to 6.55 €. Rounded once it is 6.56 €.", "location": "src/cart.mjs:26"}], "summary": "The voucher works on the page and in the orders, but some sums are one cent too low."}
# Review: the voucher WELCOME10

Verdict: one major issue.

- Without a code nothing changes: the old tests pass as they are.
- The page and the order use the same `total`, so both show the same discount.

## Issues
- **major:** the discount is rounded before the sum. `docs/prices.md` says a sum is rounded once, at the end. One butter (2.95) with WELCOME10 comes to 6.55, but 2.655 + 3.90 is 6.56 after rounding once.
=== fix
diff --git a/src/cart.mjs b/src/cart.mjs
--- a/src/cart.mjs
+++ b/src/cart.mjs
@@ -23,8 +23,8 @@ export function total(lines, code) {
   const share = shareOf(code);
   if (!lines.length) return { items: 0, delivery: 0, sum: 0, missing: 0 };
   const items = cents(itemsTotal(lines));
-  const discount = cents(items * share);
+  const off = itemsTotal(lines) * share;
   const free = items >= FREE_DELIVERY_FROM;
   const delivery = free ? 0 : DELIVERY;
-  return { items, delivery, sum: cents(items - discount + delivery), missing: free ? 0 : cents(FREE_DELIVERY_FROM - items), ...(discount ? { discount } : {}) };
+  return { items, delivery, sum: cents(itemsTotal(lines) - off + delivery), missing: free ? 0 : cents(FREE_DELIVERY_FROM - items), ...(off ? { discount: cents(off) } : {}) };
 }
=== fixed
The sum is rounded once now. One butter with WELCOME10 comes to 6.56 €, and the discount is rounded only where it is shown.

`npm test` passes: 8 tests, 0 failures.
=== review {"issues": [], "summary": "The sum is rounded once, and nothing new came up."}
# Review: the voucher WELCOME10, second round

Verdict: clean.

- One butter with WELCOME10: 6.56 €, as `docs/prices.md` asks for.
- Three butters: 11.87 €.
- `npm test`: 8 of 8 pass.
