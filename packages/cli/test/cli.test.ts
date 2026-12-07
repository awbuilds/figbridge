import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createProgram, runCli } from "../src/cli";
import { cleanup, createTestIo, makeInventory, makeTempDir, writeCacheFixture } from "./helpers";

function lastJson(text: string): Record<string, unknown> {
  const lines = text.trim().split("\n");
  const line = lines[lines.length - 1] ?? "{}";
  return JSON.parse(line) as Record<string, unknown>;
}

async function cacheHome(): Promise<{ home: string; out: string }> {
  const home = await makeTempDir();
  const out = await makeTempDir();
  await writeCacheFixture({
    home,
    documentId: "doc_12345678",
    documentName: "Synthetic",
    inventory: makeInventory({ documentId: "doc_12345678", documentName: "Synthetic" }),
  });
  return { home, out };
}

describe("CLI wiring", () => {
  it("lists every command in help", () => {
    const { io } = createTestIo();
    const help = createProgram(io).helpInformation();
    for (const command of [
      "start",
      "stop",
      "status",
      "doctor",
      "connect",
      "disconnect",
      "sessions",
      "document",
      "pages",
      "screens",
      "selection",
      "node",
      "inspect",
      "screenshot",
      "export",
      "export-screen",
      "export-page",
      "export-all",
      "tokens",
      "components",
      "styles",
      "prototype",
      "search",
      "cache",
    ]) {
      expect(help).toContain(`  ${command}`);
    }
    expect(help).toContain("--offline");
    expect(help).toContain("--json");
  });

  it("does not advertise JPG quality and documents resume defaults", () => {
    const { io } = createTestIo();
    const program = createProgram(io);
    const screenshot = program.commands.find((command) => command.name() === "screenshot");
    const exportCommand = program.commands.find((command) => command.name() === "export");
    const exportPage = program.commands.find((command) => command.name() === "export-page");
    const exportAll = program.commands.find((command) => command.name() === "export-all");
    expect(screenshot?.helpInformation()).not.toContain("--quality");
    expect(exportCommand?.helpInformation()).not.toContain("--quality");
    for (const command of [exportPage, exportAll]) {
      const help = command?.helpInformation() ?? "";
      expect(help).toContain("not the default");
      expect(help).toContain("re-export every planned screen");
      expect(help).toContain("--resume");
      expect(help).toContain("--force");
    }
  });

  it("returns 0 for --version and 2 for an unknown command", async () => {
    const versionIo = createTestIo();
    expect(await runCli(["--version"], { io: versionIo.io })).toBe(0);
    expect(versionIo.out.text()).toContain("0.0.1");
    const badIo = createTestIo();
    expect(await runCli(["definitely-not-a-command"], { io: badIo.io })).toBe(2);
  });

  it("rejects a non-loopback --server with exit 8 and a JSON error", async () => {
    const capture = createTestIo();
    const code = await runCli(["document", "--json", "--server", "http://example.com"], {
      io: capture.io,
    });
    expect(code).toBe(8);
    const envelope = lastJson(capture.out.text());
    expect(envelope.ok).toBe(false);
    expect((envelope.error as { code: string }).code).toBe("VALIDATION_FAILED");
  });

  it("reads the document from a temp FIGBRIDGE_HOME cache", async () => {
    const { home, out } = await cacheHome();
    try {
      const capture = createTestIo({ cwd: home, env: { FIGBRIDGE_HOME: home } });
      const code = await runCli(["document", "--offline", "--json"], { io: capture.io });
      expect(code).toBe(0);
      const envelope = lastJson(capture.out.text());
      expect(envelope.ok).toBe(true);
      expect((envelope.data as { documentName: string }).documentName).toBe("Synthetic");
      expect((envelope.meta as { source: string }).source).toBe("cache");
      void out;
    } finally {
      await cleanup(home);
      await cleanup(out);
    }
  });

  it("plans export-all offline with --dry-run and writes nothing", async () => {
    const { home, out } = await cacheHome();
    const output = path.join(out, "designs");
    try {
      const capture = createTestIo({ cwd: home, env: { FIGBRIDGE_HOME: home } });
      const code = await runCli(
        [
          "export-all",
          "--offline",
          "--dry-run",
          "--json",
          "--output",
          output,
          "--formats",
          "json,png",
        ],
        { io: capture.io },
      );
      expect(code).toBe(0);
      const envelope = lastJson(capture.out.text());
      expect(envelope.ok).toBe(true);
      const data = envelope.data as {
        dryRun: boolean;
        plan: { items: Array<{ index: number; dir: string; formats: string[] }> };
      };
      expect(data.dryRun).toBe(true);
      expect(data.plan.items).toHaveLength(1);
      expect(data.plan.items[0]?.index).toBe(1);
      expect(data.plan.items[0]?.formats).toContain("json");
      await expect(fs.stat(output)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await cleanup(home);
      await cleanup(out);
    }
  });

  it("fails with CACHE_MISS (10) when no offline snapshot exists", async () => {
    const home = await makeTempDir();
    try {
      const capture = createTestIo({ cwd: home, env: { FIGBRIDGE_HOME: home } });
      const code = await runCli(["screens", "--offline", "--all", "--json"], { io: capture.io });
      expect(code).toBe(10);
      const envelope = lastJson(capture.out.text());
      expect((envelope.error as { code: string }).code).toBe("CACHE_MISS");
    } finally {
      await cleanup(home);
    }
  });

  it("refuses live-only commands in offline mode with exit 4", async () => {
    const home = await makeTempDir();
    try {
      const capture = createTestIo({ cwd: home, env: { FIGBRIDGE_HOME: home } });
      const code = await runCli(["selection", "--offline", "--json"], { io: capture.io });
      expect(code).toBe(4);
      const envelope = lastJson(capture.out.text());
      expect((envelope.error as { code: string }).code).toBe("OFFLINE");
    } finally {
      await cleanup(home);
    }
  });
});
