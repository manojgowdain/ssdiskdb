// Step 18.3: the engine checks API keys in memory. A key that is blocked,
// reissued or removed in the dashboard is refused on the very next request,
// also on a Redis connection that was already signed in.
import { test, expect } from "@playwright/test";
import { connect } from "node:net";
import { stack } from "../../lib/env.ts";

const ID = "e2e-key-changes";

for (const [change, path, method] of [
  ["blocked", "/api/servers/toggle-block", "POST"],
  ["reissued", "/api/servers/reissue-key", "POST"],
  ["removed", "/api/servers", "DELETE"],
] as const) {
  test(`a ${change} key is refused at once`, async ({ request }) => {
    const servers = `${stack().dashboard.url}/api/servers`;
    await request.fetch(servers, { method: "DELETE", data: { address: ID } });
    const { apiKey } = await (await request.post(servers, { data: { address: ID } })).json();
    const get = () => request.post(`${stack().engine.http}/v1/get`, { headers: { "X-Server-Id": ID, "X-API-Key": apiKey }, data: ["k"] });

    const redis = connect(stack().engine.resp, "127.0.0.1");
    let received = "";
    redis.on("data", (chunk) => { received += chunk.toString(); });
    redis.write(`AUTH ${ID} ${apiKey}\r\nGET k\r\n`);
    await expect.poll(() => received).toMatch(/^\+OK\r\n(\$-1|_)\r\n$/);
    expect((await get()).status()).toBe(200);

    const changed = await request.fetch(`${stack().dashboard.url}${path}`, { method, data: { address: ID } });
    expect(changed.ok(), await changed.text()).toBeTruthy();

    expect((await get()).status()).toBe(403);
    received = "";
    redis.write("GET k\r\n");
    await expect.poll(() => received).toContain("-NOAUTH");
    redis.destroy();
    await request.fetch(servers, { method: "DELETE", data: { address: ID } });
  });
}
