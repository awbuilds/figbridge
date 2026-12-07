import { describe, expect, it } from "vitest";
import { buildNodeSupplement, type SupplementDeps } from "./supplement";
import { fake, makePage, makeSceneNode, solidPaint } from "../testing/mocks";

interface Fixture {
  deps: SupplementDeps;
  page: ReturnType<typeof makePage>;
  frame: ReturnType<typeof makeSceneNode>;
  text: ReturnType<typeof makeSceneNode>;
}

const COLOR_VARIABLE = "V:1";
const ALIAS_VARIABLE = "V:2";
const MISSING_VARIABLE = "V:missing";

function fixture(): Fixture {
  const page = makePage({ id: "0:1", name: "Screens" });
  const frame = makeSceneNode({
    id: "1:1",
    name: "Card",
    type: "FRAME",
    parent: page,
    fills: [solidPaint({ r: 1, g: 1, b: 1 })],
    boundVariables: {
      cornerRadius: { type: "VARIABLE_ALIAS", id: COLOR_VARIABLE },
    },
    children: [],
  });
  const text = makeSceneNode({
    id: "1:2",
    name: "Title",
    type: "TEXT",
    parent: frame,
    characters: "Hello",
    fillStyleId: "S:1",
    textStyleId: "S:2",
    fills: [
      {
        type: "SOLID",
        color: { r: 0, g: 0, b: 0 },
        boundVariables: { color: { type: "VARIABLE_ALIAS", id: COLOR_VARIABLE } },
      },
    ],
    boundVariables: {
      fills: [{ type: "VARIABLE_ALIAS", id: COLOR_VARIABLE }],
      characters: { type: "VARIABLE_ALIAS", id: MISSING_VARIABLE },
    },
    getStyledTextSegments: () => [
      {
        start: 0,
        end: 5,
        characters: "Hello",
        fontName: { family: "Inter", style: "Bold" },
        fontWeight: 700,
        fontSize: 18,
        lineHeight: { unit: "PIXELS", value: 24 },
        letterSpacing: { unit: "PERCENT", value: 2 },
        textCase: "ORIGINAL",
        textDecoration: "NONE",
        fills: [solidPaint({ r: 0, g: 0, b: 0 })],
        hyperlink: { type: "URL", value: "https://example.com" },
      },
      {
        start: 5,
        end: 9,
        characters: "Node",
        fontName: { family: "Inter", style: "Regular" },
        fontWeight: 400,
        fontSize: 18,
        lineHeight: { unit: "AUTO" },
        letterSpacing: { unit: "PIXELS", value: 0 },
        textCase: "UPPER",
        textDecoration: "UNDERLINE",
        fills: [],
        hyperlink: { type: "NODE", value: "9:9" },
      },
    ],
  });
  const deps: SupplementDeps = {
    getStyleByIdAsync: async (id: string) => {
      if (id === "S:1") {
        return fake<BaseStyle>({
          id,
          key: "key_paint",
          name: "Surface",
          description: "",
          remote: false,
          type: "PAINT",
          paints: [solidPaint({ r: 1, g: 1, b: 1 })],
        });
      }
      if (id === "S:2") {
        return fake<BaseStyle>({
          id,
          key: "key_text",
          name: "Title",
          description: "",
          remote: false,
          type: "TEXT",
          fontName: { family: "Inter", style: "Bold" },
          fontSize: 18,
          lineHeight: { unit: "PIXELS", value: 24 },
          letterSpacing: { unit: "PERCENT", value: 2 },
          paragraphSpacing: 4,
          textCase: "ORIGINAL",
        });
      }
      return null;
    },
    getVariableByIdAsync: async (id: string) => {
      if (id === COLOR_VARIABLE) {
        return fake<Variable>({
          id,
          name: "surface/bg",
          variableCollectionId: "VC:1",
          resolvedType: "COLOR",
          valuesByMode: { m1: { type: "VARIABLE_ALIAS", id: ALIAS_VARIABLE } },
          description: "",
          remote: false,
          scopes: ["ALL_FILLS"],
          codeSyntax: {},
        });
      }
      if (id === ALIAS_VARIABLE) {
        return fake<Variable>({
          id,
          name: "palette/white",
          variableCollectionId: "VC:1",
          resolvedType: "COLOR",
          valuesByMode: { m1: { r: 1, g: 1, b: 1, a: 1 } },
          description: "",
          remote: false,
          scopes: ["ALL_FILLS"],
          codeSyntax: {},
        });
      }
      return null;
    },
    getLocalVariableCollectionsAsync: async () => [
      fake<VariableCollection>({
        id: "VC:1",
        name: "Tokens",
        modes: [{ modeId: "m1", name: "Light" }],
        defaultModeId: "m1",
        remote: false,
        hiddenFromPublishing: false,
        variableIds: [COLOR_VARIABLE, ALIAS_VARIABLE],
      }),
    ],
  };

  // wire the text node into the frame subtree
  Object.assign(frame as unknown as Record<string, unknown>, { children: [text] });

  return { deps, page, frame, text };
}

