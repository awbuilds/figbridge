import { describe, expect, it } from "vitest";
import { BridgeError } from "@figbridge/shared";
import { collectStyles, toStyleInfo } from "./styles";
import { collectVariables } from "./variables";
import { collectComponents } from "./components";
import { collectPrototype } from "./prototype";
import type { PluginEnv } from "../env";
import { fake, makePage, makeSceneNode } from "../testing/mocks";

const emptyStyleLookups = {
  getLocalPaintStylesAsync: async () => [],
  getLocalTextStylesAsync: async () => [],
  getLocalEffectStylesAsync: async () => [],
  getLocalGridStylesAsync: async () => [],
};

describe("toStyleInfo", () => {
  it("serialises text typography without inventing a weight", () => {
    const style = fake<BaseStyle>({
      id: "S:1",
      key: "key_text",
      name: "Heading/Large",
      description: "Page title",
      remote: false,
      type: "TEXT",
      fontName: { family: "Inter", style: "Bold" },
      fontSize: 32,
      lineHeight: { unit: "PIXELS", value: 40 },
      letterSpacing: { unit: "PERCENT", value: 1.5 },
      paragraphSpacing: 12,
      textCase: "UPPER",
    });

    const info = toStyleInfo(style);
    expect(info).toMatchObject({
      id: "S:1",
      name: "Heading/Large",
      styleType: "TEXT",
      fontName: { family: "Inter", style: "Bold" },
      fontSize: 32,
      lineHeight: { unit: "PIXELS", value: 40 },
      letterSpacing: { unit: "PERCENT", value: 1.5 },
      paragraphSpacing: 12,
      textCase: "UPPER",
    });
    expect(info?.fontWeight).toBeUndefined();
  });

  it("serialises paint, effect and grid styles", () => {
    const paint = toStyleInfo(
      fake<BaseStyle>({
        id: "S:2",
        key: "key_paint",
        name: "Surface",
        description: "",
        remote: false,
        type: "PAINT",
        paints: [{ type: "SOLID", color: { r: 0.1, g: 0.2, b: 0.3 }, opacity: 1 }],
      }),
    );
    expect(paint?.paints?.[0]).toMatchObject({ type: "SOLID", color: { r: 0.1, g: 0.2, b: 0.3 } });

    const effect = toStyleInfo(
      fake<BaseStyle>({
        id: "S:3",
        key: "key_effect",
        name: "Shadow",
        description: "",
        remote: false,
        type: "EFFECT",
        effects: [
          {
            type: "DROP_SHADOW",
            color: { r: 0, g: 0, b: 0, a: 0.2 },
            offset: { x: 0, y: 4 },
            radius: 12,
            spread: 0,
            visible: true,
            blendMode: "NORMAL",
          },
        ],
      }),
    );
    expect(effect?.effects?.[0]).toMatchObject({ type: "DROP_SHADOW", radius: 12 });

    const grid = toStyleInfo(
      fake<BaseStyle>({
        id: "S:4",
        key: "key_grid",
        name: "Columns",
        description: "",
        remote: false,
        type: "GRID",
        layoutGrids: [{ pattern: "COLUMNS", alignment: "STRETCH", gutterSize: 16, count: 4 }],
      }),
    );
    expect(grid?.layoutGrids).toHaveLength(1);
  });

  it("returns undefined for style types outside protocol v1", () => {
    expect(
      toStyleInfo(
        fake<BaseStyle>({
          id: "S:5",
          key: "k",
          name: "Motion",
          description: "",
          remote: false,
          type: "CUSTOM_ANIMATION",
        }),
      ),
    ).toBeUndefined();
  });
});

describe("collectStyles", () => {
  it("notes that text font weight is unavailable", async () => {
    const env = fake<PluginEnv>({
      ...emptyStyleLookups,
      getLocalTextStylesAsync: async () => [
        fake<BaseStyle>({
          id: "S:1",
          key: "k",
          name: "Body",
          description: "",
          remote: false,
          type: "TEXT",
          fontName: { family: "Inter", style: "Regular" },
          fontSize: 14,
          lineHeight: { unit: "AUTO" },
          letterSpacing: { unit: "PIXELS", value: 0 },
          paragraphSpacing: 0,
          textCase: "ORIGINAL",
        }),
      ],
    });

    const payload = await collectStyles(env);
    expect(payload.styles).toHaveLength(1);
    expect(payload.styles[0]?.lineHeight).toBeUndefined();
    expect(payload.unsupported?.join(" ")).toContain("font weight is not exposed");
    expect(payload.unsupported?.join(" ")).toContain("Auto line height");
  });
});

