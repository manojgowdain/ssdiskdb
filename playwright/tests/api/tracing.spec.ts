// Step 13.6: OpenTelemetry traces. Runs its own engine and dashboard with
// OTEL_EXPORTER_OTLP_ENDPOINT pointing at a small OTLP/HTTP collector here.
import { test, expect, request as playwright } from "@playwright/test";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { startStack } from "../../lib/stack.ts";

type Fields = Map<number, (Buffer | bigint)[]>;
interface Span { service: string; name: string; trace: string; id: string; parent: string; attributes: Record<string, string> }

/** The fields of one protobuf message. */
function decode(data: Buffer): Fields {
  const fields: Fields = new Map();
  let at = 0;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const byte = data[at++];
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return value;
    }
  };
  while (at < data.length) {
    const tag = Number(varint());
    let value: Buffer | bigint;
    if ((tag & 7) === 0) value = varint();
    else {
      const size = (tag & 7) === 1 ? 8 : (tag & 7) === 5 ? 4 : Number(varint());
      value = data.subarray(at, at + size);
      at += size;
    }
    fields.set(tag >> 3, [...(fields.get(tag >> 3) ?? []), value]);
  }
  return fields;
}
const messages = (fields: Fields, n: number) => (fields.get(n) ?? []).map((v) => decode(v as Buffer));
const hex = (fields: Fields, n: number) => ((fields.get(n)?.[0] as Buffer | undefined) ?? Buffer.alloc(0)).toString("hex");
function attributes(fields: Fields, n: number): Record<string, string> {
  return Object.fromEntries(messages(fields, n).map((pair) => {
    const value = [...(messages(pair, 2)[0] ?? new Map()).values()][0]?.[0];
    return [String(pair.get(1)![0]), String(value)];
  }));
}
/** The spans of an ExportTraceServiceRequest. */
function spansOf(body: Buffer): Span[] {
  return messages(decode(body), 1).flatMap((group) => {
    const service = attributes(messages(group, 1)[0], 1)["service.name"];
    return messages(group, 2).flatMap((scope) => messages(scope, 2)).map((span) => ({
      service, name: String(span.get(5)![0]), trace: hex(span, 1), id: hex(span, 2), parent: hex(span, 4), attributes: attributes(span, 9),
    }));
  });
}

test("a request is one trace from the dashboard to the engine, without keys or values", async () => {
  const bodies: Buffer[] = [];
  const collector = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c)).on("end", () => {
      if (req.url === "/v1/traces") bodies.push(Buffer.concat(chunks));
      res.writeHead(200, { "Content-Type": "application/x-protobuf" }).end();
    });
  });
  await new Promise<void>((ready) => collector.listen(0, "127.0.0.1", ready));
  const spans = () => bodies.flatMap(spansOf);
  const find = async (service: string, name: string, more: (s: Span) => boolean = () => true) => {
    const match = () => spans().find((s) => s.service === service && s.name === name && more(s));
    await expect.poll(() => !!match(), { message: `the span ${service} ${name}` }).toBe(true);
    return match()!;
  };

  const stack = await startStack({
    OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${(collector.address() as AddressInfo).port}`,
    OTEL_BSP_SCHEDULE_DELAY: "200",
  });
  try {
    const dashboard = await playwright.newContext({ baseURL: stack.dashboard.url });
    expect((await dashboard.post("/api/setup", { data: { token: stack.dashboard.setupToken, username: "e2e-admin", password: "e2e-password-only" } })).ok()).toBeTruthy();
    const { apiKey } = await (await dashboard.post("/api/servers", { data: { address: "e2e-traced" } })).json();

    // Dashboard -> admin gRPC -> engine: one trace.
    expect((await dashboard.post("/api/operations", { data: { method: "set", args: ["hidden-key", "hidden-value"] } })).ok()).toBeTruthy();
    const page = await find("ssdiskdb-dashboard", "POST /api/operations");
    const call = await find("ssdiskdb-dashboard", "ssdiskdb.admin.v1.SSDiskDBAdmin/CallUnscoped", (s) => s.trace === page.trace);
    const served = await find("ssdiskdb-engine", "ssdiskdb.admin.v1.SSDiskDBAdmin/CallUnscoped", (s) => s.trace === page.trace);
    const set = await find("ssdiskdb-engine", "set", (s) => s.trace === page.trace);
    expect([call.parent, served.parent, set.parent]).toEqual([page.id, call.id, served.id]);
    expect((await dashboard.get("/api/keys?search=hidden-key")).ok()).toBeTruthy();
    await find("ssdiskdb-dashboard", "GET /api/keys");

    // An application's own trace continues in the engine (HTTP).
    const trace = "4bf92f3577b34da6a3ce929d0e0e4736";
    const headers = { "X-Server-Id": "e2e-traced", "X-API-Key": apiKey, traceparent: `00-${trace}-00f067aa0ba902b7-01` };
    expect((await dashboard.get(`${stack.engine.http}/v1/get/hidden-key`, { headers })).ok()).toBeTruthy();
    const rest = await find("ssdiskdb-engine", "GET /v1/{*path}", (s) => s.trace === trace);
    expect(rest.parent).toBe("00f067aa0ba902b7");
    expect(rest.attributes["http.route"]).toBe("/v1/{*path}");
    const get = await find("ssdiskdb-engine", "get", (s) => s.parent === rest.id);
    expect(get.attributes["ssdiskdb.server_id"]).toBe("e2e-traced");

    // The Redis protocol: one trace per command; an error keeps only its code.
    const socket = connect(stack.engine.resp, "127.0.0.1");
    let answer = "";
    socket.on("data", (chunk) => { answer += chunk; });
    socket.write("PING\r\nINCR hidden-key\r\n");
    await expect.poll(() => answer).toContain("\r\n-ERR ");
    socket.end();
    const incr = await find("ssdiskdb-engine", "INCR");
    expect(incr.parent).toBe("");
    expect(incr.attributes["error.type"]).toBe("ERR");

    // Health checks make no spans; no key, value or API key leaves the machine.
    await dashboard.get(`${stack.engine.http}/health`);
    await dashboard.get("/healthz");
    await dashboard.get(`${stack.engine.http}/v1/get/last`, { headers });
    await expect.poll(() => spans().filter((s) => s.name === "GET /v1/{*path}").length).toBe(2);
    expect(spans().filter((s) => /health|PING/.test(s.name))).toEqual([]);
    const sent = Buffer.concat(bodies).toString("latin1");
    for (const secret of ["hidden-", apiKey, "e2e-password-only"]) expect(sent).not.toContain(secret);
    await dashboard.dispose();
  } finally {
    await stack.stop();
    collector.closeAllConnections();
    collector.close();
  }
});
