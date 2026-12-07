import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createManifest,
  loadManifest,
  manifestFilePath,
  mergeManifestItem,
  recountManifest,
  recordFiles,
  reuseFingerprints,
  verifyManifestItem,
  writeManifest,
} from "../src/exports/manifest";
import { cleanup, makeTempDir } from "./helpers";

describe("design manifest", () => {
  it("writes, reads and verifies file checksums", async () => {
    const root = await makeTempDir();
    try {
      await fs.writeFile(path.join(root, "design.json"), '{"id":"3:106"}\n');
      await fs.writeFile(path.join(root, "preview.png"), "png");
      const files = await recordFiles(root, [
        { absolute: path.join(root, "design.json"), kind: "design", mime: "application/json" },
        { absolute: path.join(root, "preview.png"), kind: "png", mime: "image/png" },
      ]);
      expect(files).toHaveLength(2);
      expect(files[0]?.path).toBe("design.json");

      const manifest = createManifest({
        document: { localId: "doc_12345678", name: "Synthetic" },
        outputRoot: root,
        exportedAt: "2026-12-07T10:00:00.000Z",
      });
      const item = {
        id: "node-3-106",
        nodeId: "3:106",
        name: "Home",
        pageId: "0:1",
        pageName: "01 Light",
        index: 1,
        dir: "01-home--3-106",
        fingerprint: "a".repeat(64),
        status: "complete" as const,
        files,
      };
      mergeManifestItem(manifest, item);
      recountManifest(manifest);
      await writeManifest(root, manifest);

      expect(JSON.parse(await fs.readFile(manifestFilePath(root), "utf8"))).toMatchObject({
        schemaVersion: 1,
        generator: "figbridge",
        counts: { total: 1, complete: 1 },
      });
      const loaded = await loadManifest(root, (message) => {
        throw new Error(message);
      });
      expect(loaded?.items[0]?.id).toBe("node-3-106");
      expect((await verifyManifestItem(root, loaded?.items[0] ?? item)).ok).toBe(true);
      expect(reuseFingerprints(loaded)).toEqual({ "node-3-106": "a".repeat(64) });

      await fs.writeFile(path.join(root, "preview.png"), "tampered");
      const verified = await verifyManifestItem(root, loaded?.items[0] ?? item);
      expect(verified.ok).toBe(false);
      expect(verified.mismatched).toContain("preview.png");
    } finally {
      await cleanup(root);
    }
  });

  it("rejects an invalid manifest without throwing", async () => {
    const root = await makeTempDir();
    try {
      await fs.writeFile(manifestFilePath(root), '{"schemaVersion":9}');
      const warnings: string[] = [];
      const manifest = await loadManifest(root, (message) => warnings.push(message));
      expect(manifest).toBeNull();
      expect(warnings.join(" ")).toContain("failed validation");
    } finally {
      await cleanup(root);
    }
  });
});