describe("buildNodeSupplement", () => {
  it("includes styles, variables, node bindings, modes and text segments", async () => {
    const { deps, page, frame, text } = fixture();

    const built = await buildNodeSupplement(frame, deps);
    const supplement = built.supplement;

    expect(supplement.schemaVersion).toBe(1);
    expect(supplement.nodeId).toBe("1:1");
    expect(supplement.pageId).toBe(page.id);

    expect(supplement.styleMap?.["S:1"]?.styleType).toBe("PAINT");
    expect(supplement.styleMap?.["S:2"]).toMatchObject({
      styleType: "TEXT",
      fontSize: 18,
      paragraphSpacing: 4,
      textCase: "ORIGINAL",
      lineHeight: { unit: "PIXELS", value: 24 },
      letterSpacing: { unit: "PERCENT", value: 2 },
    });

    expect(supplement.variableMap?.[COLOR_VARIABLE]?.name).toBe("surface/bg");
    expect(supplement.variableMap?.[ALIAS_VARIABLE]?.resolvedType).toBe("COLOR");
    expect(supplement.variableCollections?.[0]?.name).toBe("Tokens");

    const textBindings = supplement.boundVariablesByNode?.[text.id];
    expect(textBindings?.fills?.[0]).toMatchObject({
      variableId: COLOR_VARIABLE,
      variableName: "surface/bg",
      collectionName: "Tokens",
      resolvedType: "COLOR",
      aliasOfVariableId: ALIAS_VARIABLE,
      aliasOfName: "palette/white",
    });
    expect(textBindings?.paint?.[0]?.variableId).toBe(COLOR_VARIABLE);

    // Root node keeps the legacy flat map; other nodes do not leak into it.
    expect(supplement.boundVariables?.[frame.id]?.[0]?.variableId).toBe(COLOR_VARIABLE);
    expect(supplement.boundVariables?.[text.id]).toBeUndefined();

    const segments = supplement.styledTextSegments ?? [];
    expect(segments).toHaveLength(2);
    expect(segments.every((segment) => segment.nodeId === text.id)).toBe(true);
    expect(segments[0]).toMatchObject({
      start: 0,
      end: 5,
      characters: "Hello",
      fontWeight: 700,
      fontSize: 18,
      lineHeight: "24px",
      letterSpacing: "2%",
      hyperlink: "https://example.com",
    });
    expect(segments[1]?.lineHeight).toBe("AUTO");
    expect(segments[1]?.hyperlink).toBe("node:9:9");

    const unsupported = built.unsupported.join(" ");
    expect(unsupported).toContain(MISSING_VARIABLE);
    expect(unsupported).toContain("node:");
    expect(supplement.warnings?.join(" ")).toContain("boundVariablesByNode");
  });

  it("does not fabricate values for unresolved styles or variables", async () => {
    const { deps, frame } = fixture();
    const depsWithGaps: SupplementDeps = {
      ...deps,
      getStyleByIdAsync: async () => null,
      getVariableByIdAsync: async () => null,
    };

    const built = await buildNodeSupplement(frame, depsWithGaps);
    expect(built.supplement.styleMap).toBeUndefined();
    expect(built.supplement.variableMap).toBeUndefined();
    expect(built.supplement.boundVariables).toBeUndefined();
    expect(built.supplement.boundVariablesByNode).toBeUndefined();
    expect(built.unsupported.join(" ")).toContain("could not be resolved");
  });

  it("respects extraction flags", async () => {
    const { deps, frame } = fixture();
    const built = await buildNodeSupplement(frame, deps, {
      includeStyles: false,
      includeVariables: false,
      includePrototype: false,
    });

    expect(built.supplement.styleMap).toBeUndefined();
    expect(built.supplement.variableMap).toBeUndefined();
    expect(built.supplement.boundVariablesByNode).toBeUndefined();
    expect(built.supplement.reactions).toBeUndefined();
    expect(built.supplement.warnings?.join(" ")).toContain("excluded");
  });

  it("reports the main component of an instance", async () => {
    const page = makePage({ id: "0:1", name: "Page" });
    const main = makeSceneNode({
      id: "2:1",
      name: "Button",
      type: "COMPONENT",
      parent: page,
      remote: false,
    });
    const instance = makeSceneNode({
      id: "2:2",
      name: "Button/default",
      type: "INSTANCE",
      parent: page,
      variantProperties: { Size: "Large", State: "Default" },
      getMainComponentAsync: async () => main,
    });
    const { deps } = fixture();

    const built = await buildNodeSupplement(instance, deps);
    expect(built.supplement.mainComponent).toEqual({
      id: "2:1",
      name: "Button",
      type: "COMPONENT",
      remote: false,
    });
    expect(built.supplement.variantProperties).toEqual({ Size: "Large", State: "Default" });
  });
});
