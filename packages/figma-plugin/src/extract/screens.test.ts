import { describe, expect, it } from "vitest";
import { collectPageComponents, scanPageScreens } from "./screens";
import { makePage, makeSceneNode } from "../testing/mocks";

describe("scanPageScreens", () => {
  it("loads the page before touching its children", async () => {
    const order: string[] = [];
    const page = makePage({ id: "0:1", name: "Screens" });
    const frame = makeSceneNode({ id: "1:1", name: "Home", type: "FRAME", parent: page });
    const originalLoad = page.loadAsync.bind(page);
    const mutable = page as unknown as { loadAsync: () => Promise<void>; children: unknown };
    Object.defineProperty(mutable, "loadAsync", {
      value: async () => {
        order.push("load");
        await originalLoad();
      },
    });
    Object.defineProperty(mutable, "children", {
      get: () => {
        order.push("children");
        return [frame];
      },
    });

    await scanPageScreens(page);

    expect(order).toEqual(["load", "children"]);
  });

  it("extracts top-level screens and screens inside nested sections", async () => {
    const page = makePage({ id: "0:1", name: "01 Light" });
    const topFrame = makeSceneNode({
      id: "1:1",
      name: "Home",
      type: "FRAME",
      parent: page,
      width: 390,
      height: 844,
      children: [],
    });
    const nestedFrame = makeSceneNode({
      id: "1:3",
      name: "Settings",
      type: "FRAME",
      parent: page,
      width: 390,
      height: 844,
      children: [],
    });
    const innerSection = makeSceneNode({
      id: "1:4",
      name: "Inner",
      type: "SECTION",
      parent: page,
      children: [nestedFrame],
    });
    const section = makeSceneNode({
      id: "1:2",
      name: "Flow",
      type: "SECTION",
      parent: page,
      children: [innerSection],
    });
    const component = makeSceneNode({
      id: "1:5",
      name: "Card",
      type: "COMPONENT",
      parent: page,
      children: [],
    });
    const pageWithNodes = makePage({
      id: "0:1",
      name: "01 Light",
      children: [topFrame, section, component],
    });

    const scan = await scanPageScreens(pageWithNodes);

    expect(scan.truncated).toBe(false);
    expect(scan.screens.map((screen) => screen.name)).toEqual(["Home", "Settings", "Card"]);
    expect(scan.sections.map((entry) => entry.name)).toEqual(["Flow", "Inner"]);

    const nested = scan.screens.find((screen) => screen.name === "Settings");
    expect(nested?.path).toEqual(["Flow", "Inner"]);
    expect(nested?.sectionId).toBe("1:4");

    const top = scan.screens.find((screen) => screen.name === "Home");
    expect(top?.path).toEqual([]);
    expect(top?.sectionId).toBeUndefined();
    expect(top?.pageId).toBe("0:1");
  });
});

describe("collectPageComponents", () => {
  it("loads the page and serialises component metadata", async () => {
    const page = makePage({ id: "0:1", name: "Components" });
    const variant = makeSceneNode({
      id: "2:2",
      name: "Size=Large",
      type: "COMPONENT",
      width: 120,
      height: 40,
      parent: page,
      description: "Large button",
      key: "key_variant",
      remote: false,
      variantProperties: { Size: "Large" },
      componentPropertyDefinitions: {},
      children: [],
    });
    const component = makeSceneNode({
      id: "2:1",
      name: "Button",
      type: "COMPONENT",
      width: 120,
      height: 40,
      parent: page,
      description: "Primary button",
      key: "key_button",
      remote: false,
      variantProperties: null,
      componentPropertyDefinitions: {
        "Size#1:2": {
          type: "VARIANT",
          defaultValue: "Large",
          variantOptions: ["Small", "Large"],
        },
      },
      children: [variant],
    });
    const pageWithComponents = makePage({
      id: "0:1",
      name: "Components",
      children: [component],
      findAllWithCriteria: () => [component],
    });

    const components = await collectPageComponents(pageWithComponents);

    expect(components).toHaveLength(1);
    expect(components[0]).toMatchObject({
      id: "2:1",
      name: "Button",
      type: "COMPONENT",
      pageId: "0:1",
      pageName: "Components",
      width: 120,
      height: 40,
      description: "Primary button",
      key: "key_button",
      remote: false,
    });
    expect(components[0]?.componentPropertyDefinitions?.["Size#1:2"]).toMatchObject({
      type: "VARIANT",
      defaultValue: "Large",
      variantOptions: ["Small", "Large"],
    });
    expect(components[0]?.children).toEqual([{ id: "2:2", name: "Size=Large", type: "COMPONENT" }]);
  });
});
