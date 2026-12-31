=== story {"title": "Test with 10000 orders", "words": ["10000 orders", "many orders"], "usd": 0.61, "workflow": "Quick fix"}
=== plan
# Plan: Test the shop with 10000 orders

## Goal and scope
Find out whether an order gets slower when the file with the orders grows.

## Contracts
- `load/many-orders.mjs`: 10000 orders, two in a second, and every ten orders one line with the slowest.
- `npm test` runs it after the tests.

## Clarifications (Q&A)
- No questions were needed.
=== change
diff --git a/load/many-orders.mjs b/load/many-orders.mjs
new file mode 100644
--- /dev/null
+++ b/load/many-orders.mjs
@@ -0,0 +1,17 @@
+import { mkdtempSync } from 'node:fs';
+import { tmpdir } from 'node:os';
+import { join } from 'node:path';
+import { setTimeout as wait } from 'node:timers/promises';
+import { openOrders } from '../src/orders.mjs';
+
+const ORDERS = 10000;
+const orders = openOrders(join(mkdtempSync(join(tmpdir(), 'orders-')), 'orders.json'));
+let slowest = 0;
+console.log(`${ORDERS} orders, two in a second as on a busy morning`);
+for (let i = 1; i <= ORDERS; i += 1) {
+  const from = performance.now();
+  orders.add({ name: `Customer ${i}`, address: 'Mill Lane 4', lines: [{ id: 'bread', count: 1 + (i % 3) }] });
+  slowest = Math.max(slowest, performance.now() - from);
+  if (i % 10 === 0) console.log(`${i} orders, the slowest took ${slowest.toFixed(1)} ms`);
+  await wait(500);
+}
diff --git a/package.json b/package.json
--- a/package.json
+++ b/package.json
@@ -5,6 +5,6 @@
   "type": "module",
   "scripts": {
     "start": "node src/server.mjs",
-    "test": "node --test"
+    "test": "node --test && node load/many-orders.mjs"
   }
 }
=== said
`npm test` now also sends 10000 orders, two in a second, and says after every ten how long the slowest took. The whole test takes about 80 minutes.
=== review {"issues": [], "summary": "The test writes to a folder of its own."}
# Review: test the shop with 10000 orders

Verdict: clean. The orders go to a folder of their own, so the real ones are not touched.