describe("collectVariables", () => {
  it("maps colours, values per mode and skips unsupported resolved types", async () => {
    const env = fake<PluginEnv>({
      variables: {
        getLocalVariableCollectionsAsync: async () => [
          fake<VariableCollection>({
            id: "VC:1",
            name: "Tokens",
            modes: [{ modeId: "m1", name: "Light" }],
            defaultModeId: "m1",
            remote: false,
            hiddenFromPublishing: false,
            variableIds: ["V:1", "V:2"],
          }),
        ],
        getLocalVariablesAsync: async () => [
          fake<Variable>({
            id: "V:1",
            name: "surface",
            variableCollectionId: "VC:1",
            resolvedType: "COLOR",
            valuesByMode: { m1: { r: 1, g: 1, b: 1, a: 1 } },
            description: "Page background",
            remote: false,
            scopes: ["ALL_FILLS"],
            codeSyntax: { WEB: "var(--surface)" },
          }),
          fake<Variable>({
            id: "V:2",
            name: "motion/ease",
            variableCollectionId: "VC:1",
            resolvedType: "EASING",
            valuesByMode: { m1: { type: "EASE_IN" } },
            description: "",
            remote: false,
            scopes: [],
            codeSyntax: {},
          }),
        ],
        getVariableByIdAsync: async () => null,
        getVariableCollectionByIdAsync: async () => null,
      },
    });

    const payload = await collectVariables(env);

    expect(payload.collections).toEqual([
      {
        id: "VC:1",
        name: "Tokens",
        modes: [{ modeId: "m1", name: "Light" }],
        defaultModeId: "m1",
        remote: false,
        hiddenFromPublishing: false,
        variableCount: 2,
      },
    ]);
    expect(payload.variables).toHaveLength(1);
    expect(payload.variables[0]).toMatchObject({
      id: "V:1",
      name: "surface",
      collectionId: "VC:1",
      resolvedType: "COLOR",
      valuesByMode: { m1: { r: 1, g: 1, b: 1, a: 1 } },
      description: "Page background",
      codeSyntax: { WEB: "var(--surface)" },
    });
    expect(payload.unsupported?.join(" ")).toContain("EASING");
  });
});

describe("collectComponents", () => {
  it("scans only the requested page", async () => {
    const otherPage = makePage({ id: "0:9", name: "Other" });
    const page = makePage({ id: "0:1", name: "Components" });
    const component = makeSceneNode({
      id: "2:1",
      name: "Button",
      type: "COMPONENT",
      width: 100,
      height: 40,
      parent: page,
      description: "",
      key: "key",
      remote: false,
      variantProperties: null,
      componentPropertyDefinitions: {},
      children: [],
    });
    const targetPage = makePage({
      id: "0:1",
      name: "Components",
      children: [component],
      findAllWithCriteria: () => [component],
    });

    const env = fake<PluginEnv>({ root: { children: [targetPage, otherPage] } });
    const payload = await collectComponents(env, "0:1");

    expect(payload.components).toHaveLength(1);
    expect(payload.components[0]?.pageId).toBe("0:1");
    expect(payload.unsupported?.join(" ")).toContain("local components");

    await expect(collectComponents(env, "0:missing")).rejects.toBeInstanceOf(BridgeError);
  });
});

describe("collectPrototype", () => {
  it("serialises flows and reactions, and names unsupported action payloads", async () => {
    const page = makePage({
      id: "0:1",
      name: "Flow",
      flowStartingPoints: [{ nodeId: "1:1", name: "Main" }],
    });
    const node = makeSceneNode({
      id: "1:1",
      name: "Home",
      type: "FRAME",
      parent: page,
      reactions: [
        {
          trigger: { type: "ON_CLICK" },
          actions: [
            {
              type: "NODE",
              destinationId: "1:2",
              navigation: "NAVIGATE",
              transition: { type: "DISSOLVE", duration: 0.3 },
            },
          ],
        },
        {
          trigger: null,
          action: { type: "SET_VARIABLE", variableId: "V:1" },
        },
      ],
    });
    const targetPage = makePage({
      id: "0:1",
      name: "Flow",
      flowStartingPoints: [{ nodeId: "1:1", name: "Main" }],
      findAll: () => [node],
    });

    const env = fake<PluginEnv>({ root: { children: [targetPage] } });
    const payload = await collectPrototype(env, "0:1");

    expect(payload.prototype.flows).toEqual([
      { id: "0:1/1:1", name: "Main", startingNodeId: "1:1", pageId: "0:1" },
    ]);
    expect(payload.prototype.reactions).toHaveLength(2);
    expect(payload.prototype.reactions?.[0]).toMatchObject({
      nodeId: "1:1",
      trigger: { type: "ON_CLICK" },
      actions: [{ type: "NODE", destinationId: "1:2", navigation: "NAVIGATE" }],
    });
    expect(payload.prototype.reactions?.[1]?.actions).toEqual([{ type: "SET_VARIABLE" }]);
    expect(payload.unsupported?.join(" ")).toContain("SET_VARIABLE");
  });
});
