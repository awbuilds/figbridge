import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { NodeSupplement } from "@figbridge/shared";
import { finalizeScreenBundle } from "../src/exports/screen";
import { cleanup, hashBytes, makeTempDir } from "./helpers";

const fixtureDir = new URL("./fixtures/", import.meta.url);

async function readFixture(name: string): Promise<string> {
  return fs.readFile(new URL(name, fixtureDir), "utf8");
}

async function buildBundle(root: string): Promise<string> {
  const designText = await readFixture("design-rest-v1.json");
  const supplementText = await readFixture("supplement-v1.json");
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  await fs.mkdir(path.join(root, "assets"), { recursive: true });
  await fs.writeFile(path.join(root, "design.json"), designText);
  await fs.writeFile(path.join(root, "supplement.json"), supplementText);
  await fs.writeFile(path.join(root, "preview.png"), png);
  const result = await finalizeScreenBundle({
    bundleDir: root,
    nodeId: "3:106",
    pageId: "0:1",
    pageName: "01 Light",
    fingerprint: "a".repeat(64),
    source: "live",
    formats: ["json", "png"],
    document: { localId: "doc_12345678", name: "Synthetic" },
    category: "app",
    theme: "light",
    device: "mobile",
    artifacts: [
      {
        artifactId: "design",
        name: "design.json",
        kind: "design",
        mime: "application/json",
        size: Buffer.byteLength(designText),
        sha256: hashBytes(designText),
        relPath: "design.json",
      },
      {
        artifactId: "supplement",
        name: "supplement.json",
        kind: "supplement",
        mime: "application/json",
        size: Buffer.byteLength(supplementText),
        sha256: hashBytes(supplementText),
        relPath: "supplement.json",
      },
      {
        artifactId: "preview",
        name: "preview.png",
        kind: "png",
        mime: "image/png",
        size: png.byteLength,
        sha256: hashBytes(png),
        relPath: "preview.png",
      },
    ],
  });
  expect(result.warnings).toEqual([]);
  return root;
}

describe("screen spec bundle", () => {
  it("generates a deterministic spec.md without timestamps", async () => {
    const first = await makeTempDir();
    const second = await makeTempDir();
    try {
      await buildBundle(first);
      await buildBundle(second);
      const specA = await fs.readFile(path.join(first, "spec.md"), "utf8");
      const specB = await fs.readFile(path.join(second, "spec.md"), "utf8");
      expect(specA).toBe(specB);
      expect(specA).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
      expect(specA).not.toContain("exportedAt");
      expect(specA).toContain("Untrusted content");
      expect(specA).toContain("Home / Light");
      expect(specA).toContain("color/brand/primary");
      expect(specA).toMatchSnapshot();

      const metadata = JSON.parse(
        await fs.readFile(path.join(first, "metadata.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(metadata.nodeId).toBe("3:106");
      expect(metadata.pageId).toBe("0:1");
      expect(metadata.fingerprint).toBe("a".repeat(64));
      expect(metadata.source).toBe("live");
      expect(metadata.specFormatVersion).toBe(1);
      expect(Array.isArray(metadata.artifacts)).toBe(true);
      expect((metadata.artifacts as unknown[]).length).toBe(3);

      const assets = JSON.parse(
        await fs.readFile(path.join(first, "assets", "index.json"), "utf8"),
      ) as { nodeId: string; assets: unknown[] };
      expect(assets.nodeId).toBe("3:106");
      expect(assets.assets).toEqual([]);
    } finally {
      await cleanup(first);
      await cleanup(second);
    }
  });

  it("still writes metadata when design.json is missing", async () => {
    const root = await makeTempDir();
    try {
      const png = Buffer.from([1, 2, 3, 4]);
      await fs.writeFile(path.join(root, "preview.png"), png);
      const result = await finalizeScreenBundle({
        bundleDir: root,
        nodeId: "3:106",
        pageId: "0:1",
        pageName: "01 Light",
        fingerprint: "b".repeat(64),
        source: "cache",
        formats: ["png"],
        artifacts: [
          {
            artifactId: "preview",
            name: "preview.png",
            kind: "png",
            mime: "image/png",
            size: png.byteLength,
            sha256: hashBytes(png),
            relPath: "preview.png",
          },
        ],
      });
      expect(result.warnings.join(" ")).toContain("design.json is missing");
      expect(result.specPath).toBeUndefined();
      await expect(fs.stat(path.join(root, "spec.md"))).rejects.toMatchObject({ code: "ENOENT" });
      const metadata = JSON.parse(await fs.readFile(path.join(root, "metadata.json"), "utf8")) as {
        source: string;
        artifacts: unknown[];
      };
      expect(metadata.source).toBe("cache");
      expect(metadata.artifacts).toHaveLength(1);
      expect(result.files.some((file) => file.path === "metadata.json")).toBe(true);
    } finally {
      await cleanup(root);
    }
  });

  it("keeps supplement.json and records its checksum", async () => {
    const root = await makeTempDir();
    try {
      await buildBundle(root);
      const supplement = JSON.parse(
        await fs.readFile(path.join(root, "supplement.json"), "utf8"),
      ) as NodeSupplement;
      expect(supplement.schemaVersion).toBe(1);
      const metadata = JSON.parse(await fs.readFile(path.join(root, "metadata.json"), "utf8")) as {
        artifacts: Array<{ path: string; sha256: string }>;
      };
      const entry = metadata.artifacts.find((artifact) => artifact.path === "supplement.json");
      expect(entry?.sha256).toHaveLength(64);
    } finally {
      await cleanup(root);
    }
  });
});
