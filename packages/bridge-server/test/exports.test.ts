import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ExportSession } from "@figbridge/shared";
import { FakePlugin, delay } from "./support/fake-plugin.js";
import {
  DESIGN_JSON,
  DOCUMENT_ID,
  PNG_BYTES,
  SUMMARY,
  SUPPLEMENT_JSON,
  jsonBytes,
  sampleDocument,
} from "./support/fixtures.js";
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

interface Harness {
  testServer: TestServer;
  plugin: FakePlugin;
  exportJobs: Array<{ nodeId: string; format: string }>;
  designJobs: number;
}

async function harness(
  options: {
    failNodes?: string[];
    slowMs?: number;
    distinctBytes?: boolean;
    testServerOptions?: Parameters<typeof startTestServer>[0];
  } = {},
): Promise<Harness> {
  const testServer = await server(options.testServerOptions);
  const { body } = await testServer.cliJson<{ data: { code: string } }>("/v1/pairing-codes", {
    method: "POST",
    body: "{}",
  });
  const plugin = await FakePlugin.pair({ baseUrl: testServer.baseUrl, code: body.data.code });
  const exportJobs: Array<{ nodeId: string; format: string }> = [];
  const state = { designJobs: 0 };
  const failNodes = new Set(options.failNodes ?? []);

  plugin
    .on("node.design", async ({ job }) => {
      if (job.type !== "node.design") return;
      state.designJobs += 1;
      if (failNodes.has(job.nodeId)) {
        return {
          status: "error",
          error: { code: "UNSUPPORTED_NODE", message: "Node cannot be exported as JSON." },
        };
      }
      return {
        payload: { summary: SUMMARY, unsupported: [] },
        artifacts: [
          {
            artifactId: "design",
            name: "design.json",
            kind: "design",
            mime: "application/json",
            body: jsonBytes(DESIGN_JSON),
          },
          {
            artifactId: "supplement",
            name: "supplement.json",
            kind: "supplement",
            mime: "application/json",
            body: jsonBytes(SUPPLEMENT_JSON),
          },
        ],
      };
    })
    .on("node.export", async ({ job }) => {
      if (job.type !== "node.export") return;
      exportJobs.push({ nodeId: job.nodeId, format: job.format });
      if (failNodes.has(job.nodeId)) {
        return {
          status: "error",
          error: { code: "UNSUPPORTED_NODE", message: "Node cannot be exported." },
        };
      }
      if (options.slowMs !== undefined) await delay(options.slowMs);
      const body =
        options.distinctBytes === true
          ? new Uint8Array([...new TextEncoder().encode(`${job.nodeId}:`), ...PNG_BYTES])
          : PNG_BYTES;
      return {
        payload: { format: job.format, scale: job.scale, width: 1, height: 1 },
        artifacts: [
          {
            artifactId: "export",
            name: `export.${job.format}`,
            kind: job.format,
            mime: "image/png",
            body,
          },
        ],
      };
    })
    .on("node.assets", async () => ({
      payload: { assets: [], skipped: [] },
      artifacts: [
        {
          artifactId: "asset-1",
          name: "logo.svg",
          kind: "asset",
          mime: "image/svg+xml",
          body: new TextEncoder().encode("<svg></svg>"),
        },
        {
          artifactId: "asset-2",
          name: "photo.png",
          kind: "asset",
          mime: "image/png",
          body: PNG_BYTES,
        },
      ],
    }));

  plugin.start(200);
  return {
    testServer,
    plugin,
    exportJobs,
    get designJobs() {
      return state.designJobs;
    },
  };
}

function isTerminal(session: ExportSession): boolean {
  return ["completed", "partial", "failed", "cancelled"].includes(session.status);
}

async function waitForExport(
  testServer: TestServer,
  exportId: string,
  timeoutMs = 10_000,
): Promise<ExportSession> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { status, body } = await testServer.cliJson<{ data: ExportSession }>(
      `/v1/exports/${exportId}`,
    );
    if (status !== 200) throw new Error(`export lookup failed: ${status}`);
    if (isTerminal(body.data)) return body.data;
    if (Date.now() >= deadline) throw new Error(`export did not finish: ${body.data.status}`);
    await delay(25);
  }
}

