import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { generateTokens } from "../src/node/tokens.js";
import type { NodeSupplement } from "../src/types.js";

async function input() {
  const base = path.resolve(import.meta.dirname, "../../../examples/demo/home");
  const supplement = JSON.parse(
    await readFile(path.join(base, "supplement.json"), "utf8"),
  ) as NodeSupplement;
  const variables = Object.values(supplement.variableMap ?? {});
  return {
    variables,
    collections: [
      {
        id: "var/collection/brand",
        name: "brand",
        modes: [{ modeId: "var/mode/light", name: "Light" }],
        defaultModeId: "var/mode/light",
      },
    ],
    styles: Object.values(supplement.styleMap ?? {}),
  };
}

describe("generateTokens", () => {
  it("emits color tokens as JSON, CSS and Markdown", async () => {
    const generated = generateTokens(await input());
    expect(generated.css).toContain("--color-sage");
    expect(generated.css).toContain("#42806c");
    expect(generated.markdown).toContain("color / sage");
    expect(JSON.stringify(generated.tokens)).toContain("$value");
  });

  it("is deterministic for the same input", async () => {
    const data = await input();
    expect(generateTokens(data)).toEqual(generateTokens(data));
  });

  it("merges the same variable name from light and dark collections", () => {
    const generated = generateTokens({
      variables: [
        {
          id: "light-sage",
          name: "sage",
          collectionId: "light",
          resolvedType: "COLOR",
          valuesByMode: { "light-1": { r: 0.26, g: 0.5, b: 0.42 } },
        },
        {
          id: "dark-sage",
          name: "sage",
          collectionId: "dark",
          resolvedType: "COLOR",
          valuesByMode: { "dark-1": { r: 0.56, g: 0.77, b: 0.69 } },
        },
      ],
      collections: [
        {
          id: "light",
          name: "Light",
          modes: [{ modeId: "light-1", name: "Light" }],
          defaultModeId: "light-1",
        },
        {
          id: "dark",
          name: "Dark",
          modes: [{ modeId: "dark-1", name: "Dark" }],
          defaultModeId: "dark-1",
        },
      ],
      styles: [],
    });
    expect(generated.warnings.join("\n")).not.toContain("Duplicate token path");
    const sage = generated.tokens.sage as {
      $value: string;
      $extensions: { figbridge: { modes: Record<string, string> } };
    };
    expect(sage.$value).toBe("#42806b");
    expect(sage.$extensions.figbridge.modes).toEqual({
      "Dark / Dark": "#8fc4b0",
      "Light / Light": "#42806b",
    });
  });

  it("warns for a paint style without a solid colour", () => {
    const generated = generateTokens({
      variables: [],
      collections: [],
      styles: [
        {
          id: "style/gradient",
          name: "gradient/brand",
          styleType: "PAINT",
          paints: [{ type: "GRADIENT_LINEAR" }],
        },
      ],
    });
    expect(generated.warnings.join("\n")).toContain("no solid colour");
  });
});
