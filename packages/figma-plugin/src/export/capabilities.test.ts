import { describe, expect, it } from "vitest";
import { BridgeError } from "@figbridge/shared";
import type { Job } from "@figbridge/shared";
import { assertExportFormat, assertExportableNode } from "./capabilities";
import { runNodeExport } from "../jobs/export";
import { JobArtifacts, type JobContext } from "../jobs/types";
import { fake } from "../testing/mocks";
import type { PluginEnv } from "../env";
import type { BridgeApi } from "../http/client";

function job(overrides: Record<string, unknown>): Job {
  return {
    id: "job_12345678",
    sessionId: "ses_12345678",
    documentId: "doc_12345678",
    type: "node.export",
    createdAt: "2026-12-07T10:00:00.000Z",
    deadlineAt: "2026-12-07T10:00:30.000Z",
    attempt: 0,
    nodeId: "1:1",
    format: "png",
    ...overrides,
  } as unknown as Job;
}

function context(env: PluginEnv, jobValue: Job, api: BridgeApi): JobContext {
  return {
    job: jobValue,
    env,
    api,
    sessionToken: "session-token",
    isCancelled: () => false,
    maxArtifactBytes: 64 * 1024 * 1024,
  };
}

async function expectCode(run: Promise<unknown>, code: string): Promise<void> {
  try {
    await run;
  } catch (error) {
    expect(error).toBeInstanceOf(BridgeError);
    expect((error as BridgeError).code).toBe(code);
    return;
  }
  throw new Error(`Expected BridgeError ${code}`);
}

describe("export capability checks", () => {
  it("rejects unknown formats explicitly", () => {
    expect(() => assertExportFormat("tiff")).toThrow(BridgeError);
    try {
      assertExportFormat("tiff");
    } catch (error) {
      expect((error as BridgeError).code).toBe("UNSUPPORTED_FORMAT");
    }
  });

  it("rejects the document root and nodes without exportAsync", () => {
    const documentNode = { id: "0:0", name: "Doc", type: "DOCUMENT", children: [] };
    try {
      assertExportableNode(documentNode as unknown as BaseNode, "png");
      throw new Error("expected a failure");
    } catch (error) {
      expect((error as BridgeError).code).toBe("UNSUPPORTED_NODE");
    }

    const slice = { id: "1:9", name: "No export", type: "SLICE" };
    try {
      assertExportableNode(slice as unknown as BaseNode, "svg");
      throw new Error("expected a failure");
    } catch (error) {
      expect((error as BridgeError).code).toBe("UNSUPPORTED_NODE");
    }
  });

  it("accepts a scene node with exportAsync", () => {
    const node = {
      id: "1:1",
      name: "Frame",
      type: "FRAME",
      exportAsync: async () => new Uint8Array(),
    };
    expect(() => assertExportableNode(node as unknown as BaseNode, "png")).not.toThrow();
  });
});

describe("runNodeExport", () => {
  it("surfaces export failures as EXPORT_FAILED without uploading anything", async () => {
    const node = {
      id: "1:1",
      name: "Broken",
      type: "FRAME",
      width: 100,
      height: 100,
      exportAsync: async () => {
        throw new Error("Figma says no");
      },
    };
    const env = fake<PluginEnv>({
      getNodeByIdAsync: async () => node,
      loadAllPagesAsync: async () => undefined,
    });
    const uploads: unknown[] = [];
    const api = fake<BridgeApi>({
      uploadArtifact: async (...args: unknown[]) => {
        uploads.push(args);
      },
    });

    const exportJob = job({ format: "png" });
    const artifacts = new JobArtifacts(context(env, exportJob, api));
    await expectCode(
      runNodeExport(exportJob as never, context(env, exportJob, api), artifacts),
      "EXPORT_FAILED",
    );
    expect(uploads).toHaveLength(0);
    expect(artifacts.count).toBe(0);
  });

  it("rejects unsupported formats before touching the document", async () => {
    const env = fake<PluginEnv>({
      getNodeByIdAsync: async () => {
        throw new Error("this must not be called");
      },
    });
    const exportJob = job({ format: "tiff" });
    const artifacts = new JobArtifacts(context(env, exportJob, fake<BridgeApi>({})));
    await expectCode(
      runNodeExport(exportJob as never, context(env, exportJob, fake<BridgeApi>({})), artifacts),
      "UNSUPPORTED_FORMAT",
    );
  });
});
