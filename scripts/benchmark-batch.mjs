#!/usr/bin/env node
/**
 * Synthetic protocol-level batch benchmark.
 *
 * This measures the bridge server + export pipeline with a local fake plugin. It is NOT a
 * Figma benchmark and must not be presented as one. It is useful for spotting queue,
 * artifact-streaming and session-orchestration regressions.
 *
 * Usage:
 *   npm run build
 *   node scripts/benchmark-batch.mjs --items 100
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBridgeServer } from "../packages/bridge-server/dist/index.js";
import { computeLocalDocumentId } from "../packages/shared/dist/index.js";

const args = process.argv.slice(2);
function arg(name, fallback) {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = args[index + 1];
  return value === undefined ? fallback : value;
}
const ITEMS = Math.max(1, Math.min(500, Number.parseInt(arg("items", "100"), 10) || 100));
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3UBwAAAABJRU5ErkJggg==",
  "base64",
);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';
const PAGE = { id: "page:1", name: "Benchmark", index: 0, isCurrent: true };
const DOCUMENT = {
  localId: computeLocalDocumentId("Benchmark", [PAGE.id]),
  name: "Benchmark",
  pageCount: 1,
  pages: [PAGE],
  currentPageId: PAGE.id,
  currentPageName: PAGE.name,
};

const home = await mkdtemp(path.join(os.tmpdir(), "figbridge-bench-"));
const bridge = await createBridgeServer({ home, port: 0, logs: false });
const listen = await bridge.listen();
const baseUrl = `http://127.0.0.1:${listen.port}`;
const cliToken = await bridge.readCliToken();
let stopped = false;
const abort = new AbortController();
let sessionToken;

function headers(extra = {}) {
  return { ...extra, authorization: `Bearer ${sessionToken}` };
}

async function upload(jobId, id, name, kind, mime, bytes) {
  const response = await fetch(`${baseUrl}/v1/plugin/jobs/${jobId}/artifacts/${id}`, {
    method: "POST",
    headers: headers({
      "content-type": "application/octet-stream",
      "x-figbridge-artifact-name": name,
      "x-figbridge-artifact-kind": kind,
      "x-figbridge-artifact-mime": mime,
    }),
    body: bytes,
  });
  if (!response.ok) throw new Error(`upload ${response.status}: ${await response.text()}`);
  return { id, name, kind, mime, size: bytes.byteLength };
}

async function result(jobId, payload, artifacts = []) {
  const response = await fetch(`${baseUrl}/v1/plugin/jobs/${jobId}/result`, {
    method: "POST",
    headers: headers({ "content-type": "application/json" }),
    body: JSON.stringify({ jobId, status: "ok", payload, artifacts }),
  });
  if (!response.ok) throw new Error(`result ${response.status}: ${await response.text()}`);
}

async function pluginLoop() {
  while (!stopped) {
    let response;
    try {
      response = await fetch(`${baseUrl}/v1/plugin/jobs?waitMs=1000`, {
        headers: headers(),
        signal: abort.signal,
      });
    } catch {
      if (stopped) return;
      continue;
    }
    if (response.status === 204) continue;
    if (!response.ok) return;
    const job = await response.json();
    if (job.type === "node.design") {
      const design = {
        document: {
          id: job.nodeId,
          name: `Screen ${job.nodeId}`,
          type: "FRAME",
          absoluteBoundingBox: { x: 0, y: 0, width: 390, height: 844 },
          children: [
            {
              id: `${job.nodeId}:1`,
              name: "Title",
              type: "TEXT",
              characters: "Benchmark",
              absoluteBoundingBox: { x: 16, y: 16, width: 200, height: 24 },
              style: { fontFamily: "Inter", fontStyle: "Regular", fontSize: 18 },
            },
          ],
        },
      };
      const artifacts = [
        await upload(
          job.id,
          "design",
          "design.json",
          "design",
          "application/json",
          Buffer.from(JSON.stringify(design)),
        ),
        await upload(
          job.id,
          "supplement",
          "supplement.json",
          "supplement",
          "application/json",
          Buffer.from(JSON.stringify({ schemaVersion: 1, nodeId: job.nodeId })),
        ),
      ];
      await result(
        job.id,
        {
          summary: {
            id: job.nodeId,
            name: `Screen ${job.nodeId}`,
            type: "FRAME",
            width: 390,
            height: 844,
            x: 0,
            y: 0,
          },
          unsupported: [],
        },
        artifacts,
      );
    } else if (job.type === "node.export") {
      if (job.format === "png" || job.format === "jpg") {
        const artifact = await upload(
          job.id,
          "export",
          `preview.${job.format === "jpg" ? "jpg" : "png"}`,
          job.format,
          job.format === "jpg" ? "image/jpeg" : "image/png",
          PNG,
        );
        await result(job.id, { format: job.format }, [artifact]);
      } else if (job.format === "svg") {
        const artifact = await upload(
          job.id,
          "export",
          "screen.svg",
          "svg",
          "image/svg+xml",
          Buffer.from(SVG),
        );
        await result(job.id, { format: "svg" }, [artifact]);
      } else {
        const artifact = await upload(
          job.id,
          "export",
          "screen.pdf",
          "pdf",
          "application/pdf",
          Buffer.from("%PDF-1.4\n%%EOF\n"),
        );
        await result(job.id, { format: "pdf" }, [artifact]);
      }
    } else if (job.type === "node.assets") {
      await result(job.id, { assets: [], skipped: [] });
    } else {
      await result(job.id, { unsupported: [] });
    }
  }
}

async function cli(pathname, init = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${cliToken}`, ...(init.headers ?? {}) },
  });
  const text = await response.text();
  const body = text.length === 0 ? {} : JSON.parse(text);
  if (!response.ok) throw new Error(`${pathname}: ${response.status} ${text}`);
  return body;
}

async function runExport(reuseFingerprints) {
  const items = Array.from({ length: ITEMS }, (_, index) => ({
    id: `item-${String(index + 1).padStart(4, "0")}`,
    nodeId: `bench:${index + 1}`,
    pageId: PAGE.id,
    pageName: PAGE.name,
    formats: ["json", "png", "svg"],
    options: { pngScale: 2 },
  }));
  const started = Date.now();
  const created = await cli("/v1/exports", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      items,
      ...(reuseFingerprints === undefined ? {} : { reuseFingerprints }),
    }),
  });
  const exportId = created.data.id;
  let session;
  for (;;) {
    session = (await cli(`/v1/exports/${exportId}`)).data;
    if (["completed", "partial", "failed", "cancelled"].includes(session.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const elapsedMs = Date.now() - started;
  const reused = session.items.filter((item) => (item.reused ?? []).length > 0).length;
  if (session.status !== "completed") {
    const failures = session.items.filter((item) => item.status === "failed").slice(0, 3);
    throw new Error(`export ended ${session.status}: ${JSON.stringify(failures)}`);
  }
  return { session, elapsedMs, reused };
}

try {
  const pairing = await cli("/v1/pairing-codes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  const pairResponse = await fetch(`${baseUrl}/v1/plugin/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code: pairing.data.code,
      protocolVersion: 1,
      pluginVersion: "0.0.1",
      deviceName: "benchmark plugin",
      document: DOCUMENT,
    }),
  });
  const paired = await pairResponse.json();
  sessionToken = paired.session.sessionToken;
  const loop = pluginLoop();

  const cold = await runExport(undefined);
  const fingerprints = {};
  for (const item of cold.session.items) {
    if (item.fingerprint !== undefined) fingerprints[item.id] = item.fingerprint;
  }
  const warm = await runExport(fingerprints);

  const rss = process.memoryUsage().rss;
  console.log(
    JSON.stringify(
      {
        items: ITEMS,
        jobsPerItem: 3,
        coldMs: cold.elapsedMs,
        coldItemsPerSecond: Number((ITEMS / (cold.elapsedMs / 1000)).toFixed(2)),
        warmMs: warm.elapsedMs,
        warmItemsPerSecond: Number((ITEMS / (warm.elapsedMs / 1000)).toFixed(2)),
        reusedItems: warm.reused,
        rssMb: Number((rss / 1024 / 1024).toFixed(1)),
        note: "synthetic protocol-level benchmark, not a live Figma measurement",
      },
      null,
      2,
    ),
  );

  stopped = true;
  abort.abort();
  await loop.catch(() => undefined);
} finally {
  await bridge.close().catch(() => undefined);
  await rm(home, { recursive: true, force: true }).catch(() => undefined);
}
