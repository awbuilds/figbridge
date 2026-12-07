import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = path.join(packageRoot, "manifest.json");

interface Manifest {
  name: string;
  id: string;
  api: string;
  main: string;
  ui: string;
  editorType: string[];
  documentAccess?: string;
  networkAccess?: {
    allowedDomains: string[];
    devAllowedDomains?: string[];
    reasoning?: string;
  };
}

function readManifest(): Manifest {
  return JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
}

describe("manifest.json", () => {
  it("references the built entry points and dynamic-page access", () => {
    const manifest = readManifest();
    expect(manifest.id).toBe("figbridge-local-dev");
    expect(manifest.api).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.main).toBe("dist/main.js");
    expect(manifest.ui).toBe("dist/ui.html");
    expect(manifest.editorType).toEqual(["figma"]);
    expect(manifest.documentAccess).toBe("dynamic-page");
  });

  it("declares no network access except loopback during development", () => {
    const network = readManifest().networkAccess;
    expect(network).toBeDefined();
    expect(network?.allowedDomains).toEqual(["none"]);
    expect(network?.allowedDomains ?? []).not.toContain("http://localhost:3846");
    expect(network?.devAllowedDomains).toEqual(["http://localhost:3846"]);
    expect(network?.reasoning ?? "").toContain("localhost");
  });
});

const distMain = path.join(packageRoot, "dist", "main.js");
const distUi = path.join(packageRoot, "dist", "ui.html");
const built = existsSync(distMain) && existsSync(distUi);

describe.skipIf(!built)("build outputs", () => {
  it("bundle the main sandbox without Node builtins or the shared node entry", () => {
    const code = readFileSync(distMain, "utf8");
    expect(code.length).toBeGreaterThan(1_000);
    expect(code).not.toMatch(/(?:from\s*|require\()\s*["']node:/);
    expect(code).not.toContain("@figbridge/shared/node");
  });

  it("inline the UI bundle under a restrictive CSP", () => {
    const html = readFileSync(distUi, "utf8");
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("connect-src 'none'");
    expect(html).not.toContain("__FIGBRIDGE_UI_JS__");
    expect(html).not.toContain("__FIGBRIDGE_CSS__");
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+href=/i);
    expect(html).toContain("<script>");
  });
});
