import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ExportProfile } from "@figbridge/shared";
import { buildExportPlan, matchesPattern } from "../src/exports/plan";
import { loadProfile } from "../src/exports/profile";
import { cleanup, makeScreen, makeTempDir } from "./helpers";

const profile: ExportProfile = {
  schemaVersion: 1,
  name: "Synthetic",
  categories: [
    {
      id: "app",
      label: "App screens",
      page: "01 Light",
      include: ["*"],
      theme: "light",
      device: "mobile",
      formats: ["json", "png"],
      output: "web/app",
    },
    {
      id: "dark",
      page: "02 Dark",
      formats: ["json", "svg"],
    },
  ],
  expected: { app: 2, dark: 1 },
};

describe("export planning", () => {
  it("matches globs and substrings", () => {
    expect(matchesPattern("Home / Light", "Home*")).toBe(true);
    expect(matchesPattern("Home / Light", "home")).toBe(true);
    expect(matchesPattern("Settings", "Home*")).toBe(false);
  });

  it("numbers screens globally and per category and keeps duplicate names distinct", () => {
    const pages = [
      {
        pageId: "0:1",
        pageName: "01 Light",
        pageIndex: 0,
        screens: [
          makeScreen({ id: "1:1", name: "Home" }),
          makeScreen({ id: "1:2", name: "Home" }),
          makeScreen({ id: "1:3", name: "Settings" }),
        ],
      },
      {
        pageId: "0:2",
        pageName: "02 Dark",
        pageIndex: 1,
        screens: [makeScreen({ id: "2:1", name: "Home Dark", pageId: "0:2", pageName: "02 Dark" })],
      },
    ];
    const plan = buildExportPlan({ pages, profile, documentName: "Synthetic" });
    expect(plan.items.map((item) => item.index)).toEqual([1, 2, 3, 4]);
    expect(plan.items.map((item) => item.categoryIndex)).toEqual([1, 2, 3, 1]);
    expect(plan.items[0]?.category).toBe("app");
    expect(plan.items[0]?.theme).toBe("light");
    expect(plan.items[0]?.formats).toEqual(["json", "png"]);
    expect(plan.items[3]?.formats).toEqual(["json", "svg"]);
    const dirs = plan.items.map((item) => item.dir);
    expect(new Set(dirs).size).toBe(dirs.length);
    expect(dirs[0]).not.toBe(dirs[1]);
    expect(dirs[0]?.startsWith("web/app/")).toBe(true);
    expect(plan.items[0]?.id).toBe(plan.items[0]?.id);
    expect(plan.expected).toEqual([
      { id: "app", label: "App screens", expected: 2, actual: 3, ok: false },
      { id: "dark", label: "dark", expected: 1, actual: 1, ok: true },
    ]);
    expect(plan.warnings.some((warning) => warning.includes("expected 2"))).toBe(true);
  });

  it("uses stable item ids derived from node ids", () => {
    const pages = [
      {
        pageId: "0:1",
        pageName: "01 Light",
        pageIndex: 0,
        screens: [makeScreen({ id: "3:106", name: "Home" })],
      },
    ];
    const first = buildExportPlan({ pages, profile });
    const second = buildExportPlan({ pages, profile });
    expect(first.items[0]?.id).toBe(second.items[0]?.id);
    expect(first.items[0]?.id).toContain("3-106");
  });

  it("skips screens outside every profile category and applies excludes", () => {
    const pages = [
      {
        pageId: "0:1",
        pageName: "01 Light",
        pageIndex: 0,
        screens: [
          makeScreen({ id: "1:1", name: "Home" }),
          makeScreen({ id: "1:2", name: "Settings" }),
        ],
      },
      {
        pageId: "0:9",
        pageName: "99 Scratch",
        pageIndex: 2,
        screens: [makeScreen({ id: "9:1", name: "Scratch", pageName: "99 Scratch" })],
      },
    ];
    const plan = buildExportPlan({ pages, profile, exclude: ["Settings"] });
    expect(plan.items.map((item) => item.name)).toEqual(["Home"]);
    expect(
      plan.warnings.some((warning) => warning.includes("did not match any profile category")),
    ).toBe(true);
  });

  it("never forwards a JPG quality setting", () => {
    const pages = [
      {
        pageId: "0:1",
        pageName: "01 Light",
        pageIndex: 0,
        screens: [makeScreen({ id: "3:106", name: "Home" })],
      },
    ];
    const withDefaults: ExportProfile = {
      schemaVersion: 1,
      name: "Jpg",
      categories: [{ id: "all", include: ["*"], formats: ["json", "jpg"] }],
      defaults: { jpgQuality: 80, pngScale: 1 },
    };
    const plan = buildExportPlan({ pages, profile: withDefaults });
    expect(plan.items[0]?.formats).toEqual(["json", "jpg"]);
    expect(plan.items[0]?.options.jpgQuality).toBeUndefined();
    expect(plan.items[0]?.options.pngScale).toBe(1);
  });

  it("rejects unknown profile keys with a validation error", async () => {
    const dir = await makeTempDir();
    try {
      const file = path.join(dir, "profile.json");
      await fs.writeFile(
        file,
        JSON.stringify({ schemaVersion: 1, name: "Bad", categories: [], unexpected: true }),
      );
      await expect(loadProfile(file, dir)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    } finally {
      await cleanup(dir);
    }
  });
});
