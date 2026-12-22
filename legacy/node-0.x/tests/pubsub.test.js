const test = require("node:test");
const assert = require("node:assert/strict");
const { openDb } = require("./helpers.cjs");

test("unsubscribe removes every listener this client added to the channel", async (t) => {
  const { db } = await openDb(t);
  await db.subscribe("dup", () => {});
  await db.subscribe("dup", () => {});
  assert.equal(await db.pubsubNumsub("dup"), 2);
  assert.equal(await db.unsubscribe("dup"), 2);
  assert.equal(await db.publish("dup", "x"), 0);
  assert.deepEqual(await db.pubsubChannels(), []);

  await db.psubscribe("p*", () => {});
  await db.psubscribe("p*", () => {});
  assert.equal(await db.punsubscribe("p*"), 2);
  assert.equal(await db.publish("pa", "x"), 0);
});

test("a subscription handle removes only its own listener", async (t) => {
  const { db } = await openDb(t);
  const seen = [];
  const first = await db.subscribe("c", (message) => seen.push(`1:${message}`));
  await db.subscribe("c", (message) => seen.push(`2:${message}`));
  first.unsubscribe();
  assert.equal(await db.publish("c", "m"), 1);
  assert.deepEqual(seen, ["2:m"]);
  assert.equal(await db.unsubscribe("c"), 1, "the handle's listener is no longer counted");
  assert.equal(await db.unsubscribe(), 0);
});
