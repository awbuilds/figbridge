import { afterEach, describe, expect, it } from "vitest";
import type { Job } from "@figbridge/shared";
import { FakePlugin, ManualPlugin } from "./support/fake-plugin.js";
import { sampleDocument } from "./support/fixtures.js";
import { cleanupServers, startTestServer, type TestServer } from "./support/server.js";

const servers: TestServer[] = [];

async function server(options: Parameters<typeof startTestServer>[0] = {}): Promise<TestServer> {
  const started = await startTestServer(options);
  servers.push(started);
  return started;
}

afterEach(async () => {
  await cleanupServers(servers);
});

async function createCode(testServer: TestServer): Promise<string> {
  const { body } = await testServer.cliJson<{ data: { code: string } }>("/v1/pairing-codes", {
    method: "POST",
    body: "{}",
  });
  return body.data.code;
}

describe("long-poll", () => {
  it("returns 204 when no job is queued", async () => {
    const testServer = await server();
    const code = await createCode(testServer);
    const plugin = await FakePlugin.pair({ baseUrl: testServer.baseUrl, code });

    const started = Date.now();
    const response = await fetch(`${testServer.baseUrl}/v1/plugin/jobs?waitMs=100`, {
      headers: { authorization: `Bearer ${plugin.sessionToken}` },
    });
    expect(response.status).toBe(204);
    expect((await response.text()).length).toBe(0);
    expect(Date.now() - started).toBeGreaterThanOrEqual(40);
  });

  it("delivers a job and accepts its result", async () => {
    const testServer = await server();
    const code = await createCode(testServer);
    const plugin = await FakePlugin.pair({ baseUrl: testServer.baseUrl, code });
    plugin.on("document.info", async () => ({
      payload: {
        ...sampleDocument(),
        editorType: "figma",
        selection: [],
        pluginVersion: "0.0.1",
      },
    }));
    plugin.start(200);

    const { status, body } = await testServer.cliJson<{ ok: boolean; data: { name: string } }>(
      "/v1/document",
    );
    expect(status).toBe(200);
    expect(body.data.name).toBe("Test Document");
    expect(plugin.handled.map((job) => job.type)).toContain("document.info");
    expect(plugin.errors).toEqual([]);
    await plugin.stop();
  });

  it("refreshes the heartbeat on every poll", async () => {
    const testServer = await server();
    const code = await createCode(testServer);
    const plugin = await FakePlugin.pair({ baseUrl: testServer.baseUrl, code });
    plugin.start(100);
    await plugin.waitFor(() => (plugin.handled.length >= 0 ? true : null), 2_000);
    await new Promise((resolve) => setTimeout(resolve, 150));

    const sessions = await testServer.cliJson<{ data: Array<{ state: string }> }>("/v1/sessions");
    expect(sessions.body.data[0]?.state).toBe("online");
    await plugin.stop();
  });
});

describe("queue limits and deadlines", () => {
  it("fails a job that the plugin never answers", async () => {
    const testServer = await server({ timings: { jobTimeoutMs: 300 } });
    const code = await createCode(testServer);
    await FakePlugin.pair({ baseUrl: testServer.baseUrl, code });

    const { status, body } = await testServer.cliJson<{ error: { code: string } }>("/v1/document");
    expect(status).toBe(504);
    expect(body.error.code).toBe("JOB_TIMEOUT");
  });

  it("rejects new jobs when the queue is full", async () => {
    const testServer = await server({ limits: { maxQueueSize: 2 } });
    const code = await createCode(testServer);
    await FakePlugin.pair({ baseUrl: testServer.baseUrl, code });

    const pending = [
      testServer.cliJson("/v1/document").catch(() => undefined),
      testServer.cliJson("/v1/pages").catch(() => undefined),
    ];
    await new Promise((resolve) => setTimeout(resolve, 60));
    const { status, body } = await testServer.cliJson<{ error: { code: string } }>("/v1/selection");
    expect(status).toBe(503);
    expect(body.error.code).toBe("QUEUE_FULL");
    await Promise.allSettled(pending);
  });

  it("rejects result messages for unknown jobs", async () => {
    const testServer = await server();
    const code = await createCode(testServer);
    const plugin = await ManualPlugin.pair({ baseUrl: testServer.baseUrl, code });
    const response = await plugin.result({
      jobId: "job_aaaaaaaaaaaaaaaa",
      status: "ok",
      payload: {},
    });
    expect(response.status).toBe(404);
  });

  it("rejects work for an offline session", async () => {
    const testServer = await server({ timings: { heartbeatTimeoutMs: 150, staleSessionMs: 400 } });
    const code = await createCode(testServer);
    const plugin = await ManualPlugin.pair({ baseUrl: testServer.baseUrl, code });
    await new Promise((resolve) => setTimeout(resolve, 250));

    const { status, body } = await testServer.cliJson<{ error: { code: string } }>(
      `/v1/document?session=${plugin.sessionId}`,
    );
    expect(status).toBe(409);
    expect(body.error.code).toBe("PLUGIN_OFFLINE");
  });
});

