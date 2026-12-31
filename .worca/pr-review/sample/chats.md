=== chat {"title": "Voucher codes", "days": 0.02, "by": "mira", "on": "sample-shop", "pinned": true, "looks": true}
=== asked
Where would a voucher code go in this shop, and what would it change in the sum?
=== answer
A voucher code would go into the cart total on the server, with a small input on the page. It would take money off the items and leave the delivery alone.

## Where it goes

- **`src/cart.mjs`** is the core of it. `total(lines)` currently returns `{ items, delivery, sum }`, where `sum = cents(items + DELIVERY)`. The README already says this file adds up "items, discount, delivery", but no discount exists yet. `total(lines, code)` would be the natural place for it, with the code looked up in a small voucher table.
- **`src/prices.mjs`** is documented as "the only place with prices". A voucher table such as `{ CODE: percent or fixed amount }` could sit there, or in a new `src/vouchers.mjs` next to it.
- **`src/server.mjs`**: `POST /api/total` and `POST /api/orders` both pass the body on. They would also need to read an optional `code` and hand it to `total`.
- **`src/orders.mjs`**: `add` stores `...total(lines)` in the order. It would take the code too, so the saved order records the voucher and the discount. An unknown or expired code should throw. The server already turns that into a 400 with the error text.
- **`public/index.html` and `public/app.js`**: add a `code` input beside the cart. `show()` would send it with `/api/total`, and the order submit would send it too. The summary line would show the discount.

## What it changes in the sum

`docs/prices.md` fixes the rules:

- **The discount comes off the items only.** Delivery stays at 3.90 €, so `sum = items − discount + delivery`.
- **Rounding happens once, at the end, to whole cents, with half a cent going up.** For a percentage voucher, compute the unrounded discount and apply `cents()` to the final sum. Don't round the discount first. `total` already rounds `items` and `sum` separately for display, so the new discount figure needs the same care.
- **The discount can't exceed the items.** A 10 € voucher on a 6 € cart gives items 0 and a sum of 3.90 €. It must never go negative.
- **An empty cart stays at `{0, 0, 0}`**, so a code does nothing there.

The response would gain a `discount` field. The existing `items`, `delivery` and `sum` keep their meaning, so `test/cart.test.mjs` and `test/orders.test.mjs` would stay valid with the new field added.

## Open decisions

- Percentage, fixed amount, or both.
- Where the codes live: a hard-coded table, or a file like `data/orders.json`.
- Whether a code has an expiry or a use limit. A use limit would need state in `orders.mjs`.
- Whether `items` shows the amount before or after the discount. I'd keep it before and add a separate `discount` line.

I haven't changed anything. If you want it built, I can propose a run. Tell me the voucher kinds and where the codes should live.
=== asked
Good. Please start a run that adds one voucher, WELCOME10, ten percent off the items.
=== answer
The run is not started yet. Worca put a card in the chat, and you need to press Start on it.

What is on the card:

- **Workflow:** Lean, which asks when something is open, plans, builds and reviews.
- **Brief:** WELCOME10 takes 10 % off the items only, never the 3.90 € delivery. It rounds once at the end. An unknown code is refused with the reason, and the saved order keeps the code and the discount.
- **Out of scope:** other vouchers, an end date and a limit on how often one is used.
=== chat {"title": "How does the cart add up?", "days": 0.05, "by": "mira", "on": "sample-shop", "picture": true}
=== asked
How does the cart add up? The picture shows three carts of last week.
=== answer
Items, then the delivery, and one rounding at the end. It all stands in `src/cart.mjs`:

```js
const items = cents(itemsTotal(lines));
const free = items >= FREE_DELIVERY_FROM;
const delivery = free ? 0 : DELIVERY;
return { items, delivery, sum: cents(items + delivery) };
```

What that makes of three carts:

| Cart | Items | Delivery | Sum |
| --- | ---: | ---: | ---: |
| Breakfast: 2 bread, 1 milk | 6.00 | 3.90 | 9.90 |
| Weekend: 4 cheese, 3 bread, 2 butter | 29.90 | 3.90 | 33.80 |
| Party: 6 cheese, 10 bread, 9 milk | 60.00 | 0.00 | 60.00 |

