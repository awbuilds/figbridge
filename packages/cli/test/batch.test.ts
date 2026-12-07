import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import { CliContext } from "../src/context";
import { runBatch } from "../src/exports/batch";
import { buildExportPlan } from "../src/exports/plan";
import {
  cleanup,
  createTestIo,
  hashBytes,
  makeScreen,
  makeTempDir,
  startMockServer,
} from "./helpers";

const design = JSON.stringify(
  {
    document: {
      id: "3:106",
      name: "Home",
      type: "FRAME",
      absoluteBoundingBox: { x: 0, y: 0, width: 390, height: 844 },
      children: [],
    },
  },
  null,
  2,
);
const designSha = hashBytes(design);
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 7, 7]);
const pngSha = hashBytes(png);

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8");
  return text.length === 0 ? {} : (JSON.parse(text) as Record<string, unknown>);
}

function sessionResponse(items: Array<Record<string, unknown>>): Record<string, unknown> {
  return {
    id: "exp_12345678",
    documentId: "doc_12345678",
    sessionId: "ses_12345678",
    status: "completed",
    createdAt: "2026-12-07T10:00:00.000Z",
    updatedAt: "2026-12-07T10:00:01.000Z",
    finishedAt: "2026-12-07T10:00:01.000Z",
    items: items.map((item) => ({
      ...item,
      status: "completed",
      fingerprint: "a".repeat(64),
      artifacts: [
        {
          id: "design",
          name: "design.json",
          kind: "design",
          mime: "application/json",
          size: Buffer.byteLength(design),
          sha256: designSha,
        },
        {
          id: "preview",
          name: "preview.png",
          kind: "png",
          mime: "image/png",
          size: png.byteLength,
          sha256: pngSha,
        },
      ],
    })),
    progress: {
      total: items.length,
      queued: 0,
      running: 0,
      completed: items.length,
      skipped: 0,
      failed: 0,
      cancelled: 0,
    },
  };
}

async function createBatchServer(): Promise<{
  posts: () => number;
  close: () => Promise<void>;
  url: string;
}> {
  let posts = 0;
  const server = await startMockServer(
    async (request: IncomingMessage, response: ServerResponse) => {
      const url = request.url ?? "/";
      if (request.method === "POST" && url === "/v1/exports") {
        posts += 1;
        const body = await readJsonBody(request);
        const items = Array.isArray(body.items)
          ? (body.items as Array<Record<string, unknown>>)
          : [];
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true, data: sessionResponse(items) }));
        return;
      }
      if (url.startsWith("/v1/exports/exp_12345678/artifacts/design")) {
        response.writeHead(200, {
          "content-type": "application/json",
          "x-figbridge-sha256": designSha,
        });
        response.end(design);
        return;
      }
      if (url.startsWith("/v1/exports/exp_12345678/artifacts/preview")) {
        response.writeHead(200, {
          "content-type": "image/png",
          "x-figbridge-sha256": pngSha,
        });
        response.end(png);
        return;
      }
      response.writeHead(404, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          ok: false,
          error: { code: "NOT_FOUND", message: "Not found in the batch test server." },
        }),
      );
    },
  );
  return { posts: () => posts, close: server.close, url: server.url };
}

describe("batch export and resume", () => {
  it("writes a bundle, resumes verified items and re-exports tampered ones", async () => {
    const home = await makeTempDir();
    const output = await makeTempDir();
    const server = await createBatchServer();
    try {
      const capture = createTestIo({
        cwd: output,
        env: { FIGBRIDGE_HOME: home, FIGBRIDGE_TOKEN: "t".repeat(40) },
      });
      const ctx = new CliContext(capture.io, {
        json: true,
        quiet: true,
        server: server.url,
        timeout: 5_000,
        offline: false,
        force: false,
        color: false,
        verbose: false,
      });
      const plan = buildExportPlan({
        pages: [
          {
            pageId: "0:1",
            pageName: "01 Light",
            pageIndex: 0,
            screens: [makeScreen({ id: "3:106", name: "Home" })],
          },
        ],
        documentName: "Synthetic",
        formats: ["json", "png"],
      });
      const document = { localId: "doc_12345678", name: "Synthetic" };
      const dir = path.join(output, plan.items[0]?.dir ?? "");

      const first = await runBatch({
        ctx,
        plan,
        outputRoot: output,
        document,
        resume: true,
        force: false,
      });
      expect(first.exitCode).toBe(0);
      expect(first.manifest.counts.complete).toBe(1);
      expect(server.posts()).toBe(1);
      for (const file of ["design.json", "preview.png", "spec.md", "metadata.json"]) {
        await expect(fs.stat(path.join(dir, file))).resolves.toBeTruthy();
      }
      const spec = await fs.readFile(path.join(dir, "spec.md"), "utf8");
      expect(spec).toContain("Home");

      const second = await runBatch({
        ctx,
        plan,
        outputRoot: output,
        document,
        resume: true,
        force: false,
      });
      expect(second.exitCode).toBe(0);
      expect(second.skipped).toBe(1);
      expect(second.manifest.counts.skipped).toBe(1);
      expect(server.posts()).toBe(1);

      await fs.writeFile(path.join(dir, "preview.png"), "tampered");
      const third = await runBatch({
        ctx,
        plan,
        outputRoot: output,
        document,
        resume: true,
        force: false,
      });
      expect(third.exitCode).toBe(0);
      expect(third.skipped).toBe(0);
      expect(server.posts()).toBe(2);
      expect(await fs.readFile(path.join(dir, "preview.png"))).toEqual(png);

      const forced = await runBatch({
        ctx,
        plan,
        outputRoot: output,
        document,
        resume: false,
        force: true,
      });
      expect(forced.exitCode).toBe(0);
      expect(forced.skipped).toBe(0);
      expect(server.posts()).toBe(3);
    } finally {
      await server.close();
      await cleanup(home);
      await cleanup(output);
    }
  });
});
