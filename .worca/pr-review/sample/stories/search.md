=== story {"title": "Find a product by name", "words": ["find a product", "search field"], "usd": 1.31}
=== plan
# Plan: Find a product by its name

## Goal and scope
A field above the products. While someone types, the list shows only the products whose name contains the word.

## Findings in the codebase
- `public/app.js` draws the products once, when the page opens. The products are already in the browser, so no new address on the server is needed.

## Decisions
1. The words are compared in small letters, without the spaces around them.
2. When nothing fits, the page says so. An empty list alone looks like an error.

## Contracts
- `public/index.html`: `<input id="search" type="search">` with a name for screen readers, and `<p id="none" hidden>`.
- `public/app.js`: `list()` draws the products that fit. It runs once at the start and again on every `input`.

## Invariants
- The cart does not change while someone searches.
- An empty field shows every product.

## Clarifications (Q&A)
- No questions were needed.
=== change
diff --git a/public/app.js b/public/app.js
--- a/public/app.js
+++ b/public/app.js
@@ -22,7 +22,15 @@ async function show() {
   byId('sum').textContent = cart.size ? `Items ${items} €, delivery ${delivery} €, together ${sum} €` : 'Nothing in it yet.';
 }
 
-byId('products').replaceChildren(...products.map((p) => row(`${p.name}, ${p.price} €`, 'Add', () => { cart.set(p.id, (cart.get(p.id) ?? 0) + 1); show(); })));
+function list() {
+  const word = byId('search').value.trim().toLowerCase();
+  const found = products.filter((p) => p.name.toLowerCase().includes(word));
+  byId('products').replaceChildren(...found.map((p) => row(`${p.name}, ${p.price} €`, 'Add', () => { cart.set(p.id, (cart.get(p.id) ?? 0) + 1); show(); })));
+  byId('none').hidden = found.length > 0;
+}
+
+byId('search').addEventListener('input', list);
+list();
 byId('order').addEventListener('submit', async (e) => {
   e.preventDefault();
   const { name, address } = Object.fromEntries(new FormData(e.target));
diff --git a/public/index.html b/public/index.html
--- a/public/index.html
+++ b/public/index.html
@@ -6,7 +6,9 @@
 <link rel="stylesheet" href="/style.css">
 <main>
   <h1>Sample shop</h1>
+  <input id="search" type="search" placeholder="Find a product" aria-label="Find a product">
   <ul id="products"></ul>
+  <p id="none" hidden>No product with this name.</p>
   <section aria-label="Cart">
     <h2>Cart</h2>
     <ul id="cart"></ul>
=== said
The products can be searched now. Typing "bu" leaves only butter, and an unknown word shows "No product with this name."

- **`public/index.html`:** the field stands above the list, with a name for screen readers.
- **`public/app.js`:** `list()` draws the products that fit. The cart is left alone.

`npm test` passes: 8 tests, 0 failures. The tests do not open the page.
=== review {"issues": [{"severity": "suggestion", "title": "The word stays in the field after a product was added", "detail": "It may be wanted: someone who looks for butter may add two.", "location": "public/app.js"}], "summary": "The search works on the names, leaves the cart alone and says when nothing fits."}
# Review: find a product by its name

Verdict: clean. No blocking issues.

- The list is drawn in one place only, `list()`.
- The cart keeps its content while someone searches, because `list()` does not touch it.
- `npm test`: 8 of 8 pass.

## Issues
- suggestion: the word stays in the field after a product was added. That may be wanted.
