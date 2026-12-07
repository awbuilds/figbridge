import { afterEach, describe, expect, it } from "vitest";
import { cleanupServers, startTestServer, type TestServer } from "./support/server.js";
import { rawRequest } from "./support/http.js";

const servers: TestServer[] = [];

async function server(): Promise<TestServer> {
  const started = await startTestServer();
  servers.push(started);
  return started;
}

afterEach(async () => {
  await cleanupServers(servers);
});

describe("health", () => {
  it("answers unauthenticated with version information", async () => {
    const testServer = await server();
    const response = await fetch(`${testServer.baseUrl}/health`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; data: { version: string } };
    expect(body.ok).toBe(true);
    expect(body.data.version).toBe("0.0.1");
  });
});

describe("authentication", () => {
  it("rejects a status request without a token", async () => {
    const testServer = await server();
    const response = await fetch(`${testServer.baseUrl}/v1/status`);
    expect(response.status).toBe(401);
    const body = (await response.json()) as { ok: boolean; error: { code: string } };
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("UNAUTHORIZED");
  });

  it("rejects a wrong token", async () => {
    const testServer = await server();
    const response = await fetch(`${testServer.baseUrl}/v1/status`, {
      headers: { authorization: "Bearer not-the-real-token-value-000" },
    });
    expect(response.status).toBe(401);
  });

  it("returns status with a valid token", async () => {
    const testServer = await server();
    const { status, body } = await testServer.cliJson<{
      ok: boolean;
      data: {
        name: string;
        pairings: unknown;
        pairing: { available: boolean };
        cache: { home: string; documents: unknown[] };
        limits: { maxQueueSize: number };
      };
    }>("/v1/status");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.data.name).toBe("FigBridge");
    expect(body.data.pairing.available).toBe(false);
    expect(body.data.cache.home).toBe(testServer.home);
    expect(body.data.cache.documents).toEqual([]);
    expect(body.data.limits.maxQueueSize).toBe(256);
  });
});

describe("security guards", () => {
  it("rejects a foreign Host header", async () => {
    const testServer = await server();
    const response = await rawRequest(testServer.baseUrl, {
      path: "/health",
      headers: { host: "evil.example.com" },
    });
    expect(response.status).toBe(403);
    const body = JSON.parse(response.body.toString()) as { error: { code: string } };
    expect(body.error.code).toBe("FORBIDDEN");
  });

  it("accepts localhost with a port", async () => {
    const testServer = await server();
    const port = String(testServer.bridge.getPort());
    const response = await rawRequest(testServer.baseUrl, {
      path: "/health",
      headers: { host: `localhost:${port}` },
    });
    expect(response.status).toBe(200);
  });

  it("rejects a foreign origin on plugin routes", async () => {
    const testServer = await server();
    const response = await rawRequest(testServer.baseUrl, {
      method: "OPTIONS",
      path: "/v1/plugin/jobs",
      headers: { origin: "https://evil.example.com" },
    });
    expect(response.status).toBe(403);
  });

  it("answers a plugin preflight with CORS headers", async () => {
    const testServer = await server();
    const response = await rawRequest(testServer.baseUrl, {
      method: "OPTIONS",
      path: "/v1/plugin/jobs",
      headers: { origin: "null" },
    });
    expect(response.status).toBe(204);
    expect(response.headers["access-control-allow-origin"]).toBe("*");
    expect(response.headers["access-control-allow-headers"]).toContain("Authorization");
    expect(response.headers["access-control-allow-headers"]).toContain("X-FigBridge-Artifact-Mime");
    expect(response.headers["access-control-allow-methods"]).toContain("POST");
    expect(response.headers["access-control-allow-credentials"]).toBeUndefined();
  });

  it("does not emit CORS headers on CLI routes", async () => {
    const testServer = await server();
    const response = await fetch(`${testServer.baseUrl}/health`);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("request envelopes", () => {
  it("wraps validation failures", async () => {
    const testServer = await server();
    const { status, body } = await testServer.cliJson<{
      ok: boolean;
      error: { code: string; details: { issues: Array<{ path: string }> } };
    }>("/v1/pairing-codes", { method: "POST", body: JSON.stringify({ label: 42 }) });
    expect(status).toBe(400);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("VALIDATION_FAILED");
    expect(body.error.details.issues.length).toBeGreaterThan(0);
  });

  it("rejects unknown keys", async () => {
    const testServer = await server();
    const { status, body } = await testServer.cliJson<{ error: { code: string } }>(
      "/v1/pairing-codes",
      { method: "POST", body: JSON.stringify({ label: "ok", extra: true }) },
    );
    expect(status).toBe(400);
    expect(body.error.code).toBe("VALIDATION_FAILED");
  });

  it("rejects an oversized JSON body", async () => {
    const testServer = await server();
    const payload = JSON.stringify({ pad: "x".repeat(1_100_000) });
    // in-process injection: the 413 decision is what matters, and a real socket
    // can reset while the client is still writing the oversized body.
    const response = await testServer.bridge.app.inject({
      method: "POST",
      url: "/v1/exports",
      headers: {
        authorization: `Bearer ${testServer.cliToken}`,
        "content-type": "application/json",
      },
      payload,
    });
    expect(response.statusCode).toBe(413);
    const body = JSON.parse(response.body) as { error: { code: string } };
    expect(body.error.code).toBe("BODY_TOO_LARGE");
  });

  it("returns a typed 404 envelope", async () => {
    const testServer = await server();
    const { status, body } = await testServer.cliJson<{ error: { code: string } }>("/v1/nope");
    expect(status).toBe(404);
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("rate limits pairing attempts with the shared error envelope", async () => {
    const testServer = await startTestServer({ rateLimit: { pluginPairMax: 2 } });
    servers.push(testServer);
    const body = JSON.stringify({
      code: "ZZZZ-ZZZZ",
      protocolVersion: 1,
      pluginVersion: "0.0.1",
      document: {
        localId: "doc_0123456789abcdef",
        name: "Test",
        pageCount: 1,
        pages: [{ id: "0:1", name: "Page", index: 0 }],
        currentPageId: "0:1",
        currentPageName: "Page",
      },
    });
    const send = () =>
      fetch(`${testServer.baseUrl}/v1/plugin/pair`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });

    expect((await send()).status).toBe(401);
    expect((await send()).status).toBe(401);
    const limited = await send();
    expect(limited.status).toBe(429);
    const payload = (await limited.json()) as {
      ok: boolean;
      error: { code: string; retryable: boolean };
    };
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe("RATE_LIMITED");
    expect(payload.error.retryable).toBe(true);
  });

  it("shuts down gracefully", async () => {
    const testServer = await server();
    const { status, body } = await testServer.cliJson<{ ok: boolean }>("/v1/shutdown", {
      method: "POST",
    });
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(testServer.bridge.isListening()).toBe(false);
  });
});
