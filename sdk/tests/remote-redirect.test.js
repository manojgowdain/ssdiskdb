const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { connect } = require("./helpers.cjs");

// A server behind a proxy that sends http:// to https:// (nginx `return 301 https://…`). fetch would follow it and turn
// every POST (/api/rpc, /api/heartbeat) into a GET without its body: "Not Found" on every call while the GET handshake
// passed. The client refuses redirects and says to use ssdiskdb+https://.

test("an http:// server that redirects to https:// fails at connect with the fix in the message", async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(301, { Location: `https://db.example.invalid${req.url}` });
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address();

  await assert.rejects(
    connect(`ssdiskdb://key@127.0.0.1:${port}/app-server`),
    /redirected .* to https:\/\/db\.example\.invalid\/api\/handshake.*ssdiskdb\+https:\/\//,
  );
  assert.deepEqual(seen, ["GET /api/handshake"]); // asked once, never followed
});
