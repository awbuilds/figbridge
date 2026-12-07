import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBridgeServer, type BridgeApp, type BridgeServerOptions } from "../../src/index.js";

export interface TestServer {
  bridge: BridgeApp;
  home: string;
  baseUrl: string;
  cliToken: string;
  cli(pathname: string, init?: RequestInit): Promise<Response>;
  cliJson<T = unknown>(
    pathname: string,
    init?: RequestInit,
  ): Promise<{ status: number; headers: Headers; body: T }>;
  cleanup(): Promise<void>;
}

const DEFAULT_TIMINGS: NonNullable<BridgeServerOptions["timings"]> = {
  pollTimeoutMs: 1_000,
  minPollTimeoutMs: 25,
  maxPollTimeoutMs: 5_000,
  jobTimeoutMs: 2_000,
  exportItemTimeoutMs: 5_000,
  heartbeatTimeoutMs: 1_500,
  staleSessionMs: 4_000,
  sessionRetentionMs: 60_000,
  pairingTtlMs: 60_000,
};

/**
 * Closes every server before deleting any home directory. Two servers in one
 * test can share a home, and deleting it while the other is still flushing a
 * cache index produces spurious ENOTEMPTY errors.
 */
export async function cleanupServers(servers: TestServer[]): Promise<void> {
  const pending = servers.splice(0);
  await Promise.allSettled(pending.map((started) => started.bridge.close()));
  for (const started of pending) {
    // A disconnected long-poll can still finish a heartbeat write while the
    // directory is being removed; fs.rm retries transient ENOTEMPTY errors.
    await fs.rm(started.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
}

export async function startTestServer(options: BridgeServerOptions = {}): Promise<TestServer> {
  const home = options.home ?? (await fs.mkdtemp(path.join(os.tmpdir(), "figbridge-test-")));
  const bridge = await createBridgeServer({
    logs: false,
    ...options,
    home,
    port: options.port ?? 0,
    timings: { ...DEFAULT_TIMINGS, ...options.timings },
  });
  const listen = await bridge.listen();
  const cliToken = await bridge.readCliToken();
  const baseUrl = `http://127.0.0.1:${listen.port}`;

  const cli = async (pathname: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    if (!headers.has("authorization")) headers.set("authorization", `Bearer ${cliToken}`);
    if (init.body !== undefined && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    return fetch(`${baseUrl}${pathname}`, { ...init, headers });
  };

  const cliJson = async <T = unknown>(
    pathname: string,
    init: RequestInit = {},
  ): Promise<{ status: number; headers: Headers; body: T }> => {
    const response = await cli(pathname, init);
    const text = await response.text();
    const body = text.length === 0 ? (null as T) : (JSON.parse(text) as T);
    return { status: response.status, headers: response.headers, body };
  };

  return {
    bridge,
    home,
    baseUrl,
    cliToken,
    cli,
    cliJson,
    cleanup: async () => {
      await bridge.close();
      await fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    },
  };
}
