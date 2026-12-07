import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { generateScreenSpec, type ScreenSpecInput } from "../src/node/spec.js";

async function demoInput(): Promise<ScreenSpecInput> {
  const base = path.resolve(import.meta.dirname, "../../../examples/demo/home");
  const [designText, supplementText] = await Promise.all([
    readFile(path.join(base, "design.json"), "utf8"),
    readFile(path.join(base, "supplement.json"), "utf8"),
  ]);
  return {
    design: JSON.parse(designText) as unknown,
    supplement: JSON.parse(supplementText) as ScreenSpecInput["supplement"],
    summary: {
      id: "demo:1",
      name: "Home",
      type: "FRAME",
      width: 390,
      height: 844,
      x: 0,
      y: 0,
    },
    metadata: {
      nodeId: "demo:1",
      pageId: "demo:0",
      pageName: "01 Light",
      theme: "light",
      device: "phone",
      fingerprint: "a".repeat(64),
      source: "synthetic fixture",
    },
    assets: [{ name: "heart.svg", path: "assets/heart.svg", kind: "vector" }],
  };
}

describe("generateScreenSpec", () => {
  it("is deterministic and contains no wall-clock timestamp", async () => {
    const input = await demoInput();
    const first = generateScreenSpec(input);
    const second = generateScreenSpec(input);
    expect(first).toBe(second);
    expect(first).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  });

  it("includes the untrusted-content warning and the extracted sections", async () => {
    const spec = generateScreenSpec(await demoInput());
    expect(spec).toContain("Untrusted content");
    expect(spec).toContain("## Component hierarchy and layout structure");
    expect(spec).toContain("## Colours and design tokens");
    expect(spec).toContain("## Typography");
    expect(spec).toContain("## Prototype navigation and actions");
    expect(spec).toContain("## Inferred implementation notes (not extracted)");
    expect(spec).toContain("Add expense");
    expect(spec).toContain("demo:40");
  });

  it("attributes root variable bindings only to the root node", async () => {
    const spec = generateScreenSpec(await demoInput());
    const colourTable =
      spec.split("## Colours and design tokens")[1]?.split("## Typography")[0] ?? "";
    const creamRow = colourTable.split("\n").find((line) => line.includes("#faf7f2")) ?? "";
    const whiteRow = colourTable.split("\n").find((line) => line.includes("#ffffff")) ?? "";
    expect(creamRow).toContain("color/sage");
    expect(whiteRow).not.toContain("color/sage");
  });

  it("escapes untrusted design text instead of emitting HTML", () => {
    const design = {
      document: {
        id: "x:1",
        name: "<img src=x onerror=alert(1)>",
        type: "FRAME",
        absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
        fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }],
        children: [
          {
            id: "x:2",
            name: "<script>alert(1)</script>",
            type: "TEXT",
            absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 12 },
            characters: "<script>alert(2)</script>",
            style: { fontFamily: "Inter", fontStyle: "Regular", fontSize: 12 },
          },
        ],
      },
    };
    const spec = generateScreenSpec({ design });
    expect(spec).not.toMatch(/(?<!\\)<img/);
    expect(spec).not.toMatch(/(?<!\\)<script/);
    expect(spec).toContain("\\<img");
  });

  it("rejects data without a node", () => {
    expect(() => generateScreenSpec({ design: null })).toThrowError(
      /does not contain a Figma node/,
    );
  });
});
