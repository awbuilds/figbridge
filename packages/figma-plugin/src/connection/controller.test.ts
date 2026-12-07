import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeError, DEFAULT_POLL_TIMEOUT_MS } from "@figbridge/shared";
import type { ConnectResponse, PairResponse } from "@figbridge/shared";
import { BridgeController } from "./controller";
import { BridgeApi } from "../http/client";
import { DeviceStore, type StorageLike } from "../session/storage";
import { DEVICE_STORAGE_KEY } from "../constants";
import type { PluginEnv } from "../env";
import type { UiState } from "../protocol/ui";
import { fake, makePage } from "../testing/mocks";

const NOW = new Date("2026-12-07T10:00:00.000Z");
const TOKEN = "d".repeat(32);

const limits = {
  pollTimeoutMs: DEFAULT_POLL_TIMEOUT_MS,
  jobTimeoutMs: 30_000,
  maxArtifactBytes: 67_108_864,
  maxQueueSize: 256,
};

const pairResponse: PairResponse = {
  protocolVersion: 1,
  serverVersion: "0.0.1",
  deviceId: "dev_12345678",
  deviceToken: TOKEN,
  session: { sessionId: "ses_12345678", sessionToken: "s".repeat(32) },
  limits,
};

const connectResponse: ConnectResponse = {
  protocolVersion: 1,
  serverVersion: "0.0.1",
  session: { sessionId: "ses_87654321", sessionToken: "t".repeat(32) },
  limits,
};

function memoryStorage(): { storage: StorageLike; memory: Map<string, unknown> } {
  const memory = new Map<string, unknown>();
  return {
    memory,
    storage: {
      getAsync: async (key: string) => memory.get(key),
      setAsync: async (key: string, value: unknown) => {
        memory.set(key, value);
      },
      deleteAsync: async (key: string) => {
        memory.delete(key);
      },
    },
  };
}

function testEnv(): PluginEnv {
  const page = makePage({ id: "0:1", name: "Page 1" });
  return fake<PluginEnv>({
    root: { name: "Test document", children: [page] },
    currentPage: page,
    editorType: "figma",
    fileKey: undefined,
  });
}

function api(overrides: Partial<BridgeApi>): BridgeApi {
  return fake<BridgeApi>({
    pair: async () => pairResponse,
    connect: async () => connectResponse,
    pollJobs: async () => null,
    heartbeat: async () => undefined,
    uploadArtifact: async () => undefined,
    postResult: async () => undefined,
    ...overrides,
  });
}

interface Harness {
  controller: BridgeController;
  states: UiState[];
  memory: Map<string, unknown>;
}

