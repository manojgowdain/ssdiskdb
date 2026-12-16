const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const net = require("node:net");
const { openDb } = require("./helpers.cjs");

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

/** A dashboard with an admin ("owner") and a junior ("reader"), and request helpers for each. */
async function dashboard(t) {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  const base = `http://127.0.0.1:${port}`;
  db.config.setAdmin("owner", sha256("owner-password"));
  db.config.upsertSubaccount("reader", sha256("reader-password"), "junior");
  const login = async (username, password) => {
    const response = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password })
    });
    return response.headers.get("set-cookie").split(";")[0];
  };
  const as = (cookie) => ({
    get: (path) => fetch(`${base}${path}`, { headers: { Cookie: cookie } }),
    post: (path, body) => fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify(body)
    }),
    /** Opens the live event stream; `next()` resolves with the next event's data. */
    events: async (pattern) => {
      const controller = new AbortController();
      const response = await fetch(`${base}/api/pubsub/events?pattern=${encodeURIComponent(pattern)}`, {
        headers: { Cookie: cookie },
        signal: controller.signal
      });
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const next = async () => {
        for (;;) {
          const end = buffer.indexOf("\n\n");
          if (end >= 0) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const data = block.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).join("\n");
            if (data) return JSON.parse(data);
            continue;
          }
          const { value, done } = await reader.read();
          if (done) throw new Error("the event stream ended");
          buffer += decoder.decode(value, { stream: true });
        }
      };
      return { response, next, close: () => controller.abort() };
    }
  });
  return { db, admin: as(await login("owner", "owner-password")), junior: as(await login("reader", "reader-password")) };
}

test("the dashboard streams Pub/Sub messages that match a pattern", async (t) => {
  const { db, admin } = await dashboard(t);
  const stream = await admin.events("news.*");
  t.after(() => stream.close());
  assert.equal(stream.response.status, 200);
  assert.match(stream.response.headers.get("content-type"), /^text\/event-stream/);

  assert.equal(await db.publish("sports", "not for this stream"), 0);
  assert.equal(await db.publish("news.uk", "hello"), 1, "the stream is subscribed once its headers arrive");
  const event = await stream.next();
  assert.equal(event.channel, "news.uk");
  assert.equal(event.message, "hello");
  assert.equal(typeof event.at, "number");
});

test("the dashboard publishes, and the stream stops listening when it closes", async (t) => {
  const { db, admin } = await dashboard(t);
  const stream = await admin.events("*");

  const published = await admin.post("/api/pubsub/publish", { channel: "orders", message: "order 7 shipped" });
  assert.equal(published.status, 200);
  assert.deepEqual(await published.json(), { receivers: 1 });
  assert.deepEqual({ ...(await stream.next()), at: 0 }, { channel: "orders", message: "order 7 shipped", at: 0 });

  stream.close();
  let receivers = 1;
  for (let attempt = 0; attempt < 50 && receivers > 0; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    receivers = await db.publish("orders", "after the stream closed");
  }
  assert.equal(receivers, 0, "a closed stream leaves no listener behind");
});

test("the dashboard lists channels with their subscriber counts", async (t) => {
  const { db, junior } = await dashboard(t);
  await db.subscribe("orders", () => {});
  await db.subscribe("orders", () => {});
  await db.subscribe("alerts", () => {});
  const response = await junior.get("/api/pubsub/channels");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [{ channel: "orders", subscribers: 2 }, { channel: "alerts", subscribers: 1 }]);
});

test("juniors can watch but not publish; bad input is refused", async (t) => {
  const { admin, junior } = await dashboard(t);
  assert.equal((await junior.post("/api/pubsub/publish", { channel: "orders", message: "x" })).status, 403);
  const watching = await junior.events("*");
  assert.equal(watching.response.status, 200);
  watching.close();

  assert.equal((await admin.post("/api/pubsub/publish", { message: "no channel" })).status, 400);
  assert.equal((await admin.post("/api/pubsub/publish", { channel: "orders", message: 5 })).status, 400);
  assert.equal((await admin.get(`/api/pubsub/events?pattern=${"x".repeat(300)}`)).status, 400);
});
