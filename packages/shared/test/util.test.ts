import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeLocalDocumentId } from "../src/document-id.js";
import {
  safeJoin,
  sanitizeFilename,
  screenDirectoryName,
  settingsKey,
  slugify,
} from "../src/node/sanitize.js";
import { BridgeError } from "../src/errors.js";

describe("safe path and filename helpers", () => {
  it("rejects traversal in safeJoin", () => {
    expect(() => safeJoin("/tmp/root", "..", "escape")).toThrowError(BridgeError);
    expect(() => safeJoin("/tmp/root", "/etc/passwd")).toThrowError(BridgeError);
    expect(safeJoin("/tmp/root", "a", "b")).toBe(path.resolve("/tmp/root/a/b"));
  });

  it("sanitizes reserved names, separators and control characters", () => {
    expect(sanitizeFilename("../../etc/passwd")).not.toContain("/");
    expect(sanitizeFilename("CON")).toBe("_CON");
    expect(sanitizeFilename("  ..  ")).toBe("untitled");
    expect(sanitizeFilename("a\u0000b")).toBe("ab");
  });

  it("builds stable screen directory names", () => {
    expect(screenDirectoryName(3, "Home / Dashboard", "3:106")).toBe("03-home-dashboard--3-106");
    expect(slugify("Über Home")).toBe("uber-home");
  });

  it("produces a stable settings key independent of object key order", () => {
    expect(settingsKey({ b: 2, a: 1 })).toBe(settingsKey({ a: 1, b: 2 }));
  });
});

describe("local document identity", () => {
  it("is stable and changes with the document or pages", () => {
    const first = computeLocalDocumentId("BabySpend", ["0:1", "0:2"]);
    expect(first).toBe(computeLocalDocumentId("BabySpend", ["0:1", "0:2"]));
    expect(first).toMatch(/^doc_[a-f0-9]{16}$/);
    expect(first).not.toBe(computeLocalDocumentId("BabySpend", ["0:1"]));
    expect(first).not.toBe(computeLocalDocumentId("Other", ["0:1", "0:2"]));
  });
});
