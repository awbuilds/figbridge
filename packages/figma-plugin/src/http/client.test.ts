import { describe, expect, it, vi } from "vitest";
import { BridgeError } from "@figbridge/shared";
import type { Job } from "@figbridge/shared";
import { BridgeApi } from "./client";
import type { RawFetch, RawFetchInit } from "./fetch";

interface Captured {
  url: string;
  init?: RawFetchInit;
}

function response(status: number, body: unknown): Awaited<ReturnType<RawFetch>> {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "",
    text: async () => text,
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

function fetchQueue(items: Array<Awaited<ReturnType<RawFetch>> | Error>): {
  fetch: RawFetch;
  calls: Captured[];
} {
  const calls: Captured[] = [];
  let index = 0;
  const fetchImpl: RawFetch = async (url, init) => {
    calls.push({ url, init });
    const item = items[Math.min(index, items.length - 1)];
    index += 1;
    if (item instanceof Error) throw item;
    return item ?? response(204, null);
  };
  return { fetch: fetchImpl, calls };
}

const pairResponse = {
  protocolVersion: 1,
  serverVersion: "0.0.1",
  deviceId: "dev_12345678",
  deviceToken: "d".repeat(32),
  session: { sessionId: "ses_12345678", sessionToken: "s".repeat(32) },
  limits: {
    pollTimeoutMs: 25_000,
    jobTimeoutMs: 30_000,
    maxArtifactBytes: 67_108_864,
    maxQueueSize: 256,
  },
};

const pairRequest = {
  code: "ABCD1234",
  protocolVersion: 1,
  pluginVersion: "0.0.1",
  deviceName: "Figma Desktop",
  document: {
    localId: "doc_12345678",
    name: "Doc",
    pageCount: 1,
    pages: [{ id: "0:1", name: "Page 1", index: 0, isCurrent: true }],
    currentPageId: "0:1",
    currentPageName: "Page 1",
  },
};

async function expectCode(run: Promise<unknown>, code: string): Promise<BridgeError> {
  try {
    await run;
  } catch (error) {
    expect(error).toBeInstanceOf(BridgeError);
    expect((error as BridgeError).code).toBe(code);
    return error as BridgeError;
  }
  throw new Error(`Expected BridgeError ${code}`);
}

describe("BridgeApi pairing", () => {
  it("posts the pair request without any bearer token", async () => {
    const { fetch, calls } = fetchQueue([response(200, pairResponse)]);
    const api = new BridgeApi("http://127.0.0.1:3846", { fetchImpl: fetch });

    const result = await api.pair(pairRequest);

    expect(result.deviceToken).toBe(pairResponse.deviceToken);
    expect(calls[0]?.url).toBe("http://127.0.0.1:3846/v1/plugin/pair");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.signal).toBeUndefined();
    expect(calls[0]?.init?.headers?.Authorization).toBeUndefined();
    expect(JSON.parse(String(calls[0]?.init?.body))).toMatchObject({
      code: "ABCD1234",
      protocolVersion: 1,
    });
  });

  it("stops on a protocol mismatch instead of retrying", async () => {
    const { fetch } = fetchQueue([response(200, { ...pairResponse, protocolVersion: 2 })]);
    const api = new BridgeApi("http://127.0.0.1:3846", { fetchImpl: fetch });

    const error = await expectCode(api.pair(pairRequest), "PROTOCOL_MISMATCH");
    expect(error.details).toMatchObject({ pluginProtocolVersion: 1, serverProtocolVersion: 2 });
  });

  it("rejects a malformed pair response", async () => {
    const { fetch } = fetchQueue([response(200, { protocolVersion: 1 })]);
    const api = new BridgeApi("http://127.0.0.1:3846", { fetchImpl: fetch });
    await expectCode(api.pair(pairRequest), "VALIDATION_FAILED");
  });
});

describe("BridgeApi polling", () => {
  it("returns null for 204 and the job for 200", async () => {
    const job: Job = {
      id: "job_12345678",
      sessionId: "ses_12345678",
      documentId: "doc_12345678",
      type: "document.info",
      createdAt: "2026-12-07T10:00:00.000Z",
      deadlineAt: "2026-12-07T10:00:30.000Z",
      attempt: 0,
    };
    const { fetch, calls } = fetchQueue([response(204, ""), response(200, job)]);
    const api = new BridgeApi("http://127.0.0.1:3846", { fetchImpl: fetch });

    await expect(api.pollJobs("session-token", 25_000)).resolves.toBeNull();
    await expect(api.pollJobs("session-token", 25_000)).resolves.toEqual(job);
    expect(calls[0]?.url).toContain("waitMs=25000");
    expect(calls[0]?.init?.headers?.Authorization).toBe("Bearer session-token");
  });

  it("maps a 401 error envelope to UNAUTHORIZED", async () => {
    const { fetch } = fetchQueue([
      response(401, {
        ok: false,
        error: { code: "SESSION_REVOKED", message: "Session revoked.", retryable: false },
      }),
    ]);
    const api = new BridgeApi("http://127.0.0.1:3846", { fetchImpl: fetch });
    const error = await expectCode(api.pollJobs("session-token"), "SESSION_REVOKED");
    expect(error.message).toBe("Session revoked.");
  });

  it("classifies network failures as retryable SERVER_UNAVAILABLE", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const api = new BridgeApi("http://127.0.0.1:3846", { fetchImpl });
    const error = await expectCode(api.pollJobs("session-token", 1_000), "SERVER_UNAVAILABLE");
    expect(error.retryable).toBe(true);
    expect(error.message).toContain("figbridge start");
  });

  it("rejects a job that is not valid protocol v1", async () => {
    const { fetch } = fetchQueue([response(200, { id: "job_12345678", type: "document.info" })]);
    const api = new BridgeApi("http://127.0.0.1:3846", { fetchImpl: fetch });
    await expectCode(api.pollJobs("session-token"), "VALIDATION_FAILED");
  });
});

describe("BridgeApi artifacts and results", () => {
  it("uploads raw bytes with the artifact headers and session bearer token", async () => {
    const { fetch, calls } = fetchQueue([response(204, "")]);
    const api = new BridgeApi("http://127.0.0.1:3846", { fetchImpl: fetch });

    await api.uploadArtifact("session-token", "job_12345678", {
      id: "export",
      name: "preview.png",
      kind: "png",
      mime: "image/png",
      bytes: new Uint8Array([1, 2, 3]),
    });

    expect(calls[0]?.url).toBe(
      "http://127.0.0.1:3846/v1/plugin/jobs/job_12345678/artifacts/export",
    );
    expect(calls[0]?.init?.headers).toMatchObject({
      Authorization: "Bearer session-token",
      "X-FigBridge-Artifact-Name": "preview.png",
      "X-FigBridge-Artifact-Kind": "png",
      "X-FigBridge-Artifact-Mime": "image/png",
    });
    expect([...(calls[0]?.init?.body as Uint8Array)]).toEqual([1, 2, 3]);
  });

  it("posts a result body", async () => {
    const { fetch, calls } = fetchQueue([response(200, { ok: true })]);
    const api = new BridgeApi("http://127.0.0.1:3846", { fetchImpl: fetch });

    await api.postResult("session-token", { jobId: "job_12345678", status: "ok", payload: {} });

    expect(calls[0]?.url).toBe("http://127.0.0.1:3846/v1/plugin/jobs/job_12345678/result");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      jobId: "job_12345678",
      status: "ok",
      payload: {},
    });
  });
});
