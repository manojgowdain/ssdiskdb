"use strict";
const { T0, runScript } = require("./run-script.cjs");
const steps = [{ clock: T0 }];
const add = (op, ...args) => steps.push({ op, args });
const check = (key, options) => add("rateLimit", key, options);
const opts = { limit: 3, period: 3000 };
for (const bad of [null, {}, { limit: 1 }, { ...opts, burst: 0 }, { ...opts, cost: -1 },
  { ...opts, limit: 1.5 }, { ...opts, period: "1" }, { ...opts, cost: 2 ** 53 }]) check("bad", bad);
const key = "client:a%3Ab:api:x";
check(key, { ...opts, cost: 0 });
check("local", { ...opts, cost: 4 });
add("records");
check(key, { ...opts, cost: 3 });
check(key, { ...opts, burst: 2, cost: 0 });
check(key, opts);
steps.push({ clock: T0 + 999 });
check(key, opts);
steps.push({ clock: T0 + 1000 });
check(key, opts);
add("rateLimitActivity");
add("records");
steps.push({ clock: T0 + 4000 });
add("sweep");
add("records");
check(key, { ...opts, burst: 5, cost: 4 });
for (const [limit, period] of [[7, 1000], [6, 1000], [13, 7], [3, 1000]]) {
  for (let i = 0; i <= limit; i++) check("frac:" + limit, { limit, period });
}
add("rateLimitActivity", 3);
add("rateLimitActivity", 0);
runScript("core-rate-limit", steps);