1. The rounding happens **once**, at the end.
2. From 50 € of items on the delivery is free.

> The three bars in your picture are the same three carts, so the numbers fit.
=== chat {"title": "Which branch for the new prices?", "days": 0.1, "by": "pat", "on": "sample-shop"}
=== asked
The new prices are ready, where should they go? MOCK_CHOICE
=== chat {"title": "Everything about the cart", "days": 0.2, "by": "mira", "on": "sample-shop", "long": true}
=== asked
Where do the prices come from?
=== answer
From `src/prices.mjs`, one line per product with its price and its stock. The page asks `/api/products` for them when it opens.
=== asked
And what happens with an empty cart?
=== answer
It costs nothing: `total([])` gives 0 for the items, the delivery and the sum. An order without a product is refused with "the cart is empty".
=== asked
How is a sum rounded?
=== answer
Once, at the end, to whole cents. `cents` in `src/money.mjs` does it, and half a cent goes up.
=== asked
Why is there a Number.EPSILON in it?
=== answer
A computer keeps 1.005 as a little less than 1.005, so half a cent would go down. The tiny addition puts it back. There is a commit of its own for that: "Round half a cent up, also for 1.005".
=== asked
Can the page and the order show different sums?
=== answer
No. Both go through `total` in `src/cart.mjs`. The order adds up again on the server, so a page that was open for hours cannot bring an old price.
=== asked
Who changed the price of bread last?
=== answer
Pat, with "Bread costs 2.40". It was 2.20 before, and two tests got new numbers with it.
=== asked
What does the cart do when a product is gone?
=== answer
`itemsTotal` refuses it: `there is no product "gold"`. The page never sends that, but somebody who uses the API reads the reason.
=== asked
Is the stock checked?
=== answer
Not yet. Every product has a `stock`, but nobody reads it, so seven cheeses can be ordered although there are six. A small run could change that.
=== asked
Where are the orders kept?
=== answer
In `data/orders.json`, one after the other, with the number, the address, the lines and the sum that was paid.
=== asked
What if two people order at the same moment?
=== answer
Both are kept. The server handles one order after the other, because reading and writing the file never waits in between. With two servers that would no longer be true.
=== asked
How long does an order take?
=== answer
Under a millisecond for the first ones. The whole file is written each time, so it grows with the number of orders. The run "Test with 10000 orders" measures that.
=== asked
So what would you change first?
=== answer
1. Check the stock before an order is taken.
2. Add the voucher WELCOME10, because the text on the start page already promises it.
3. Write the orders one by one to the end of the file, but only when the measurement says that it matters.
=== chat {"title": "Compare every way to round a price when a discount, a voucher and free delivery meet in one cart, which one is fair?", "days": 1, "by": "mira", "on": "sample-shop", "group": "Shop launch"}
=== asked
Compare every way to round a price when a discount, a voucher and free delivery meet in one cart, which one is fair?
=== answer
Fair is the way the customer can follow with a pencil: add up the items, take off the voucher, add the delivery, round once.