function harness(options: {
  apiFactory?: (serverUrl: string) => BridgeApi;
  sleep?: (ms: number) => Promise<void>;
  stored?: boolean;
}): Harness {
  const { storage, memory } = memoryStorage();
  if (options.stored !== false) {
    memory.set(DEVICE_STORAGE_KEY, {
      serverUrl: "http://127.0.0.1:3846",
      deviceToken: TOKEN,
      deviceId: "dev_12345678",
      pairedAt: NOW.toISOString(),
      pluginVersion: "0.0.1",
    });
  }
  const states: UiState[] = [];

  const controller = new BridgeController({
    env: testEnv(),
    store: new DeviceStore(storage),
    apiFactory: options.apiFactory ?? (() => api({})),
    onState: (state) => states.push(state),
    now: () => NOW,
    random: () => 0.5,
    sleep: options.sleep ?? (async () => undefined),
  });

  return { controller, states, memory };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("BridgeController pairing", () => {
  it("stores the device token, not the session token, and comes online", async () => {
    const { controller, states, memory } = harness({ stored: false });

    await controller.pair("127.0.0.1:3846", "ABCD1234");
    controller.stop();

    const stored = memory.get(DEVICE_STORAGE_KEY) as Record<string, unknown>;
    expect(stored).toMatchObject({
      serverUrl: "http://127.0.0.1:3846",
      deviceToken: TOKEN,
      deviceId: "dev_12345678",
      pluginVersion: "0.0.1",
    });
    expect(stored.sessionToken).toBeUndefined();
    expect(states.at(-1)?.connectionStatus).toBe("online");
    expect(states.at(-1)?.hasDeviceToken).toBe(true);
  });

  it("rejects a non-loopback URL without contacting the bridge", async () => {
    const apiFactory = vi.fn(() => api({}));
    const { controller, states } = harness({ apiFactory, stored: false });

    await controller.pair("http://example.com:3846", "ABCD1234");
    controller.stop();

    expect(apiFactory).not.toHaveBeenCalled();
    expect(states.at(-1)?.connectionStatus).toBe("pairing_required");
    expect(states.at(-1)?.errorMessage).toContain("FORBIDDEN");
  });

  it("stops on a protocol mismatch and keeps the versions for the UI", async () => {
    const mismatch = new BridgeError("PROTOCOL_MISMATCH", "Plugin protocol 1, server protocol 2.", {
      details: { pluginProtocolVersion: 1, serverProtocolVersion: 2 },
    });
    const { controller, states, memory } = harness({
      stored: false,
      apiFactory: () =>
        api({
          pair: async () => {
            throw mismatch;
          },
        }),
    });

    await controller.pair("127.0.0.1:3846", "ABCD1234");
    controller.stop();

    const state = states.at(-1);
    expect(state?.connectionStatus).toBe("protocol_mismatch");
    expect(state?.protocolMessage).toContain("protocol 2");
    expect(memory.has(DEVICE_STORAGE_KEY)).toBe(false);
  });

  it("clears local pairing on disconnect", async () => {
    const { controller, memory, states } = harness({ stored: false });
    await controller.pair("127.0.0.1:3846", "ABCD1234");
    await controller.disconnect("forget");
    controller.stop();

    expect(memory.has(DEVICE_STORAGE_KEY)).toBe(false);
    expect(states.at(-1)?.connectionStatus).toBe("pairing_required");
    expect(states.at(-1)?.hasDeviceToken).toBe(false);
  });
});

describe("BridgeController reconnection", () => {
  it("backs off 1s, 2s, 4s, 8s while the server is unreachable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const delays: number[] = [];
    let controllerRef: BridgeController | undefined;
    const done = new Promise<void>((resolve) => {
      const sleep = async (ms: number): Promise<void> => {
        delays.push(ms);
        if (delays.length >= 4) {
          controllerRef?.stop();
          resolve();
        }
        await Promise.resolve();
      };
      const created = harness({
        apiFactory: () =>
          api({
            connect: async () => {
              throw new BridgeError("SERVER_UNAVAILABLE", "No server.", { retryable: true });
            },
          }),
        sleep,
      });
      controllerRef = created.controller;
    });

    await controllerRef?.start();
    await done;

    expect(delays.slice(0, 4)).toEqual([1_000, 2_000, 4_000, 8_000]);
  });

  it("reconnects with the stored device after a revoked session", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    let connects = 0;
    let polls = 0;
    let stop: () => void = () => undefined;

    const created = harness({
      apiFactory: () =>
        api({
          connect: async () => {
            connects += 1;
            return connectResponse;
          },
          pollJobs: async () => {
            polls += 1;
            if (polls === 1) {
              throw new BridgeError("SESSION_REVOKED", "Session revoked.");
            }
            stop();
            return null;
          },
        }),
    });
    stop = () => created.controller.stop();

    await created.controller.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    created.controller.stop();

    expect(connects).toBeGreaterThanOrEqual(2);
    expect(created.states.some((state) => state.connectionStatus === "reconnecting")).toBe(true);
  });

  it("clears the device when the bridge reports DEVICE_REVOKED", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const created = harness({
      apiFactory: () =>
        api({
          connect: async () => {
            throw new BridgeError("DEVICE_REVOKED", "Device revoked.");
          },
        }),
    });

    await created.controller.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    created.controller.stop();

    expect(created.memory.has(DEVICE_STORAGE_KEY)).toBe(false);
    expect(created.states.at(-1)?.connectionStatus).toBe("revoked");
  });
});
