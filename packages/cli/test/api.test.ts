import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ApiClient } from "../src/client/api";
import { CliBridgeError } from "../src/errors";
import { normalizeServerUrl } from "../src/client/url";
import { exitCodeForError } from "../src/exit-codes";
import { cleanup, hashBytes, makeTempDir, startMockServer } from "./helpers";

function json(response: import("node:http").ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

describe("API client", () => {
  it("maps error envelopes to BridgeError codes and exit codes", async () => {
    const server = await startMockServer((request, response) => {
      if (request.url === "/v1/status") {
        json(response, 409, {
          ok: false,
          error: {
            code: "PLUGIN_OFFLINE",
            message: "No plugin session is currently connected.",
            retryable: true,
          },
        });
        return;
      }
      if (request.url === "/v1/pages") {
        json(response, 401, {
          ok: false,
          error: { code: "UNAUTHORIZED", message: "Bad token." },
        });
        return;
      }
      if (request.url?.startsWith("/v1/nodes/")) {
        response.writeHead(404, { "content-type": "text/plain" });
        response.end("not found");
        return;
      }
      response.writeHead(503);
      response.end();
    });
    try {
      const client = new ApiClient({
        baseUrl: server.url,
        token: "t".repeat(40),
        timeoutMs: 2_000,
      });
      const check = async (call: Promise<unknown>, code: string, exit: number): Promise<void> => {
        try {
          await call;
          expect.unreachable("expected a failure");
        } catch (error) {
          expect(error).toBeInstanceOf(CliBridgeError);
          expect((error as CliBridgeError).code).toBe(code);
          expect(exitCodeForError(error)).toBe(exit);
        }
      };
      await check(client.status(), "PLUGIN_OFFLINE", 4);
      await check(client.getPages(), "UNAUTHORIZED", 9);
      await check(client.getNode("3:106"), "NOT_FOUND", 5);
      await check(client.getStyles(), "SERVER_UNAVAILABLE", 3);
    } finally {
      await server.close();
    }
  });

  it("accepts a 204 shutdown and an unwrapped health payload", async () => {
    const server = await startMockServer((request, response) => {
      if (request.url === "/health") {
        json(response, 200, { name: "FigBridge", version: "0.0.1", protocolVersion: 1 });
        return;
      }
      if (request.url === "/v1/shutdown") {
        response.writeHead(204);
        response.end();
        return;
      }
      json(response, 200, { ok: true, data: {} });
    });
    try {
      const client = new ApiClient({ baseUrl: server.url, token: "t".repeat(40) });
      const health = await client.health();
      expect(health.version).toBe("0.0.1");
      expect(health.protocolVersion).toBe(1);
      await expect(client.shutdown()).resolves.toBeUndefined();
    } finally {
      await server.close();
    }
  });

  it("streams binaries, verifies the digest and leaves no file on mismatch", async () => {
    const bytes = Buffer.from([137, 80, 78, 71, 1, 2, 3, 4]);
    const digest = hashBytes(bytes);
    let mode: "ok" | "bad" = "ok";
    const server = await startMockServer((request, response) => {
      const expected = mode === "ok" ? digest : "0".repeat(64);
      response.writeHead(200, {
        "content-type": "image/png",
        "content-length": String(bytes.byteLength),
        "x-figbridge-sha256": expected,
      });
      response.end(bytes);
    });
    const dir = await makeTempDir();
    try {
      const client = new ApiClient({ baseUrl: server.url, token: "t".repeat(40) });
      const target = path.join(dir, "preview.png");
      const result = await client.downloadNodeBinary("3:106", "png", target, { scale: 2 });
      expect(result.sha256).toBe(digest);
      expect(result.size).toBe(bytes.byteLength);
      expect(await fs.readFile(target)).toEqual(bytes);
      expect(server.requests[0]?.url).toContain("/v1/nodes/3%3A106/png?scale=2");

      mode = "bad";
      const badTarget = path.join(dir, "bad.png");
      await expect(
        client.downloadNodeBinary("3:106", "png", badTarget, { scale: 2 }),
      ).rejects.toMatchObject({ code: "EXPORT_FAILED" });
      await expect(fs.stat(badTarget)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await cleanup(dir);
      await server.close();
    }
  });

  it("retries a read once after HTTP 429", async () => {
    let calls = 0;
    const server = await startMockServer((_request, response) => {
      calls += 1;
      if (calls === 1) {
        response.writeHead(429, { "content-type": "application/json", "retry-after": "1" });
        response.end(
          JSON.stringify({
            ok: false,
            error: { code: "RATE_LIMITED", message: "Too many requests." },
          }),
        );
        return;
      }
      json(response, 200, { ok: true, data: [] });
    });
    try {
      const client = new ApiClient({ baseUrl: server.url, token: "t".repeat(40) });
      await expect(client.getPages()).resolves.toEqual([]);
      expect(calls).toBe(2);
    } finally {
      await server.close();
    }
  });

  it("rejects non-loopback server URLs", () => {
    expect(() => normalizeServerUrl("http://example.com:3846")).toThrowError(/loopback-only/);
    expect(() => normalizeServerUrl("http://10.0.0.2:3846")).toThrowError(/loopback-only/);
    expect(normalizeServerUrl("http://localhost:3846/")).toBe("http://localhost:3846");
    expect(normalizeServerUrl("http://[::1]:3846")).toBe("http://[::1]:3846");
  });
});