describe("artifact uploads", () => {
  async function startManualJob(
    testServer: TestServer,
    plugin: ManualPlugin,
  ): Promise<{ job: Job; pending: Promise<{ status: number; body: unknown }> }> {
    const pending = testServer.cliJson<{ ok: boolean; data: unknown }>("/v1/document", {
      headers: { authorization: `Bearer ${testServer.cliToken}` },
    });
    const job = await plugin.poll(1_000);
    if (job === null) throw new Error("no job delivered");
    return { job, pending: pending as Promise<{ status: number; body: unknown }> };
  }

  it("streams, hashes and commits an artifact", async () => {
    const testServer = await server();
    const code = await createCode(testServer);
    const plugin = await ManualPlugin.pair({ baseUrl: testServer.baseUrl, code });
    const { job, pending } = await startManualJob(testServer, plugin);

    const body = new Uint8Array([1, 2, 3, 4, 5]);
    const uploaded = await plugin.upload(job.id, {
      artifactId: "blob",
      name: "blob.bin",
      kind: "other",
      mime: "application/octet-stream",
      body,
    });
    expect(uploaded.status).toBe(200);
    const ack = JSON.parse(uploaded.body) as { sha256: string; size: number };
    expect(ack.size).toBe(5);
    expect(ack.sha256).toMatch(/^[a-f0-9]{64}$/);

    const result = await plugin.result({
      jobId: job.id,
      status: "ok",
      payload: { hello: "world" },
      artifacts: [
        { id: "blob", name: "blob.bin", kind: "other", mime: "application/octet-stream", size: 5 },
      ],
    });
    expect(result.status).toBe(200);

    const response = await pending;
    expect(response.status).toBe(200);
    expect((response.body as { data: unknown }).data).toEqual({ hello: "world" });
  });

  it("rejects a duplicate artifact id", async () => {
    const testServer = await server();
    const code = await createCode(testServer);
    const plugin = await ManualPlugin.pair({ baseUrl: testServer.baseUrl, code });
    const { job, pending } = await startManualJob(testServer, plugin);

    const artifact = {
      artifactId: "dupe",
      name: "dupe.bin",
      kind: "other" as const,
      mime: "application/octet-stream",
      body: new Uint8Array([1]),
    };
    expect((await plugin.upload(job.id, artifact)).status).toBe(200);
    const second = await plugin.upload(job.id, artifact);
    expect(second.status).toBe(400);

    await plugin.result({ jobId: job.id, status: "cancelled" });
    await pending;
  });

  it("rejects a declared digest that does not match", async () => {
    const testServer = await server();
    const code = await createCode(testServer);
    const plugin = await ManualPlugin.pair({ baseUrl: testServer.baseUrl, code });
    const { job, pending } = await startManualJob(testServer, plugin);

    await plugin.upload(job.id, {
      artifactId: "export",
      name: "export.bin",
      kind: "png",
      mime: "image/png",
      body: new Uint8Array([9, 9, 9]),
    });
    const mismatch = await plugin.result({
      jobId: job.id,
      status: "ok",
      payload: {},
      artifacts: [
        {
          id: "export",
          name: "export.bin",
          kind: "png",
          mime: "image/png",
          size: 3,
          sha256: "0".repeat(64),
        },
      ],
    });
    expect(mismatch.status).toBe(400);

    const resolved = await plugin.result({
      jobId: job.id,
      status: "ok",
      payload: {},
      artifacts: [{ id: "export", name: "export.bin", kind: "png", mime: "image/png", size: 3 }],
    });
    expect(resolved.status).toBe(200);
    expect((await pending).status).toBe(200);
  });

  it("rejects a result that declares an artifact that was never uploaded", async () => {
    const testServer = await server();
    const code = await createCode(testServer);
    const plugin = await ManualPlugin.pair({ baseUrl: testServer.baseUrl, code });
    const { job, pending } = await startManualJob(testServer, plugin);

    const response = await plugin.result({
      jobId: job.id,
      status: "ok",
      payload: {},
      artifacts: [{ id: "missing", name: "x", kind: "png", mime: "image/png", size: 1 }],
    });
    expect(response.status).toBe(400);
    await plugin.result({ jobId: job.id, status: "cancelled" });
    await pending;
  });

  it("rejects artifact ids that try to traverse the filesystem", async () => {
    const testServer = await server();
    const code = await createCode(testServer);
    const plugin = await ManualPlugin.pair({ baseUrl: testServer.baseUrl, code });
    const { job, pending } = await startManualJob(testServer, plugin);

    for (const artifactId of ["..%2F..%2Fetc%2Fpasswd", "%2e%2e%2fevil", "UPPER"]) {
      const response = await fetch(
        `${testServer.baseUrl}/v1/plugin/jobs/${job.id}/artifacts/${artifactId}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${plugin.sessionToken}`,
            "content-type": "application/octet-stream",
            "x-figbridge-artifact-name": "evil",
            "x-figbridge-artifact-kind": "other",
            "x-figbridge-artifact-mime": "application/octet-stream",
          },
          body: new Uint8Array([1]),
        },
      );
      expect(response.status).toBe(400);
    }
    await plugin.result({ jobId: job.id, status: "cancelled" });
    await pending;
  });

  it("enforces the artifact byte cap", async () => {
    const testServer = await server({ limits: { maxArtifactBytes: 512 } });
    const code = await createCode(testServer);
    const plugin = await ManualPlugin.pair({ baseUrl: testServer.baseUrl, code });
    const { job, pending } = await startManualJob(testServer, plugin);

    const response = await fetch(
      `${testServer.baseUrl}/v1/plugin/jobs/${job.id}/artifacts/oversize`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${plugin.sessionToken}`,
          "content-type": "application/octet-stream",
          "x-figbridge-artifact-name": "oversize.bin",
          "x-figbridge-artifact-kind": "other",
          "x-figbridge-artifact-mime": "application/octet-stream",
        },
        body: new Uint8Array(1_024),
      },
    );
    expect(response.status).toBe(413);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("BODY_TOO_LARGE");
    await plugin.result({ jobId: job.id, status: "cancelled" });
    await pending;
  });

  it("rejects uploads for a job owned by another session", async () => {
    const testServer = await server();
    const first = await ManualPlugin.pair({
      baseUrl: testServer.baseUrl,
      code: await createCode(testServer),
      deviceName: "First",
    });
    const second = await ManualPlugin.pair({
      baseUrl: testServer.baseUrl,
      code: await createCode(testServer),
      deviceName: "Second",
    });

    const pending = testServer.cliJson(`/v1/document?session=${first.sessionId}`);
    const job = await first.poll(1_000);
    expect(job).not.toBeNull();
    if (job === null) return;

    const response = await second.upload(job.id, {
      artifactId: "blob",
      name: "blob.bin",
      kind: "other",
      mime: "application/octet-stream",
      body: new Uint8Array([1]),
    });
    expect(response.status).toBe(404);

    await first.result({ jobId: job.id, status: "cancelled" });
    await pending;
  });

  it("rejects non-binary content types and invalid metadata", async () => {
    const testServer = await server();
    const code = await createCode(testServer);
    const plugin = await ManualPlugin.pair({ baseUrl: testServer.baseUrl, code });
    const { job, pending } = await startManualJob(testServer, plugin);

    const wrongType = await plugin.upload(job.id, {
      artifactId: "text",
      name: "text.txt",
      kind: "other",
      mime: "text/plain",
      body: new Uint8Array([1]),
      contentType: "text/plain",
    });
    expect(wrongType.status).toBe(400);

    const missingHeaders = await fetch(
      `${testServer.baseUrl}/v1/plugin/jobs/${job.id}/artifacts/headers`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${plugin.sessionToken}`,
          "content-type": "application/octet-stream",
        },
        body: new Uint8Array([1]),
      },
    );
    expect(missingHeaders.status).toBe(400);

    const badKind = await fetch(`${testServer.baseUrl}/v1/plugin/jobs/${job.id}/artifacts/kind`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${plugin.sessionToken}`,
        "content-type": "application/octet-stream",
        "x-figbridge-artifact-name": "x.bin",
        "x-figbridge-artifact-kind": "potato",
        "x-figbridge-artifact-mime": "application/octet-stream",
      },
      body: new Uint8Array([1]),
    });
    expect(badKind.status).toBe(400);

    await plugin.result({ jobId: job.id, status: "cancelled" });
    await pending;
  });
});
