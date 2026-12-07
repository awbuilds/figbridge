import { describe, expect, it } from "vitest";
import type { Job } from "@figbridge/shared";
import { runNodeAssets } from "./assets";
import { JobArtifacts, type JobContext } from "./types";
import type { PluginEnv } from "../env";
import type { BridgeApi } from "../http/client";
import { fake, imagePaint, makeSceneNode, solidPaint } from "../testing/mocks";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const SVG_BYTES_TEXT = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';

function assetsJob(overrides: Record<string, unknown> = {}): Job {
  return {
    id: "job_12345678",
    sessionId: "ses_12345678",
    documentId: "doc_12345678",
    type: "node.assets",
    createdAt: "2026-12-07T10:00:00.000Z",
    deadlineAt: "2026-12-07T10:00:30.000Z",
    attempt: 0,
    nodeId: "1:1",
    strategy: "images",
    ...overrides,
  } as unknown as Job;
}

function contextFor(env: PluginEnv, job: Job, api: BridgeApi): JobContext {
  return {
    job,
    env,
    api,
    sessionToken: "session-token",
    isCancelled: () => false,
    maxArtifactBytes: 64 * 1024 * 1024,
  };
}

describe("runNodeAssets images", () => {
  it("deduplicates image bytes and reports skipped assets with reasons", async () => {
    const first = makeSceneNode({
      id: "1:2",
      name: "Hero",
      type: "RECTANGLE",
      parent: null,
      fills: [imagePaint("hash-one")],
    });
    const duplicate = makeSceneNode({
      id: "1:3",
      name: "Hero copy",
      type: "RECTANGLE",
      fills: [imagePaint("hash-one")],
    });
    const missing = makeSceneNode({
      id: "1:4",
      name: "Missing",
      type: "RECTANGLE",
      fills: [imagePaint("hash-missing")],
    });
    const frame = makeSceneNode({
      id: "1:1",
      name: "Screen",
      type: "FRAME",
      children: [first, duplicate, missing],
    });

    const uploads: Array<{ id: string; name: string; kind: string; mime: string }> = [];
    const api = fake<BridgeApi>({
      uploadArtifact: async (
        _token: string,
        _jobId: string,
        artifact: { id: string; name: string; kind: string; mime: string },
      ) => {
        uploads.push({
          id: artifact.id,
          name: artifact.name,
          kind: artifact.kind,
          mime: artifact.mime,
        });
      },
    });
    const env = fake<PluginEnv>({
      getNodeByIdAsync: async () => frame,
      loadAllPagesAsync: async () => undefined,
      getImageByHash: (hash: string) =>
        hash === "hash-one" ? fake<Image>({ getBytesAsync: async () => PNG_BYTES }) : null,
    });

    const job = assetsJob({ strategy: "images" });
    const artifacts = new JobArtifacts(contextFor(env, job, api));
    const outcome = await runNodeAssets(job as never, contextFor(env, job, api), artifacts);
    const payload = outcome.payload as {
      assets: Array<{ kind: string; mime: string; name: string }>;
      skipped: Array<{ reason: string }>;
    };

    expect(payload.assets).toHaveLength(1);
    expect(payload.assets[0]).toMatchObject({ kind: "image", mime: "image/png" });
    expect(payload.assets[0]?.name.endsWith(".png")).toBe(true);
    expect(uploads).toHaveLength(1);
    expect(payload.skipped.map((entry) => entry.reason)).toEqual(
      expect.arrayContaining(["image-unavailable"]),
    );
  });
});

describe("runNodeAssets icons", () => {
  it("exports vector-only assets as SVG and never turns text into geometry", async () => {
    const icon = makeSceneNode({
      id: "1:2",
      name: "icon/close",
      type: "VECTOR",
      width: 24,
      height: 24,
      fills: [solidPaint({ r: 0, g: 0, b: 0 })],
      exportAsync: async () => SVG_BYTES_TEXT,
    });
    const copy = makeSceneNode({
      id: "1:3",
      name: "icon/close copy",
      type: "VECTOR",
      width: 24,
      height: 24,
      fills: [solidPaint({ r: 0, g: 0, b: 0 })],
      exportAsync: async () => SVG_BYTES_TEXT,
    });
    const label = makeSceneNode({
      id: "1:4",
      name: "Label",
      type: "TEXT",
      width: 100,
      height: 20,
      characters: "Close",
      exportAsync: async () => {
        throw new Error("text must never be exported as an icon");
      },
    });
    const frame = makeSceneNode({
      id: "1:1",
      name: "Header",
      type: "FRAME",
      children: [icon, copy, label],
    });

    const uploads: Array<{ kind: string; mime: string }> = [];
    const api = fake<BridgeApi>({
      uploadArtifact: async (
        _token: string,
        _jobId: string,
        artifact: { kind: string; mime: string },
      ) => {
        uploads.push({ kind: artifact.kind, mime: artifact.mime });
      },
    });
    const env = fake<PluginEnv>({
      getNodeByIdAsync: async () => frame,
      loadAllPagesAsync: async () => undefined,
    });

    const job = assetsJob({ strategy: "icons" });
    const outcome = await runNodeAssets(
      job as never,
      contextFor(env, job, api),
      new JobArtifacts(contextFor(env, job, api)),
    );
    const payload = outcome.payload as {
      assets: Array<{ kind: string }>;
      skipped: Array<{ reason: string }>;
    };

    expect(payload.assets).toHaveLength(1);
    expect(uploads[0]).toEqual({ kind: "asset", mime: "image/svg+xml" });
    expect(payload.skipped.some((entry) => entry.reason === "duplicate")).toBe(true);
  });
});