describe("export sessions", () => {
  it("exports design, supplement and png for each item", async () => {
    const { testServer, plugin } = await harness();
    const created = await testServer.cliJson<{ data: ExportSession }>("/v1/exports", {
      method: "POST",
      body: JSON.stringify({
        items: [
          { nodeId: "3:106", name: "Home", formats: ["json", "png"], options: { pngScale: 2 } },
          { nodeId: "3:200", name: "Settings", formats: ["json"] },
        ],
      }),
    });
    expect(created.status).toBe(200);
    expect(["queued", "running"]).toContain(created.body.data.status);
    expect(created.body.data.items).toHaveLength(2);

    const finished = await waitForExport(testServer, created.body.data.id);
    expect(finished.status).toBe("completed");
    expect(finished.progress.completed).toBe(2);

    const first = finished.items[0];
    expect(first?.status).toBe("completed");
    expect(first?.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(first?.artifacts.map((artifact) => artifact.id).sort()).toEqual([
      "a1-design",
      "a1-png",
      "a1-supplement",
    ]);
    expect(first?.summary).toEqual(SUMMARY);
    const png = first?.artifacts.find((artifact) => artifact.kind === "png");
    expect(png?.mime).toBe("image/png");
    expect(png?.size).toBe(PNG_BYTES.byteLength);

    const designArtifact = first?.artifacts.find((artifact) => artifact.kind === "design");
    const designDownload = await testServer.cli(
      `/v1/exports/${finished.id}/artifacts/${designArtifact?.id}`,
    );
    expect(designDownload.status).toBe(200);
    expect(designDownload.headers.get("content-type")).toBe("application/json");
    expect(designDownload.headers.get("x-figbridge-sha256")).toBe(designArtifact?.sha256);
    expect(await designDownload.json()).toEqual(DESIGN_JSON);

    const pngDownload = await testServer.cli(`/v1/exports/${finished.id}/artifacts/${png?.id}`);
    expect(pngDownload.status).toBe(200);
    expect(new Uint8Array(await pngDownload.arrayBuffer())).toEqual(PNG_BYTES);

    const stored = path.join(
      testServer.home,
      "cache",
      DOCUMENT_ID,
      "exports",
      `${finished.id}.json`,
    );
    await fs.access(stored);

    await plugin.stop();
    expect(plugin.errors).toEqual([]);
  });

  it("keeps per-item artifact ids and bytes distinct in a batch", async () => {
    const { testServer, plugin } = await harness({ distinctBytes: true });
    const created = await testServer.cliJson<{ data: ExportSession }>("/v1/exports", {
      method: "POST",
      body: JSON.stringify({
        items: [
          { id: "first", nodeId: "3:1", name: "First", formats: ["png"] },
          { id: "second", nodeId: "3:2", name: "Second", formats: ["png"] },
        ],
      }),
    });
    const finished = await waitForExport(testServer, created.body.data.id);
    expect(finished.status).toBe("completed");
    const ids = finished.items.map((item) => item.artifacts[0]?.id);
    expect(new Set(ids).size).toBe(2);
    for (const item of finished.items) {
      const artifact = item.artifacts.find((entry) => entry.kind === "png");
      expect(artifact).toBeDefined();
      const expected = new Uint8Array([
        ...new TextEncoder().encode(`${item.nodeId}:`),
        ...PNG_BYTES,
      ]);
      const response = await testServer.cli(`/v1/exports/${finished.id}/artifacts/${artifact?.id}`);
      expect(response.status).toBe(200);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(expected);
      expect(response.headers.get("x-figbridge-sha256")).toBe(artifact?.sha256);
    }
    await plugin.stop();
  });

  it("reuses cached format artifacts when the design fingerprint matches", async () => {
    const { testServer, plugin, exportJobs } = await harness();
    const request = {
      items: [{ id: "home", nodeId: "3:106", name: "Home", formats: ["json", "png"] }],
    };
    const first = await testServer.cliJson<{ data: ExportSession }>("/v1/exports", {
      method: "POST",
      body: JSON.stringify(request),
    });
    const finishedFirst = await waitForExport(testServer, first.body.data.id);
    const fingerprint = finishedFirst.items[0]?.fingerprint;
    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);

    const firstExportJobs = exportJobs.length;
    expect(firstExportJobs).toBe(1);

    const second = await testServer.cliJson<{ data: ExportSession }>("/v1/exports", {
      method: "POST",
      body: JSON.stringify({
        ...request,
        reuseFingerprints: { home: fingerprint },
      }),
    });
    const finishedSecond = await waitForExport(testServer, second.body.data.id);
    expect(finishedSecond.status).toBe("completed");
    expect(finishedSecond.items[0]?.reused).toContain("png");
    expect(exportJobs.length).toBe(firstExportJobs);
    expect(finishedSecond.items[0]?.artifacts.map((artifact) => artifact.id).sort()).toEqual([
      "a1-design",
      "a1-png",
      "a1-supplement",
    ]);

    await plugin.stop();
  });

  it("keeps going after a failed item and reports partial", async () => {
    const { testServer, plugin } = await harness({ failNodes: ["3:bad"] });
    const created = await testServer.cliJson<{ data: ExportSession }>("/v1/exports", {
      method: "POST",
      body: JSON.stringify({
        items: [
          { nodeId: "3:106", formats: ["png"] },
          { nodeId: "3:bad", formats: ["png"] },
          { nodeId: "3:200", formats: ["png"] },
        ],
      }),
    });
    const finished = await waitForExport(testServer, created.body.data.id);
    expect(finished.status).toBe("partial");
    expect(finished.progress.completed).toBe(2);
    expect(finished.progress.failed).toBe(1);
    expect(finished.items[1]?.error?.code).toBe("UNSUPPORTED_NODE");
    await plugin.stop();
  });

  it("stops on the first failure when continueOnError is false", async () => {
    const { testServer, plugin } = await harness({ failNodes: ["3:bad"] });
    const created = await testServer.cliJson<{ data: ExportSession }>("/v1/exports", {
      method: "POST",
      body: JSON.stringify({
        items: [
          { id: "bad", nodeId: "3:bad", formats: ["png"] },
          { id: "later", nodeId: "3:106", formats: ["png"] },
        ],
        options: { continueOnError: false },
      }),
    });
    const finished = await waitForExport(testServer, created.body.data.id);
    expect(finished.status).toBe("failed");
    expect(finished.items[0]?.status).toBe("failed");
    expect(finished.items[1]?.status).toBe("skipped");
    await plugin.stop();
  });

  it("cancels a running export", async () => {
    const { testServer, plugin } = await harness({ slowMs: 400 });
    const created = await testServer.cliJson<{ data: ExportSession }>("/v1/exports", {
      method: "POST",
      body: JSON.stringify({
        items: [
          { nodeId: "3:106", formats: ["png"] },
          { nodeId: "3:200", formats: ["png"] },
        ],
      }),
    });
    const exportId = created.body.data.id;

    const deadline = Date.now() + 3_000;
    for (;;) {
      const { body } = await testServer.cliJson<{ data: ExportSession }>(`/v1/exports/${exportId}`);
      if (body.data.items[0]?.status === "running") break;
      if (Date.now() >= deadline) throw new Error("export never started");
      await delay(20);
    }

    const cancelled = await testServer.cliJson<{ data: ExportSession }>(
      `/v1/exports/${exportId}/cancel`,
      { method: "POST" },
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe("cancelled");

    const finished = await waitForExport(testServer, exportId);
    expect(finished.status).toBe("cancelled");
    expect(finished.items.every((item) => item.status === "cancelled")).toBe(true);
    await plugin.stop();
  });

  it("exports assets as separate artifacts", async () => {
    const { testServer, plugin } = await harness();
    const created = await testServer.cliJson<{ data: ExportSession }>("/v1/exports", {
      method: "POST",
      body: JSON.stringify({ items: [{ nodeId: "3:106", formats: ["assets"] }] }),
    });
    const finished = await waitForExport(testServer, created.body.data.id);
    expect(finished.status).toBe("completed");
    const ids = finished.items[0]?.artifacts.map((artifact) => artifact.id);
    expect(ids).toEqual(["a1-asset-1", "a1-asset-2"]);
    expect(finished.items[0]?.artifacts[0]?.name).toBe("logo.svg");
    await plugin.stop();
  });

  it("rejects duplicate item ids and a mismatched document", async () => {
    const { testServer, plugin } = await harness();
    const duplicate = await testServer.cliJson<{ error: { code: string } }>("/v1/exports", {
      method: "POST",
      body: JSON.stringify({
        items: [
          { id: "same", nodeId: "3:106", formats: ["png"] },
          { id: "same", nodeId: "3:200", formats: ["png"] },
        ],
      }),
    });
    expect(duplicate.status).toBe(400);
    expect(duplicate.body.error.code).toBe("BAD_REQUEST");

    const wrongDocument = await testServer.cliJson<{ error: { code: string } }>("/v1/exports", {
      method: "POST",
      body: JSON.stringify({
        documentId: "doc_ffffffffffffffff",
        items: [{ nodeId: "3:106", formats: ["png"] }],
      }),
    });
    expect(wrongDocument.status).toBe(400);
    await plugin.stop();
  });

  it("returns 404 for unknown exports and artifacts", async () => {
    const { testServer, plugin } = await harness();
    const missingExport = await testServer.cliJson<{ error: { code: string } }>(
      "/v1/exports/exp_aaaaaaaaaaaaaaaa",
    );
    expect(missingExport.status).toBe(404);

    const created = await testServer.cliJson<{ data: ExportSession }>("/v1/exports", {
      method: "POST",
      body: JSON.stringify({ items: [{ nodeId: "3:106", formats: ["png"] }] }),
    });
    const finished = await waitForExport(testServer, created.body.data.id);
    const missingArtifact = await testServer.cliJson<{ error: { code: string } }>(
      `/v1/exports/${finished.id}/artifacts/svg`,
    );
    expect(missingArtifact.status).toBe(404);
    await plugin.stop();
  });

  it("marks a session left running by a restart as failed", async () => {
    const testServer = await server();
    const documentId = sampleDocument().localId;
    const exportsDir = path.join(testServer.home, "cache", documentId, "exports");
    await fs.mkdir(exportsDir, { recursive: true });
    const exportId = "exp_0123456789abcdef";
    const session = {
      id: exportId,
      documentId,
      sessionId: "ses_0123456789abcdef",
      status: "running",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      items: [
        {
          id: "item-1",
          nodeId: "3:106",
          status: "running",
          artifacts: [],
        },
      ],
      progress: {
        total: 1,
        queued: 0,
        running: 1,
        completed: 0,
        skipped: 0,
        failed: 0,
        cancelled: 0,
      },
    };
    await fs.writeFile(path.join(exportsDir, `${exportId}.json`), JSON.stringify(session), "utf8");

    await testServer.bridge.close();
    const restarted = await startTestServer({ home: testServer.home });
    servers.push(restarted);

    const { status, body } = await restarted.cliJson<{ data: ExportSession }>(
      `/v1/exports/${exportId}`,
    );
    expect(status).toBe(200);
    expect(body.data.status).toBe("failed");
    expect(body.data.items[0]?.status).toBe("failed");
    expect(body.data.items[0]?.error?.retryable).toBe(true);
  });

  it("rejects a shutdown while work is queued without crashing", async () => {
    const { testServer, plugin } = await harness({ slowMs: 200 });
    const created = await testServer.cliJson<{ data: ExportSession }>("/v1/exports", {
      method: "POST",
      body: JSON.stringify({ items: [{ nodeId: "3:106", formats: ["png"] }] }),
    });
    const finished = await waitForExport(testServer, created.body.data.id);
    expect(finished.status).toBe("completed");

    await plugin.stop();
    await testServer.bridge.close();
    const status = await testServer.cliJson("/v1/status").catch(() => null);
    expect(status).toBeNull();
  });
});
