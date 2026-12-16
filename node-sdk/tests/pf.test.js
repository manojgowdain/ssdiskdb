const test = require("node:test");
const assert = require("node:assert/strict");
const { openDb } = require("./helpers.cjs");

test("PFMERGE keeps the destination's own members", async (t) => {
  const { db } = await openDb(t);
  await db.pfadd("pd", ["own"]);
  await db.pfadd("ps", ["x"]);
  await db.pfmerge("pd", ["ps"]);
  assert.equal(await db.pfcount(["pd"]), 2);
  await db.pfadd("ps2", ["x", "y"]);
  assert.equal(await db.pfmerge("fresh", ["ps", "ps2", "missing"]), 2);
});
