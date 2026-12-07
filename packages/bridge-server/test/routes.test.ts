import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakePlugin } from "./support/fake-plugin.js";
import {
  DESIGN_JSON,
  DOCUMENT_ID,
  PNG_BYTES,
  SCREENS,
  SECTIONS,
  SUMMARY,
  SUPPLEMENT_JSON,
  SVG_BYTES,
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

async function createCode(testServer: TestServer): Promise<string> {
  const { body } = await testServer.cliJson<{ data: { code: string } }>("/v1/pairing-codes", {
    method: "POST",
    body: "{}",
  });
  return body.data.code;
}

function installHandlers(plugin: FakePlugin): FakePlugin {
  const document = sampleDocument();
  const exportJobs: string[] = [];
  plugin
    .on("document.info", async () => ({
      payload: {
        ...document,
        editorType: "figma",
        selection: [{ id: "3:106", name: "Home", type: "FRAME" }],
        pluginVersion: "0.0.1",
      },
    }))
    .on("pages.list", async () => ({ payload: document.pages }))
    .on("page.screens", async ({ job }) => {
      if (job.type !== "page.screens") return;
      return {
        payload: {
          page: document.pages.find((page) => page.id === job.pageId) ?? document.pages[0],
          screens: SCREENS.filter((screen) => screen.pageId === job.pageId),
          sections: SECTIONS.filter((section) => section.pageId === job.pageId),
          components: [
            {
              id: "5:1",
              name: "Button",
              type: "COMPONENT",
              pageId: job.pageId,
              pageName: "01 Light",
              width: 100,
              height: 40,
            },
          ],
        },
      };
    })
    .on("selection.get", async () => ({
      payload: {
        pageId: "0:1",
        pageName: "01 Light",
        nodes: [{ id: "3:106", name: "Home", type: "FRAME" }],
      },
    }))
    .on("node.get", async ({ job }) => {
      if (job.type !== "node.get") return;
      return { payload: { node: { ...SUMMARY, id: job.nodeId } } };
    })
    .on("node.children", async ({ job }) => {
      if (job.type !== "node.children") return;
      return {
        payload: {
          nodes: [{ id: "3:107", name: "Title", type: "TEXT" }],
          depth: job.depth ?? 1,
        },
      };
    })
    .on("variables.list", async () => ({
      payload: { collections: [], variables: [], unsupported: [] },
    }))
    .on("styles.list", async () => ({
      payload: { styles: [{ id: "S:1", name: "Primary", styleType: "PAINT" }], unsupported: [] },
    }))
    .on("components.list", async () => ({
      payload: {
        components: [
          {
            id: "5:1",
            name: "Button",
            type: "COMPONENT",
            pageId: "0:1",
            pageName: "01 Light",
            width: 100,
            height: 40,
          },
        ],
      },
    }))
    .on("prototype.list", async () => ({
      payload: { prototype: { flows: [], reactions: [] } },
    }))
    .on("node.design", async () => ({
      payload: { summary: SUMMARY, unsupported: ["gradientMeshes"] },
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
    }))
    .on("node.export", async ({ job }) => {
      if (job.type !== "node.export") return;
      exportJobs.push(`${job.nodeId}:${job.format}`);
      const mimes: Record<string, string> = {
        png: "image/png",
        jpg: "image/jpeg",
        svg: "image/svg+xml",
        pdf: "application/pdf",
      };
      const body = job.format === "svg" ? SVG_BYTES : PNG_BYTES;
      return {
        payload: {
          format: job.format,
          scale: job.scale,
          quality: job.quality,
          width: 1,
          height: 1,
        },
        artifacts: [
          {
            artifactId: "export",
            name: `export.${job.format}`,
            kind: job.format,
            mime: mimes[job.format] ?? "application/octet-stream",
            body,
          },
        ],
      };
    });
  return plugin;
}

async function startPlugin(testServer: TestServer): Promise<FakePlugin> {
  const code = await createCode(testServer);
  const plugin = installHandlers(await FakePlugin.pair({ baseUrl: testServer.baseUrl, code }));
  plugin.start(200);
  return plugin;
}

describe("document routes", () => {
  it("answers every live query through the plugin", async () => {
    const testServer = await server();
    const plugin = await startPlugin(testServer);

    const document = await testServer.cliJson<{ data: { name: string } }>("/v1/document");
    expect(document.status).toBe(200);
    expect(document.body.data.name).toBe("Test Document");

    const pages = await testServer.cliJson<{ data: Array<{ id: string }> }>("/v1/pages");
    expect(pages.body.data.map((page) => page.id)).toEqual(["0:1", "0:2"]);

    const screens = await testServer.cliJson<{ data: { screens: unknown[] } }>(
      "/v1/pages/0:1/screens?includeComponents=1",
    );
    expect(screens.body.data.screens).toHaveLength(2);
    const screensJob = plugin.handled.find((job) => job.type === "page.screens");
    expect(screensJob).toMatchObject({ pageId: "0:1", includeComponents: true });

    const selection = await testServer.cliJson<{ data: { nodes: unknown[] } }>("/v1/selection");
    expect(selection.body.data.nodes).toHaveLength(1);

    const node = await testServer.cliJson<{ data: { node: { id: string } } }>("/v1/nodes/3:106");
    expect(node.body.data.node.id).toBe("3:106");

    const children = await testServer.cliJson<{ data: { depth: number } }>(
      "/v1/nodes/3:106/children?depth=3",
    );
    expect(children.body.data.depth).toBe(3);

    const variables = await testServer.cliJson<{ data: { collections: unknown[] } }>(
      "/v1/variables",
    );
    expect(variables.status).toBe(200);

    const styles = await testServer.cliJson<{ data: { styles: unknown[] } }>("/v1/styles");
    expect(styles.body.data.styles).toHaveLength(1);

    const components = await testServer.cliJson<{ data: { components: unknown[] } }>(
      "/v1/components?pageId=0:1",
    );
    expect(components.body.data.components).toHaveLength(1);

    const prototype = await testServer.cliJson<{ data: { prototype: unknown } }>("/v1/prototype");
    expect(prototype.status).toBe(200);

    await plugin.stop();
    expect(plugin.errors).toEqual([]);
  });

  it("fails with PLUGIN_OFFLINE when nothing is connected", async () => {
    const testServer = await server();
    const { status, body } = await testServer.cliJson<{ error: { code: string } }>("/v1/document");
    expect(status).toBe(409);
    expect(body.error.code).toBe("PLUGIN_OFFLINE");
  });

  it("rejects an unknown explicit session", async () => {
    const testServer = await server();
    const { status, body } = await testServer.cliJson<{ error: { code: string } }>(
      "/v1/document?session=ses_aaaaaaaaaaaaaaaa",
    );
    expect(status).toBe(400);
    expect(body.error.code).toBe("BAD_REQUEST");
  });

  it("rejects an invalid node id", async () => {
    const testServer = await server();
    const plugin = await startPlugin(testServer);
    const { status, body } = await testServer.cliJson<{ error: { code: string } }>(
      "/v1/nodes/%20bad",
    );
    expect(status).toBe(400);
    expect(body.error.code).toBe("VALIDATION_FAILED");
    await plugin.stop();
  });
});

describe("design route", () => {
  it("returns design, supplement, summary and fingerprint", async () => {
    const testServer = await server();
    const plugin = await startPlugin(testServer);

    const { status, body } = await testServer.cliJson<{
      data: {
        design: unknown;
        supplement: unknown;
        summary: unknown;
        fingerprint: string;
      };
    }>("/v1/nodes/3:106/design");

    expect(status).toBe(200);
    expect(body.data.design).toEqual(DESIGN_JSON);
    expect(body.data.supplement).toEqual(SUPPLEMENT_JSON);
    expect(body.data.summary).toEqual(SUMMARY);
    expect(body.data.fingerprint).toMatch(/^[a-f0-9]{64}$/);

    const designJob = plugin.handled.find((job) => job.type === "node.design");
    expect(designJob).toMatchObject({ nodeId: "3:106", includeSupplement: true });
    await plugin.stop();
    expect(plugin.errors).toEqual([]);
  });
});

describe("binary exports", () => {
  it("streams a live PNG and then serves it from the cache", async () => {
    const testServer = await server();
    const plugin = await startPlugin(testServer);

    const live = await testServer.cli("/v1/nodes/3:106/png?scale=2");
    expect(live.status).toBe(200);
    expect(live.headers.get("content-type")).toBe("image/png");
    expect(live.headers.get("content-length")).toBe(String(PNG_BYTES.byteLength));
    expect(live.headers.get("content-disposition")).toContain("attachment");
    expect(live.headers.get("x-figbridge-sha256")).toMatch(/^[a-f0-9]{64}$/);
    expect(live.headers.get("x-figbridge-source")).toBe("live");
    expect(new Uint8Array(await live.arrayBuffer())).toEqual(PNG_BYTES);

    const exportCount = plugin.handled.filter((job) => job.type === "node.export").length;

    const cached = await testServer.cli("/v1/nodes/3:106/png?scale=2&cached=1");
    expect(cached.status).toBe(200);
    expect(cached.headers.get("x-figbridge-source")).toBe("cache");
    expect(new Uint8Array(await cached.arrayBuffer())).toEqual(PNG_BYTES);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(plugin.handled.filter((job) => job.type === "node.export").length).toBe(exportCount);

    await plugin.stop();
  });

  it("is cache-only with cached=1 and never silently exports live", async () => {
    const testServer = await server();
    const plugin = await startPlugin(testServer);

    const miss = await testServer.cliJson<{ error: { code: string } }>(
      "/v1/nodes/3:106/png?cached=1",
    );
    expect(miss.status).toBe(404);
    expect(miss.body.error.code).toBe("CACHE_MISS");

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(plugin.handled.filter((job) => job.type === "node.export")).toHaveLength(0);

    await testServer.cli("/v1/nodes/3:106/png");
    const hit = await testServer.cli("/v1/nodes/3:106/png?cached=1");
    expect(hit.status).toBe(200);
    expect(hit.headers.get("x-figbridge-source")).toBe("cache");
    await plugin.stop();
  });

  it("distinguishes SVG settings keys and passes outlineText to the plugin", async () => {
    const testServer = await server();
    const plugin = await startPlugin(testServer);

    const live = await testServer.cli("/v1/nodes/3:106/svg?outlineText=1");
    expect(live.status).toBe(200);
    expect(live.headers.get("content-type")).toBe("image/svg+xml");
    const svgJob = plugin.handled.find((job) => job.type === "node.export");
    expect(svgJob).toMatchObject({ format: "svg", svgOutlineText: true });

    const hit = await testServer.cli("/v1/nodes/3:106/svg?outlineText=1&cached=1");
    expect(hit.status).toBe(200);
    expect(hit.headers.get("x-figbridge-source")).toBe("cache");

    const other = await testServer.cliJson<{ error: { code: string } }>(
      "/v1/nodes/3:106/svg?cached=1",
    );
    expect(other.status).toBe(404);
    expect(other.body.error.code).toBe("CACHE_MISS");

    await plugin.stop();
  });

  it("validates per-format export queries strictly", async () => {
    const testServer = await server();
    const plugin = await startPlugin(testServer);

    const cases = [
      "/v1/nodes/3:106/jpg?quality=0",
      "/v1/nodes/3:106/jpg?quality=101",
      "/v1/nodes/3:106/jpg?scale=0.05",
      "/v1/nodes/3:106/jpg?scale=4.5",
      "/v1/nodes/3:106/png?quality=90",
      "/v1/nodes/3:106/svg?scale=2",
      "/v1/nodes/3:106/pdf?scale=2",
      "/v1/nodes/3:106/png?nope=1",
    ];
    for (const path of cases) {
      const { status, body } = await testServer.cliJson<{ error: { code: string } }>(path);
      expect(status, path).toBe(400);
      expect(body.error.code, path).toBe("VALIDATION_FAILED");
    }

    const jpg = await testServer.cli("/v1/nodes/3:106/jpg?scale=1.5&quality=80");
    expect(jpg.status).toBe(200);
    const jpgJob = plugin.handled.find((job) => job.type === "node.export");
    expect(jpgJob).toMatchObject({ format: "jpg", scale: 1.5 });

    await plugin.stop();
  });

  it("serves cached bytes while the plugin is offline and fails live requests", async () => {
    const testServer = await server({
      timings: { heartbeatTimeoutMs: 150, staleSessionMs: 600 },
    });
    const plugin = await startPlugin(testServer);
    await testServer.cli("/v1/nodes/3:106/png");
    await plugin.stop();
    await new Promise((resolve) => setTimeout(resolve, 350));

    const cached = await testServer.cli("/v1/nodes/3:106/png?cached=1");
    expect(cached.status).toBe(200);
    expect(cached.headers.get("x-figbridge-source")).toBe("cache");
    expect(new Uint8Array(await cached.arrayBuffer())).toEqual(PNG_BYTES);

    const live = await testServer.cliJson<{ error: { code: string } }>("/v1/nodes/3:106/png");
    expect(live.status).toBe(409);
    expect(live.body.error.code).toBe("PLUGIN_OFFLINE");
  });
  it("serves every supported format with the right mime type", async () => {
    const testServer = await server();
    const plugin = await startPlugin(testServer);

    const expectations: Record<string, string> = {
      png: "image/png",
      jpg: "image/jpeg",
      svg: "image/svg+xml",
      pdf: "application/pdf",
    };
    for (const [format, mime] of Object.entries(expectations)) {
      const response = await testServer.cli(`/v1/nodes/3:106/${format}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(mime);
    }
    await plugin.stop();
  });

  it("rejects an out-of-range scale", async () => {
    const testServer = await server();
    const plugin = await startPlugin(testServer);
    const { status, body } = await testServer.cliJson<{ error: { code: string } }>(
      "/v1/nodes/3:106/png?scale=99",
    );
    expect(status).toBe(400);
    expect(body.error.code).toBe("VALIDATION_FAILED");
    await plugin.stop();
  });
});

describe("inventory", () => {
  it("refreshes, stores, reads and searches", async () => {
    const testServer = await server();
    const plugin = await startPlugin(testServer);

    const partial = await testServer.cliJson<{
      data: { pageCount: number; pages: Array<{ screens: unknown[]; componentCount: number }> };
    }>("/v1/inventory/refresh", { method: "POST", body: JSON.stringify({ pageIds: ["0:1"] }) });
    expect(partial.status).toBe(200);
    expect(partial.body.data.pages).toHaveLength(1);
    expect(partial.body.data.pages[0]?.screens).toHaveLength(2);
    expect(partial.body.data.pages[0]?.componentCount).toBe(1);

    // A page-scoped refresh must not replace the complete offline snapshot.
    const beforeFull = await testServer.cliJson<{ error: { code: string } }>("/v1/inventory");
    expect(beforeFull.status).toBe(404);
    expect(beforeFull.body.error.code).toBe("CACHE_MISS");

    const refreshed = await testServer.cliJson<{ data: { pages: unknown[] } }>(
      "/v1/inventory/refresh",
      { method: "POST", body: JSON.stringify({}) },
    );
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.pages.length).toBeGreaterThanOrEqual(1);

    const cached = await testServer.cliJson<{ data: { source: string; pages: unknown[] } }>(
      "/v1/inventory",
    );
    expect(cached.status).toBe(200);
    expect(cached.body.data.source).toBe("cache");
    expect(cached.body.data.pages).toHaveLength(refreshed.body.data.pages.length);

    const search = await testServer.cliJson<{
      data: { total: number; results: Array<{ name: string; kind: string }> };
    }>("/v1/search?q=settings");
    expect(search.status).toBe(200);
    expect(search.body.data.total).toBe(1);
    expect(search.body.data.results[0]?.name).toBe("Settings");
    expect(search.body.data.results[0]?.kind).toBe("screen");

    const section = await testServer.cliJson<{ data: { total: number } }>(
      "/v1/search?q=onboarding",
    );
    expect(section.body.data.total).toBe(1);

    const snapshot = path.join(
      testServer.home,
      "cache",
      DOCUMENT_ID,
      "snapshots",
      "inventory.json",
    );
    await fs.access(snapshot);

    await plugin.stop();
  });

  it("reports CACHE_MISS and rejects an empty query", async () => {
    const testServer = await server();
    const { status, body } = await testServer.cliJson<{ error: { code: string } }>("/v1/inventory");
    expect(status).toBe(409);
    expect(body.error.code).toBe("PLUGIN_OFFLINE");

    const plugin = await startPlugin(testServer);
    const inventory = await testServer.cliJson<{ error: { code: string } }>("/v1/inventory");
    expect(inventory.status).toBe(404);
    expect(inventory.body.error.code).toBe("CACHE_MISS");

    const empty = await testServer.cliJson<{ error: { code: string } }>("/v1/search?q=");
    expect(empty.status).toBe(400);
    await plugin.stop();
  });

  it("rejects a corrupt inventory snapshot", async () => {
    const testServer = await server();
    const plugin = await startPlugin(testServer);
    await testServer.cliJson("/v1/inventory/refresh", { method: "POST", body: "{}" });

    const snapshot = path.join(
      testServer.home,
      "cache",
      DOCUMENT_ID,
      "snapshots",
      "inventory.json",
    );
    await fs.writeFile(snapshot, "{ not json", "utf8");

    const { status, body } = await testServer.cliJson<{ error: { code: string } }>("/v1/inventory");
    expect(status).toBe(500);
    expect(body.error.code).toBe("CACHE_CORRUPT");
    await plugin.stop();
  });
});

describe("cache", () => {
  it("reports usage and clears one document", async () => {
    const testServer = await server();
    const plugin = await startPlugin(testServer);
    await testServer.cli("/v1/nodes/3:106/png");

    const status = await testServer.cliJson<{
      data: {
        documentCount: number;
        artifactCount: number;
        totalBytes: number;
        documents: Array<{ documentId: string; artifactCount: number }>;
      };
    }>("/v1/cache/status");
    expect(status.status).toBe(200);
    expect(status.body.data.documentCount).toBe(1);
    expect(status.body.data.artifactCount).toBeGreaterThan(0);
    expect(status.body.data.documents[0]?.documentId).toBe(DOCUMENT_ID);

    const cleared = await testServer.cliJson<{
      data: { removed: Array<{ documentId: string }>; totalBytes: number };
    }>("/v1/cache/clear", {
      method: "POST",
      body: JSON.stringify({ documentId: DOCUMENT_ID }),
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.removed[0]?.documentId).toBe(DOCUMENT_ID);

    const after = await testServer.cliJson<{ data: { documentCount: number } }>("/v1/cache/status");
    expect(after.body.data.documentCount).toBe(0);
    await plugin.stop();
  });

  it("refuses a clear request without a selector", async () => {
    const testServer = await server();
    const { status, body } = await testServer.cliJson<{ error: { code: string } }>(
      "/v1/cache/clear",
      { method: "POST", body: "{}" },
    );
    expect(status).toBe(400);
    expect(body.error.code).toBe("BAD_REQUEST");
  });

  it("survives a corrupt cache index", async () => {
    const first = await server();
    const plugin = await startPlugin(first);
    await first.cli("/v1/nodes/3:106/png");
    await plugin.stop();
    await first.bridge.close();

    const indexFile = path.join(first.home, "cache", DOCUMENT_ID, "index.json");
    await fs.writeFile(indexFile, "{ corrupt", "utf8");

    const second = await startTestServer({ home: first.home, timings: { jobTimeoutMs: 500 } });
    servers.push(second);
    const secondPlugin = await startPlugin(second);

    const status = await second.cliJson<{ data: { documentCount: number; artifactCount: number } }>(
      "/v1/cache/status",
    );
    expect(status.status).toBe(200);
    expect(status.body.data.documentCount).toBe(1);
    expect(status.body.data.artifactCount).toBeGreaterThan(0);

    const cached = await second.cli(
      `/v1/nodes/3:106/png?cached=1&session=${secondPlugin.sessionId}`,
    );
    expect(cached.status).toBe(404);
    const missBody = (await cached.json()) as { error: { code: string } };
    expect(missBody.error.code).toBe("CACHE_MISS");
    await secondPlugin.stop();
  });
});
