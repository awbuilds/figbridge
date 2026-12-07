import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import type { AddressInfo } from "node:net";
import {
  CACHE_SCHEMA_VERSION,
  type CacheDocumentIndex,
  type DocumentInventory,
  type ScreenInfo,
} from "@figbridge/shared";
import { getDocumentCachePaths, sha256Hex, writeJsonFileAtomic } from "@figbridge/shared/node";
import type { CliIo } from "../src/io.js";

class CaptureStream extends Writable {
  readonly chunks: string[] = [];

  override _write(
    chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.chunks.push(chunk.toString());
    callback();
  }

  text(): string {
    return this.chunks.join("");
  }
}

export interface TestCapture {
  io: CliIo;
  out: CaptureStream;
  err: CaptureStream;
}

export function createTestIo(
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    tty?: boolean;
  } = {},
): TestCapture {
  const out = new CaptureStream();
  const err = new CaptureStream();
  const io: CliIo = {
    stdout: out,
    stderr: err,
    stdin: process.stdin,
    cwd: options.cwd ?? process.cwd(),
    env: { ...process.env, NO_COLOR: "1", ...(options.env ?? {}) },
    stdoutIsTTY: options.tty === true,
    stdinIsTTY: false,
  };
  return { io, out, err };
}

export async function makeTempDir(prefix = "figbridge-test-"): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function cleanup(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true });
}

export function hashBytes(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export interface MockServer {
  url: string;
  requests: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders }>;
  close(): Promise<void>;
}

export async function startMockServer(
  handler: (request: http.IncomingMessage, response: http.ServerResponse) => void,
): Promise<MockServer> {
  const requests: MockServer["requests"] = [];
  const server = http.createServer((request, response) => {
    requests.push({
      method: request.method ?? "GET",
      url: request.url ?? "/",
      headers: request.headers,
    });
    handler(request, response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export function makeScreen(overrides: Partial<ScreenInfo> = {}): ScreenInfo {
  return {
    id: "3:106",
    name: "Home",
    type: "FRAME",
    pageId: "0:1",
    pageName: "01 Light",
    width: 390,
    height: 844,
    x: 0,
    y: 0,
    path: ["Home"],
    ...overrides,
  };
}

export function makeInventory(input: {
  documentId: string;
  documentName: string;
  screens?: ScreenInfo[];
}): DocumentInventory {
  const screens = input.screens ?? [makeScreen()];
  return {
    documentId: input.documentId,
    documentName: input.documentName,
    pageCount: 1,
    pages: [
      {
        pageId: "0:1",
        pageName: "01 Light",
        index: 0,
        screens,
        sections: [],
        componentCount: 0,
        scannedAt: "2026-12-07T10:00:00.000Z",
        source: "live",
      },
    ],
    scannedAt: "2026-12-07T10:00:00.000Z",
    source: "live",
  };
}

export interface CacheFixtureInput {
  home: string;
  documentId: string;
  documentName: string;
  nodeId?: string;
  format?: string;
  settingsKey?: string;
  artifactBytes?: Buffer;
  fingerprint?: string;
  inventory?: DocumentInventory;
  omitIndex?: boolean;
}

export async function writeCacheFixture(input: CacheFixtureInput): Promise<{
  artifactPath: string;
  sha256: string;
  index: CacheDocumentIndex;
}> {
  const documentId = input.documentId;
  const nodeId = input.nodeId ?? "3:106";
  const format = input.format ?? "png";
  const bytes = input.artifactBytes ?? Buffer.from("fake-png-bytes");
  const sha256 = hashBytes(bytes);
  const paths = getDocumentCachePaths(input.home, documentId);
  await fs.mkdir(paths.artifacts, { recursive: true });
  const artifactPath = path.join(paths.artifacts, sha256);
  await fs.writeFile(artifactPath, bytes);
  const index: CacheDocumentIndex = {
    schemaVersion: CACHE_SCHEMA_VERSION,
    documentId,
    documentName: input.documentName,
    updatedAt: "2026-12-07T10:00:00.000Z",
    artifacts: {
      [sha256]: {
        sha256,
        size: bytes.byteLength,
        mime: format === "png" ? "image/png" : "application/json",
        kind: format === "png" ? "png" : format === "json" ? "design" : "other",
        name: format === "png" ? "preview.png" : "design.json",
        createdAt: "2026-12-07T10:00:00.000Z",
      },
    },
    entries: [
      {
        id: "entry-1",
        nodeId,
        nodeName: "Home",
        pageId: "0:1",
        format,
        settingsKey: input.settingsKey ?? JSON.stringify({ scale: 2 }),
        ...(input.fingerprint === undefined ? {} : { fingerprint: input.fingerprint }),
        artifactSha256: sha256,
        createdAt: "2026-12-07T10:00:00.000Z",
      },
    ],
  };
  if (input.omitIndex !== true) {
    await writeJsonFileAtomic(paths.index, index, 0o644);
  }
  if (input.inventory !== undefined) {
    await writeJsonFileAtomic(path.join(paths.snapshots, "inventory.json"), input.inventory, 0o644);
  }
  return { artifactPath, sha256, index };
}

export async function writeFile(target: string, content: string): Promise<string> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
  return sha256Hex(content);
}
