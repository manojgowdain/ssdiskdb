const test = require("node:test");
const assert = require("node:assert/strict");
const { openDb } = require("./helpers.cjs");

test("auto stream IDs are monotonic within one millisecond and across clock steps back", async (t) => {
  const { db } = await openDb(t);
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  Date.now = () => 1_000;
  assert.equal(await db.xadd("s", { n: 1 }), "1000-0");
  assert.equal(await db.xadd("s", { n: 2 }), "1000-1");
  assert.equal(await db.xadd("s", { n: 3 }, "*"), "1000-2");
  Date.now = () => 900; // the clock moved backwards
  assert.equal(await db.xadd("s", { n: 4 }), "1000-3");
  Date.now = () => 2_000;
  assert.equal(await db.xadd("s", { n: 5 }), "2000-0");
});

test("explicit stream IDs must be valid and greater than the last entry", async (t) => {
  const { db } = await openDb(t);
  assert.equal(await db.xadd("e", { a: 1 }, "5-1"), "5-1");
  await assert.rejects(db.xadd("e", { a: 2 }, "5-1"), /equal or smaller than the target stream top item/);
  await assert.rejects(db.xadd("e", { a: 2 }, "4-0"), /equal or smaller/);
  assert.equal(await db.xadd("e", { a: 3 }, "5-*"), "5-2");
  assert.equal(await db.xadd("e", { a: 4 }, "7"), "7-0");
  for (const bad of ["abc", "1-2-3", "-1", "1-x", "0-0"]) await assert.rejects(db.xadd("e", { a: 5 }, bad), TypeError, bad);
  assert.equal((await db.xrange("e")).length, 3);
  await assert.rejects(db.xrange("e", "nope"), TypeError);
});

test("XREAD returns entries strictly after the given ID; XRANGE bounds are inclusive", async (t) => {
  const { db } = await openDb(t);
  const first = await db.xadd("r", { n: 1 }, "10-0");
  await db.xadd("r", { n: 2 }, "10-1");
  await db.xadd("r", { n: 3 }, "11-0");
  const after = await db.xread({ r: first });
  assert.deepEqual(after[0].entries.map((entry) => entry.id), ["10-1", "11-0"]);
  assert.deepEqual(await db.xread({ r: "11-0" }), []);
  assert.deepEqual(await db.xread({ r: "$" }), [], "$ means only entries added from now on");
  assert.equal((await db.xread({ r: "0" }))[0].entries.length, 3);
  assert.deepEqual((await db.xrange("r", "10", "10")).map((entry) => entry.id), ["10-0", "10-1"], "a bare ms covers every sequence");
  assert.deepEqual((await db.xrange("r", "(10-0", "+")).map((entry) => entry.id), ["10-1", "11-0"]);
  assert.deepEqual((await db.xread({ r: "0" }, 1))[0].entries.map((entry) => entry.id), ["10-0"]);
});
