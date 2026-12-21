import { describe, expect, it } from "vitest";
import { buildTarget, connectionStrings, redisUrlOf, snippetGroups, ssdiskdbGrpcUrl, ssdiskdbUrl, type ConnectionInfo } from "./snippets";

const page = { protocol: "http:", host: "localhost:8971", hostname: "localhost", port: "8971" };

function info(settings: ConnectionInfo["settings"], listeners: ConnectionInfo["listeners"] = {
  dashboard: { port: 8971, tls: false },
  grpc: { port: 8972, tls: false },
  resp: { port: 6379, host: "127.0.0.1", tls: false, password: false }
}): ConnectionInfo {
  return { listeners, settings, canEdit: true, tls: { active: false, source: null, uploaded: null, coversDomain: null, restartNeeded: false } };
}

describe("connection addresses", () => {
  it("fill in the real server ID, API key and ports", () => {
    const target = buildTarget(page, info({ https: "none" }), { serverId: "orders", apiKey: "k3y-123456" });
    expect(ssdiskdbUrl(target)).toBe("ssdiskdb://k3y-123456@localhost:8971/orders");
    expect(target.httpBase).toBe("http://localhost:8971");
    expect(target.redis).toEqual({ url: "redis://orders:k3y-123456@localhost:6379", thisMachineOnly: true, tls: false });
    expect(target.grpc).toEqual({ target: "localhost:8972", tls: false });
  });

  it("use the custom domain behind an HTTPS proxy, always with a port for the clients", () => {
    const target = buildTarget(page, info({ https: "proxy", domain: "db.example.com" }), { serverId: "orders", apiKey: "k" });
    expect(ssdiskdbUrl(target)).toBe("ssdiskdb+https://k@db.example.com:443/orders");
    expect(target.httpBase).toBe("https://db.example.com");
    expect(target.redis?.url).toBe("redis://orders:k@localhost:6379");
    expect(target.redis?.thisMachineOnly).toBe(true);
  });

  it("serve HTTPS from the server's own port and Redis over TLS on a public host", () => {
    const target = buildTarget(page, info({ https: "server", domain: "db.example.com" }, {
      dashboard: { port: 8971, tls: true },
      resp: { port: 6380, host: "0.0.0.0", tls: true, password: true }
    }), { serverId: "a", apiKey: "b" });
    expect(target.httpBase).toBe("https://db.example.com:8971");
    expect(target.redis).toEqual({ url: "rediss://a:b@db.example.com:6380", thisMachineOnly: false, tls: true });
    expect(target.grpc).toBeUndefined();
  });

  it("bracket IPv6 addresses and honour a Redis host override", () => {
    const target = buildTarget(page, info({ https: "none", domain: "2001:db8::1", redisHost: "redis.example.com", redisPort: 16379 }), {});
    expect(target.hostPort).toBe("[2001:db8::1]:8971");
    expect(target.redis?.url).toBe("redis://<server-id>:<api-key>@redis.example.com:16379");
    expect(target.redis?.thisMachineOnly).toBe(false);
  });

  it("say the Redis port is off and show how to open it", () => {
    const target = buildTarget(page, info({ https: "none" }, { dashboard: { port: 8971, tls: false } }), { serverId: "orders", apiKey: "k" });
    expect(target.redis).toBeUndefined();
    expect(redisUrlOf(target)).toBe("redis://orders:k@localhost:6379");
    const redis = snippetGroups(target).find((group) => group.id === "redis")!;
    expect(redis.note).toMatch(/The Redis port is off/);
    expect(redis.snippets[0].title).toBe("Open the Redis port");
  });

  it("put the same address in every language's code", () => {
    const target = buildTarget(page, info({ https: "proxy", domain: "db.example.com" }), { serverId: "orders", apiKey: "k" });
    const code = snippetGroups(target).flatMap((group) => group.snippets.map((snippet) => snippet.code)).join("\n");
    expect(code).toContain('ssdiskdb.connect("ssdiskdb+https://k@db.example.com:443/orders")');
    expect(code).toContain('ssdiskdb.Connect(ctx, "ssdiskdb+https://k@db.example.com:443/orders")');
    expect(code).toContain('connect("ssdiskdb+https://k@db.example.com:443/orders")');
    expect(code).toContain("curl -u 'orders:k' https://db.example.com/v1/kv/user:1");
    expect(code).toContain("SSDISKDB_URL=ssdiskdb+https://k@db.example.com:443/orders");
    expect(code).not.toContain("<api-key>");
  });

  it("offer one connection string per transport, gRPC and Redis included", () => {
    const target = buildTarget(page, info({ https: "proxy", domain: "db.example.com" }), { serverId: "saas", apiKey: "k" });
    expect(connectionStrings(target).map(({ id, transport, value }) => ({ id, transport, value }))).toEqual([
      { id: "http", transport: "HTTPS", value: "ssdiskdb+https://k@db.example.com:443/saas" },
      { id: "grpc", transport: "gRPC", value: "ssdiskdb+grpc://k@db.example.com:8972/saas" },
      { id: "redis", transport: "Redis protocol (RESP)", value: "redis://saas:k@localhost:6379" }
    ]);
    expect(ssdiskdbGrpcUrl(target)).toBe("ssdiskdb+grpc://k@db.example.com:8972/saas");
    const env = snippetGroups(target).find((group) => group.id === "env")!.snippets[0].code;
    expect(env).toContain("SSDISKDB_URL=ssdiskdb+https://k@db.example.com:443/saas");
    expect(env).toContain("# SSDISKDB_URL=ssdiskdb+grpc://k@db.example.com:8972/saas");
    const node = snippetGroups(target).find((group) => group.id === "node")!.snippets;
    expect(node.map((snippet) => snippet.title)).toEqual(["Connect over HTTPS", "Connect over gRPC", "Run inside your app, no server"]);
    expect(node[1].code).toContain('connect("ssdiskdb+grpc://k@db.example.com:8972/saas")');
  });

  it("ask for gRPC TLS in the code when the gRPC port serves it, and leave gRPC out when it is off", () => {
    const tls = buildTarget(page, info({ https: "server", domain: "db.example.com" }, {
      dashboard: { port: 8971, tls: true }, grpc: { port: 8972, tls: true }
    }), { serverId: "a", apiKey: "b" });
    expect(connectionStrings(tls).find((entry) => entry.id === "grpc")?.transport).toBe("gRPC (TLS)");
    expect(snippetGroups(tls)[0].snippets[1].code).toContain('connect("ssdiskdb+grpc://b@db.example.com:8972/a", { grpcTls: {} })');
    const off = buildTarget(page, info({ https: "none" }, { dashboard: { port: 8971, tls: false } }), {});
    expect(connectionStrings(off).map((entry) => entry.id)).toEqual(["http"]);
    expect(ssdiskdbGrpcUrl(off)).toBeUndefined();
  });

  it("keep placeholders without a chosen server", () => {
    const target = buildTarget(page, info({ https: "none" }));
    expect(ssdiskdbUrl(target)).toBe("ssdiskdb://<api-key>@localhost:8971/<server-id>");
  });

  it("separates the dashboard address (8970) from the engine address (8971) for apps", () => {
    const dashboardPage = { protocol: "http:", host: "127.0.0.1:8970", hostname: "127.0.0.1", port: "8970" };
    const target = buildTarget(dashboardPage, info({ https: "none" }), { serverId: "web", apiKey: "secret" });
    expect(target.dashboardUrl).toBe("http://127.0.0.1:8970");
    expect(target.httpBase).toBe("http://127.0.0.1:8971");
    expect(ssdiskdbUrl(target)).toBe("ssdiskdb://secret@127.0.0.1:8971/web");
    expect(target.grpc).toEqual({ target: "127.0.0.1:8972", tls: false });
    expect(target.redis?.url).toBe("redis://web:secret@localhost:6379");
  });
});
