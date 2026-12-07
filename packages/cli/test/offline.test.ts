import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  fingerprintForNode,
  loadOfflineCache,
  lookupCachedArtifact,
} from "../src/offline/cache-reader";
import { latestInventory } from "../src/offline/inventory";
import { cleanup, makeInventory, makeTempDir, writeCacheFixture } from "./helpers";

describe("offline cache", () => {
  it("validates indexes, finds artifacts by settings and verifies checksums", async () => {
    const home = await makeTempDir();
    try {
      const fixture = await writeCacheFixture({
        home,
        documentId: "doc_12345678",
        documentName: "Synthetic",
        format: "png",
        settingsKey: JSON.stringify({ scale: 2 }),
        inventory: makeInventory({ documentId: "doc_12345678", documentName: "Synthetic" }),
      });
      const cache = await loadOfflineCache(home);
      expect(cache.documents).toHaveLength(1);
      const warnings: string[] = [];
      const match = await lookupCachedArtifact(
        cache,
        { nodeId: "3:106", formats: ["png"], settings: { scale: 2 } },
        (message) => warnings.push(message),
      );
      expect(match?.artifactPath).toBe(fixture.artifactPath);
      expect(match?.artifact.sha256).toBe(fixture.sha256);

      const wrongScale = await lookupCachedArtifact(
        cache,
        { nodeId: "3:106", formats: ["png"], settings: { scale: 1 } },
        (message) => warnings.push(message),
      );
      expect(wrongScale).toBeUndefined();

      const corruptedBytes = Buffer.from("X".repeat(Buffer.byteLength("fake-png-bytes")));
      await fs.writeFile(fixture.artifactPath, corruptedBytes);
      const corrupted = await lookupCachedArtifact(
        cache,
        { nodeId: "3:106", formats: ["png"] },
        (message) => warnings.push(message),
      );
      expect(corrupted).toBeUndefined();
      expect(warnings.some((warning) => warning.includes("checksum"))).toBe(true);
    } finally {
      await cleanup(home);
    }
  });

  it("ignores corrupt indexes with a warning", async () => {
    const home = await makeTempDir();
    try {
      await writeCacheFixture({
        home,
        documentId: "doc_12345678",
        documentName: "Synthetic",
        format: "json",
        fingerprint: "b".repeat(64),
        settingsKey: "{}",
      });
      const bad = path.join(home, "cache", "doc_badbadbad");
      await fs.mkdir(bad, { recursive: true });
      await fs.writeFile(path.join(bad, "index.json"), "{not json");
      const cache = await loadOfflineCache(home);
      expect(cache.documents).toHaveLength(1);
      expect(cache.warnings.join(" ")).toContain("corrupt cache index");
      expect(fingerprintForNode(cache, "3:106")).toBe("b".repeat(64));
    } finally {
      await cleanup(home);
    }
  });

  it("selects the newest inventory snapshot", async () => {
    const home = await makeTempDir();
    try {
      const older = makeInventory({ documentId: "doc_11111111", documentName: "Older" });
      older.scannedAt = "2026-01-01T00:00:00.000Z";
      older.pages[0]!.scannedAt = older.scannedAt;
      const newer = makeInventory({ documentId: "doc_22222222", documentName: "Newer" });
      newer.scannedAt = "2026-12-07T10:00:00.000Z";
      newer.pages[0]!.scannedAt = newer.scannedAt;
      await writeCacheFixture({
        home,
        documentId: "doc_11111111",
        documentName: "Older",
        inventory: older,
      });
      await writeCacheFixture({
        home,
        documentId: "doc_22222222",
        documentName: "Newer",
        inventory: newer,
      });
      const cache = await loadOfflineCache(home);
      const selection = latestInventory(cache.documents);
      expect(selection?.documentName).toBe("Newer");
    } finally {
      await cleanup(home);
    }
  });
});