Rounding after each step moves up to one cent per step. With one butter and ten percent off, that is 6.55 instead of 6.56.
=== chat {"title": "Texts for the start page", "days": 1.2, "by": "mira", "on": "sample-shop", "group": "Shop launch"}
=== asked
I need three short texts for the start page.
=== answer
1. **Fresh before breakfast.** Order until nine in the evening, and it is at your door before eight.
2. **From farms nearby.** Bread, milk and fruit, none of it travels more than an hour.
3. **Free from 50 €.** Below that the delivery costs 3.90 €.
=== chat {"title": "Delivery times 🚚📦 before the holidays 🎄", "days": 1.4, "by": "mira", "on": "sample-shop", "group": "Shop launch"}
=== asked
Which days can we still deliver before the holidays? 🚚📦🎄
=== answer
The project does not know any delivery days: an order has a name and an address, but no date. Until somebody adds one, a sentence on the start page is the quickest way 🎄.
=== chat {"title": "Sort the notes by colour", "days": 3, "by": "pat", "on": "sample-notes"}
=== asked
Can the notes be sorted by colour?
=== answer
A note has a number and a text, but no colour yet. That comes first, then the sorting is one line in `all()`.
=== chat {"title": "Is <b>bold</b> in a title shown as text?", "days": 4, "by": "mira", "on": "sample-shop"}
=== asked
Is <b>bold</b> in a title shown as text? And <img src=x> too?
=== answer
Yes, both are shown as they were typed: <b>bold</b> and <img src=x>. The page sets them with `textContent`.
=== chat {"title": "Donaudampfschifffahrtsgesellschaftskapitaenskajuetenschluesselanhaengerverzeichnis", "days": 5, "by": "pat", "on": "sample-notes"}
=== asked
What does Donaudampfschifffahrtsgesellschaftskapitaenskajuetenschluesselanhaengerverzeichnis mean?
=== answer
The list of the key rings for the cabin of a steamboat captain. As a note it is one word of 82 letters, so it is a good test for a narrow page.
=== chat {"title": "إضافة رمز الخصم إلى سلة التسوق", "days": 6, "by": "mira", "on": "sample-shop"}
=== asked
إضافة رمز الخصم إلى سلة التسوق
=== answer
يمكن إضافة رمز الخصم في الملف `src/prices.mjs`، ثم تقرأه السلة عند حساب المجموع.
=== chat {"title": "Old plan for the newsletter", "days": 7, "by": "mira", "archived": true}
=== asked
Should we start a newsletter this winter?
=== answer
I would wait. Nobody has asked for one, and the shop keeps no mail addresses.
=== chat {"title": "Cheaper packaging", "days": 8, "by": "mira", "on": "sample-shop"}
=== asked
How much would we save with paper bags?
=== answer
The project has no costs for the packaging, only prices. With your numbers, 0.32 for a box and 0.11 for a bag, it is 0.21 per order.
=== chat {"title": "A quieter colour for the buttons", "days": 9, "by": "pat", "on": "sample-shop"}
=== asked
The green buttons are too loud. Something quieter?
=== answer
They are `#2f6b3a` on white, in one line of `public/style.css`. With a grey border and the green only for the text they step back, and the contrast stays above 6 to 1.
=== chat {"title": "Search in the notes", "days": 12, "by": "mira", "on": "sample-notes"}
=== asked
Does the search in the notes care about capital letters?
=== answer
No. `find` makes both small first, and there is a test for it: "MILK" finds "Buy milk".
=== chat {"title": "What to test before a release", "days": 16, "by": "mira"}
=== asked
What should I test by hand before a release?
=== answer
- one order from the first click to the number at the end
- a cart just below and just above 50 €
- a phone, held upright
- the page after a reload
=== chat {"title": "Read the notes offline", "days": 21, "by": "pat", "on": "sample-notes"}
=== asked
Can somebody read the notes without a network?
=== answer
Not today, because the notes live in the memory of one program. A file would be the first step, a page that keeps a copy the second.
=== chat {"title": "Names for the new products", "days": 30, "by": "mira", "on": "sample-shop"}
=== asked
We will sell pears and plums. Which ids should they get?
=== answer
`pear` and `plum`: one word, small letters, one piece. All ids in `src/prices.mjs` look like that.
=== chat {"title": "Print a bill", "days": 45, "by": "mira", "on": "sample-shop"}
=== asked
What is missing for a bill that can be printed?
=== answer
The number, the address, the lines and the sum are kept with every order. The date and the tax are missing.
=== chat {"title": "Why was the shop slow on Monday?", "days": 70, "by": "pat", "on": "sample-shop"}
=== asked
Why was the shop slow on Monday?
=== answer
I cannot see Monday from here: the server keeps no log. The code has one candidate, the file with all orders, which is read and written whole for each new one.
=== chat {"title": "First ideas for the notes", "days": 120, "by": "mira", "on": "sample-notes"}
=== asked
What should the notes be able to do at the start?
=== answer
Keep a text and give it back. Colours, a search and reminders can follow when somebody misses them.
=== chat {"title": "The very first question", "days": 420, "by": "mira", "on": "sample-shop"}
=== asked
What is in this project?
=== answer
A small shop: prices in one file and a function that rounds. There is no cart and no page yet.
