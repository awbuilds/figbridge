import { describe, expect, it } from "vitest";
import { BridgeError } from "@figbridge/shared";
import { normalizeServerUrl } from "./url";
import { utf8Encode } from "./utf8";
import { sha256Hex } from "./sha256";
import { headerSafeName, safeArtifactName, sniffImageMime, slugFileName } from "./names";
import { computeBackoffDelay } from "./backoff";

function expectBridgeError(run: () => unknown, code: string): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(BridgeError);
    expect((error as BridgeError).code).toBe(code);
    return;
  }
  throw new Error(`Expected BridgeError ${code}`);
}

describe("normalizeServerUrl", () => {
  it("accepts loopback hosts and normalises the URL", () => {
    expect(normalizeServerUrl("127.0.0.1:3846")).toBe("http://127.0.0.1:3846");
    expect(normalizeServerUrl("http://localhost:4000/")).toBe("http://localhost:4000");
    expect(normalizeServerUrl(" http://127.0.0.1 ")).toBe("http://127.0.0.1:3846");
    expect(normalizeServerUrl("https://[::1]:3846")).toBe("https://[::1]:3846");
  });

  it("rejects remote hosts, credentials, paths and bad ports", () => {
    expectBridgeError(() => normalizeServerUrl("http://example.com:3846"), "FORBIDDEN");
    expectBridgeError(() => normalizeServerUrl("http://user:pass@127.0.0.1:3846"), "FORBIDDEN");
    expectBridgeError(() => normalizeServerUrl("http://127.0.0.1:3846/api"), "BAD_REQUEST");
    expectBridgeError(() => normalizeServerUrl("http://127.0.0.1:70000"), "BAD_REQUEST");
    expectBridgeError(() => normalizeServerUrl(""), "BAD_REQUEST");
  });
});

describe("utf8Encode", () => {
  it("encodes ASCII, multi-byte and astral characters", () => {
    expect([...utf8Encode("A")]).toEqual([0x41]);
    expect([...utf8Encode("é")]).toEqual([0xc3, 0xa9]);
    expect([...utf8Encode("€")]).toEqual([0xe2, 0x82, 0xac]);
    expect([...utf8Encode("😀")]).toEqual([0xf0, 0x9f, 0x98, 0x80]);
  });

  it("replaces lone surrogates instead of emitting invalid UTF-8", () => {
    expect([...utf8Encode("\ud800")]).toEqual([0xef, 0xbf, 0xbd]);
  });
});

describe("sha256Hex", () => {
  it("matches the FIPS 180-4 vectors", () => {
    expect(sha256Hex(new Uint8Array())).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex(utf8Encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex(utf8Encode("The quick brown fox jumps over the lazy dog"))).toBe(
      "d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592",
    );
  });
});

describe("artifact names and image sniffing", () => {
  it("slugifies Figma layer names into header-safe artifact names", () => {
    expect(slugFileName("03 · Home Screen")).toBe("03-home-screen");
    expect(slugFileName("***")).toBe("node");
    expect(headerSafeName("Ünicode name.svg", "asset.svg")).toBe("nicode-name.svg");
    expect(safeArtifactName("a".repeat(300), "fallback")).toHaveLength(60);
  });

  it("detects common image signatures", () => {
    expect(sniffImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d]))).toEqual({
      mime: "image/png",
      extension: "png",
    });
    expect(sniffImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toEqual({
      mime: "image/jpeg",
      extension: "jpg",
    });
    expect(sniffImageMime(new Uint8Array([1, 2, 3]))).toEqual({
      mime: "application/octet-stream",
      extension: "bin",
    });
  });
});

describe("computeBackoffDelay", () => {
  it("follows 1s, 2s, 4s, 8s, 15s and clamps at the last step", () => {
    const noJitter = () => 0.5;
    expect([1, 2, 3, 4, 5, 9].map((attempt) => computeBackoffDelay(attempt, noJitter))).toEqual([
      1_000, 2_000, 4_000, 8_000, 15_000, 15_000,
    ]);
  });

  it("applies bounded jitter", () => {
    expect(computeBackoffDelay(1, () => 0)).toBe(850);
    expect(computeBackoffDelay(1, () => 1)).toBe(1_150);
  });
});
