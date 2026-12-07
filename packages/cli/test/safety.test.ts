import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { describe, expect, it } from "vitest";
import type { ExportArtifactInfo } from "@figbridge/shared";
import { safeJoin, sanitizeFilename, screenDirectoryName } from "@figbridge/shared/node";
import { artifactTarget } from "../src/exports/assets";
import { renderTable } from "../src/output/table";
import { assertSafeOutputRoot, prepareOutputDirectory } from "../src/util/paths";
import { assertNodeId } from "../src/util/ids";
import { cleanup, makeTempDir } from "./helpers";

describe("path safety and names", () => {
  it("sanitizes untrusted names and builds stable screen directories", () => {
    expect(sanitizeFilename("../../etc/passwd")).not.toContain("/");
    expect(sanitizeFilename("CON")).toBe("_CON");
    expect(sanitizeFilename("")).toBe("untitled");
    expect(screenDirectoryName(3, "Home/Screen", "3:106")).toBe("03-home-screen--3-106");
    expect(screenDirectoryName(12, "  ", "9;1")).toBe("12-screen--9-1");
  });

  it("blocks path escapes", () => {
    expect(() => safeJoin("/tmp/root", "..", "escape")).toThrowError(
      /PATH_UNSAFE|Unsafe path|escaped/,
    );
    expect(() => safeJoin("/tmp/root", "ok", "child")).not.toThrow();
    expect(() => assertNodeId("../../etc")).toThrowError(/Invalid Figma node id/);
    expect(assertNodeId("3:106")).toBe("3:106");
  });

  it("refuses to overwrite a populated output directory unless forced", async () => {
    const root = await makeTempDir();
    try {
      await fs.writeFile(path.join(root, "keep.txt"), "keep");
      await expect(prepareOutputDirectory(root, false)).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
      });
      await prepareOutputDirectory(root, true);
      const entries = await fs.readdir(root);
      expect(entries).toEqual([]);
    } finally {
      await cleanup(root);
    }
  });

  it("refuses to --force delete home, cwd or ancestors", () => {
    expect(() => assertSafeOutputRoot(process.cwd())).toThrowError(/Refusing/);
    expect(() => assertSafeOutputRoot(os.homedir())).toThrowError(/Refusing/);
    expect(() => assertSafeOutputRoot(path.parse(process.cwd()).root)).toThrowError(/Refusing/);
    expect(() => assertSafeOutputRoot(path.join(process.cwd(), "designs"))).not.toThrow();
  });

  it("strips terminal control sequences from untrusted table text", () => {
    const payload =
      "\u001b]52;c;SGVsbG8=\u0007\u001b]8;;https://evil.example/\u001b\\Refund\u001b]8;;\u001b\\\u001b[2J\u001b[H";
    const table = renderTable([{ name: payload }], [{ header: "Name", value: (row) => row.name }]);
    expect(table).toContain("Refund");
    expect(table).not.toContain("\u001b");
  });

  it("deduplicates assets by checksum and sanitizes asset names", () => {
    const artifact: ExportArtifactInfo = {
      id: "asset-1",
      name: "../../evil image.png",
      kind: "image",
      mime: "image/png",
      size: 4,
      sha256: "a".repeat(64),
    };
    const usedNames = new Set<string>();
    const usedSha = new Map<string, { relPath: string; duplicate: boolean }>();
    const first = artifactTarget(artifact, usedNames, usedSha);
    expect(first.relPath.startsWith("assets/")).toBe(true);
    expect(first.relPath).not.toContain("../");
    const duplicate = artifactTarget(
      { ...artifact, id: "asset-2", name: "copy.png" },
      usedNames,
      usedSha,
    );
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.relPath).toBe(first.relPath);
  });
});
