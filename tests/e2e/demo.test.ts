import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBridgeServer, type BridgeApp } from "@figbridge/bridge-server";
import { loadDemoAssets, startMockPlugin, type MockPluginHandle } from "../support/mock-plugin";

const exec = promisify(execFile);
const repoRoot = path.resolve(import.meta.dirname, "../..");
const cli = path.join(repoRoot, "packages/cli/dist/index.js");

let home: string;
let bridge: BridgeApp | undefined;
let serverClosed = false;
let mock: MockPluginHandle | undefined;
let baseUrl: string;
let cliEnv: NodeJS.ProcessEnv;
let tempOut: string;

async function runCli(args: string[], options: { json?: boolean } = {}): Promise<unknown> {
  let result: { stdout: string; stderr: string };
  try {
    result = await exec(
      process.execPath,
      [cli, ...(options.json === false ? [] : ["--json"]), ...args],
      {
        env: cliEnv,
        timeout: 15_000,
        maxBuffer: 16 * 1024 * 1024,
      },
    );
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message?: string };
    throw new Error(
      `figbridge ${args.join(" ")} failed: ${failure.message ?? "unknown"}\nstdout:\n${failure.stdout ?? ""}\nstderr:\n${failure.stderr ?? ""}`,
      { cause: error },
    );
  }
  if (options.json === false) return result.stdout;
  if (result.stdout.trim().length === 0) return null;
  try {
    return JSON.parse(result.stdout) as unknown;
  } catch {
    throw new Error(
      `figbridge ${args.join(" ")} produced non-JSON stdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
  }
}

beforeAll(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "figbridge-e2e-"));
  tempOut = path.join(home, "out");
  bridge = await createBridgeServer({ home, port: 0, logs: false });
  const listen = await bridge.listen();
  baseUrl = `http://127.0.0.1:${listen.port}`;
  const token = await bridge.readCliToken();
  cliEnv = {
    ...process.env,
    FIGBRIDGE_HOME: home,
    FIGBRIDGE_SERVER_URL: baseUrl,
    FIGBRIDGE_TOKEN: token,
  };
  const assets = await loadDemoAssets(repoRoot);
  const connect = (await runCli(["connect"])) as { ok: boolean; data: { code: string } };
  expect(connect.ok).toBe(true);
  mock = await startMockPlugin({
    baseUrl,
    code: connect.data.code,
    cliToken: token,
    ...assets,
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const status = (await runCli(["status"])) as {
      data: { sessions: Array<{ state: string }> };
    };
    if (status.data.sessions.some((session) => session.state === "online")) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("mock plugin did not come online");
}, 60_000);

afterAll(async () => {
  mock?.stop();
  if (bridge !== undefined && !serverClosed) await bridge.close().catch(() => undefined);
  if (home && process.env.KEEP_E2E_HOME !== "1") await rm(home, { recursive: true, force: true });
  else if (home) console.log(`kept e2e home: ${home}`);
});

describe("figbridge end-to-end with a protocol-compatible mock plugin", () => {
  it("reports document, pages and screens", async () => {
    const document = (await runCli(["document"])) as {
      ok: boolean;
      data: { name: string; pageCount: number };
    };
    expect(document.ok).toBe(true);
    expect(document.data.name).toBe("Demo");
    expect(document.data.pageCount).toBe(1);

    const screens = (await runCli(["screens", "--all"])) as {
      ok: boolean;
      data: { screens: Array<{ id: string; name: string }> };
    };
    expect(screens.ok).toBe(true);
    expect(screens.data.screens.some((screen) => screen.id === "demo:1")).toBe(true);
  }, 30_000);

  it("exports a live PNG through the binary node route", async () => {
    const target = path.join(home, "online.png");
    await runCli(["screenshot", "demo:1", "--output", target], { json: false });
    const size = (await stat(target)).size;
    expect(size).toBeGreaterThan(1000);
  }, 30_000);

  it("exports a screen bundle with a deterministic spec", async () => {
    await runCli(["export-screen", "demo:1", "--output", tempOut, "--force"], { json: false });
    const spec = await readFile(path.join(tempOut, "spec.md"), "utf8");
    expect(spec).toContain("# Home");
    expect(spec).toContain("demo:1");
    expect(spec).toContain("Untrusted content");
    expect(spec).not.toContain("2026-12-07T");
    const preview = await stat(path.join(tempOut, "preview.png"));
    expect(preview.size).toBeGreaterThan(1000);
    const metadata = JSON.parse(await readFile(path.join(tempOut, "metadata.json"), "utf8")) as {
      nodeId: string;
      artifacts: unknown[];
    };
    expect(metadata.nodeId).toBe("demo:1");
    expect(metadata.artifacts.length).toBeGreaterThan(0);
  }, 60_000);

  it("supports offline reads after the plugin stops", async () => {
    console.log(`e2e home: ${home}`);
    mock?.stop();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const screens = (await runCli(["screens", "--all", "--offline"])) as {
      ok: boolean;
      meta?: { source?: string };
      data: { screens: Array<{ id: string }> };
    };
    expect(screens.ok).toBe(true);
    expect(screens.meta?.source).toBe("cache");
    expect(screens.data.screens.some((screen) => screen.id === "demo:1")).toBe(true);

    const screenshot = path.join(home, "offline.png");
    await runCli(["screenshot", "demo:1", "--offline", "--output", screenshot], { json: false });
    expect((await stat(screenshot)).size).toBeGreaterThan(1000);
  }, 30_000);

  it("reads the cache with the server stopped", async () => {
    await bridge?.close();
    serverClosed = true;
    const screens = (await runCli(["screens", "--all", "--offline"])) as {
      ok: boolean;
      data: { screens: Array<{ id: string }> };
    };
    expect(screens.ok).toBe(true);
    expect(screens.data.screens.some((screen) => screen.id === "demo:1")).toBe(true);
  }, 30_000);
});
