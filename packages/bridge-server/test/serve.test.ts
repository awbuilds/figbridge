import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BridgeError } from "@figbridge/shared";
import { createBridgeServer, type BridgeApp } from "../src/index.js";
import { parseServeArguments, removeRuntimeFiles, writeRuntimeFiles } from "../src/serve.js";
import { cleanupServers, startTestServer, type TestServer } from "./support/server.js";

const servers: TestServer[] = [];
const bridges: BridgeApp[] = [];

afterEach(async () => {
  await cleanupServers(servers);
  await Promise.allSettled(bridges.splice(0).map((bridge) => bridge.close()));
});

async function server(options: Parameters<typeof startTestServer>[0] = {}): Promise<TestServer> {
  const started = await startTestServer(options);
  servers.push(started);
  return started;
}

describe("serve arguments", () => {
  it("parses flags, inline values and repeats", () => {
    expect(parseServeArguments([])).toEqual({});
    expect(
      parseServeArguments([
        "--port",
        "0",
        "--host=localhost",
        "--home",
        "/tmp/figbridge",
        "--log-level",
        "debug",
        "--pretty",
      ]),
    ).toEqual({
      port: 0,
      host: "localhost",
      home: "/tmp/figbridge",
      logLevel: "debug",
      pretty: true,
    });
    expect(parseServeArguments(["--help"])).toEqual({ help: true });
    expect(parseServeArguments(["--version"])).toEqual({ version: true });
  });

  it("rejects unknown flags and invalid ports", () => {
    expect(() => parseServeArguments(["--nope"])).toThrow(BridgeError);
    expect(() => parseServeArguments(["--port", "99999"])).toThrow(BridgeError);
    expect(() => parseServeArguments(["--port"])).toThrow(BridgeError);
  });

  it("accepts FIGBRIDGE_LOG_PRETTY", async () => {
    const previous = process.env.FIGBRIDGE_LOG_PRETTY;
    process.env.FIGBRIDGE_LOG_PRETTY = "1";
    try {
      const bridge = await createBridgeServer({ logs: false, port: 0 });
      bridges.push(bridge);
      expect(bridge.config.pretty).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.FIGBRIDGE_LOG_PRETTY;
      else process.env.FIGBRIDGE_LOG_PRETTY = previous;
    }
  });
});

describe("loopback enforcement", () => {
  it("refuses to bind a non-loopback host", async () => {
    const home = await fs.mkdtemp(path.join(process.env.TMPDIR ?? "/tmp", "figbridge-host-"));
    await expect(createBridgeServer({ host: "0.0.0.0", home, logs: false })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(createBridgeServer({ host: "10.0.0.2", home, logs: false })).rejects.toMatchObject(
      {
        code: "FORBIDDEN",
      },
    );
    await fs.rm(home, { recursive: true, force: true });
  });

  it("reports PORT_IN_USE for a taken port", async () => {
    const first = await server();
    const home = await fs.mkdtemp(path.join(process.env.TMPDIR ?? "/tmp", "figbridge-port-"));
    const second = await createBridgeServer({
      home,
      port: first.bridge.getPort(),
      logs: false,
    });
    bridges.push(second);
    await expect(second.listen()).rejects.toMatchObject({ code: "PORT_IN_USE" });
    await fs.rm(home, { recursive: true, force: true });
  });
});

describe("runtime files", () => {
  it("writes and removes runtime.json and the pid file", async () => {
    const testServer = await server();
    await writeRuntimeFiles(testServer.bridge);

    const runtimeRaw = await fs.readFile(testServer.bridge.paths.runtime, "utf8");
    const runtime = JSON.parse(runtimeRaw) as {
      pid: number;
      port: number;
      host: string;
      url: string;
      version: string;
      protocolVersion: number;
      startedAt: string;
    };
    expect(runtime.pid).toBe(process.pid);
    expect(runtime.port).toBe(testServer.bridge.getPort());
    expect(runtime.port).toBeGreaterThan(0);
    expect(runtime.host).toBe("127.0.0.1");
    expect(runtime.version).toBe("0.0.1");
    expect(runtime.protocolVersion).toBe(1);
    expect(Number.isFinite(Date.parse(runtime.startedAt))).toBe(true);

    const pidFile = await fs.readFile(testServer.bridge.paths.pidFile, "utf8");
    expect(Number.parseInt(pidFile.trim(), 10)).toBe(process.pid);

    await removeRuntimeFiles(testServer.bridge, process.pid);
    await expect(fs.access(testServer.bridge.paths.runtime)).rejects.toThrow();
    await expect(fs.access(testServer.bridge.paths.pidFile)).rejects.toThrow();
  });

  it("never removes runtime files owned by another process", async () => {
    const testServer = await server();
    await fs.mkdir(path.dirname(testServer.bridge.paths.runtime), { recursive: true });
    await fs.writeFile(
      testServer.bridge.paths.runtime,
      JSON.stringify({ pid: process.pid + 1, port: 1 }),
      { mode: 0o600 },
    );
    await removeRuntimeFiles(testServer.bridge, process.pid);
    await expect(fs.access(testServer.bridge.paths.runtime)).resolves.toBeUndefined();
  });

  it("creates the home layout with restrictive permissions", async () => {
    const testServer = await server();
    const stateDir = testServer.bridge.paths.state;
    if (process.platform !== "win32") {
      const stateStat = await fs.stat(stateDir);
      expect(stateStat.mode & 0o777).toBe(0o700);
      const tokenStat = await fs.stat(testServer.bridge.cliTokenPath);
      expect(tokenStat.mode & 0o777).toBe(0o600);
    }
    const token = await testServer.bridge.readCliToken();
    expect(token.length).toBeGreaterThanOrEqual(40);

    const { body } = await testServer.cliJson<{ data: { code: string } }>("/v1/pairing-codes", {
      method: "POST",
      body: "{}",
    });
    expect(body.data.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    if (process.platform !== "win32") {
      const pairingStat = await fs.stat(testServer.bridge.paths.pairing);
      expect(pairingStat.mode & 0o777).toBe(0o600);
    }
    const pairing = await fs.readFile(testServer.bridge.paths.pairing, "utf8");
    expect(pairing).not.toContain(body.data.code.replace("-", ""));
  });
});
