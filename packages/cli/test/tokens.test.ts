import { describe, expect, it } from "vitest";
import type { StyleInfo, VariableCollectionInfo, VariableInfo } from "@figbridge/shared";
import { generateTokens } from "@figbridge/shared/node";

const collections: VariableCollectionInfo[] = [
  {
    id: "collection-1",
    name: "Brand",
    modes: [
      { modeId: "mode-light", name: "Light" },
      { modeId: "mode-dark", name: "Dark" },
    ],
    defaultModeId: "mode-light",
  },
];

const variables: VariableInfo[] = [
  {
    id: "variable-primary",
    name: "brand/primary",
    collectionId: "collection-1",
    resolvedType: "COLOR",
    valuesByMode: {
      "mode-light": { r: 0.2, g: 0.4, b: 1 },
      "mode-dark": { r: 0.1, g: 0.2, b: 0.6 },
    },
  },
  {
    id: "variable-alias",
    name: "button/background",
    collectionId: "collection-1",
    resolvedType: "COLOR",
    valuesByMode: {
      "mode-light": { type: "VARIABLE_ALIAS", id: "variable-primary" },
    },
  },
  {
    id: "variable-gap",
    name: "spacing/gap",
    collectionId: "collection-1",
    resolvedType: "FLOAT",
    valuesByMode: { "mode-light": 12 },
  },
];

const styles: StyleInfo[] = [
  {
    id: "style-text",
    name: "Type/Body",
    styleType: "TEXT",
    fontName: { family: "Inter", style: "Regular" },
    fontSize: 16,
    fontWeight: 400,
    lineHeight: { unit: "PIXELS", value: 24 },
  },
  {
    id: "style-grid",
    name: "Grid/Columns",
    styleType: "GRID",
  },
];

describe("token generation", () => {
  it("generates colour, alias, spacing, typography and CSS output", () => {
    const generated = generateTokens({ variables, collections, styles });
    const brand = generated.tokens as Record<string, Record<string, Record<string, unknown>>>;
    expect(brand.brand?.primary?.$value).toBe("#3366ff");
    expect(brand.button?.background?.$value).toBe("#1a3399");
    expect(brand.spacing?.gap?.$value).toBe(12);
    expect(brand.Type?.Body?.$type).toBe("typography");
    expect(generated.css).toContain("--brand-primary: #3366ff;");
    expect(generated.css).toContain("--spacing-gap: 12;");
    expect(generated.markdown).toContain("| brand / primary | color |");
    expect(generated.warnings.some((warning) => warning.includes("Grid style"))).toBe(true);
  });

  it("records multiple modes", () => {
    const generated = generateTokens({ variables, collections, styles });
    const record = (generated.tokens as Record<string, Record<string, Record<string, unknown>>>)
      .brand?.primary;
    const extensions = record?.$extensions as Record<string, Record<string, unknown>>;
    const modes = extensions.figbridge?.modes as Record<string, unknown>;
    expect(modes.Light).toBe("#3366ff");
    expect(modes.Dark).toBe("#1a3399");
  });
});
