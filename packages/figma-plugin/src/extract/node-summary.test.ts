import { describe, expect, it } from "vitest";
import { summarizeNode, toNodeRef } from "./node-summary";
import { makePage, makeSceneNode, solidPaint } from "../testing/mocks";

describe("summarizeNode", () => {
  it("serialises geometry, layout, paints and effects", () => {
    const page = makePage({ id: "0:1", name: "01 Light" });
    const parent = makeSceneNode({ id: "1:1", name: "Parent", parent: page });
    const frame = makeSceneNode({
      id: "1:2",
      name: "Home",
      type: "FRAME",
      width: 390,
      height: 844,
      x: 20,
      y: 40,
      parent,
      layoutMode: "VERTICAL",
      primaryAxisAlignItems: "MIN",
      counterAxisAlignItems: "CENTER",
      primaryAxisSizingMode: "FIXED",
      counterAxisSizingMode: "AUTO",
      itemSpacing: 12,
      paddingTop: 24,
      paddingRight: 16,
      paddingBottom: 24,
      paddingLeft: 16,
      clipsContent: true,
      fills: [solidPaint({ r: 1, g: 1, b: 1 }, 0.5)],
      strokes: [solidPaint({ r: 0, g: 0, b: 0 })],
      strokeWeight: 2,
      effects: [
        {
          type: "DROP_SHADOW",
          color: { r: 0, g: 0, b: 0, a: 0.25 },
          offset: { x: 0, y: 2 },
          radius: 8,
          spread: 0,
          visible: true,
          blendMode: "NORMAL",
        },
      ],
      children: [],
    });

    const summary = summarizeNode(frame, { withDescendantCount: true });

    expect(summary).toMatchObject({
      id: "1:2",
      name: "Home",
      type: "FRAME",
      pageId: "0:1",
      pageName: "01 Light",
      parentId: "1:1",
      width: 390,
      height: 844,
      x: 20,
      y: 40,
      layoutMode: "VERTICAL",
      itemSpacing: 12,
      clipsContent: true,
      strokeWeight: 2,
      childrenCount: 0,
      descendantCount: 0,
    });
    expect(summary.padding).toEqual({ top: 24, right: 16, bottom: 24, left: 16 });
    expect(summary.fills?.[0]).toMatchObject({
      type: "SOLID",
      color: { r: 1, g: 1, b: 1 },
      opacity: 0.5,
    });
    expect(summary.effects?.[0]).toMatchObject({
      type: "DROP_SHADOW",
      radius: 8,
      offset: { x: 0, y: 2 },
    });
  });

  it("omits mixed values instead of guessing", () => {
    const node = makeSceneNode({
      id: "1:3",
      name: "Mixed fills",
      fills: Symbol("figma.mixed"),
      strokes: Symbol("figma.mixed"),
      effects: Symbol("figma.mixed"),
    });

    const summary = summarizeNode(node);
    expect(summary.fills).toBeUndefined();
    expect(summary.strokes).toBeUndefined();
    expect(summary.effects).toBeUndefined();
  });

  it("returns per-corner radii when they differ", () => {
    const node = makeSceneNode({
      type: "RECTANGLE",
      topLeftRadius: 4,
      topRightRadius: 8,
      bottomRightRadius: 4,
      bottomLeftRadius: 4,
    });
    expect(summarizeNode(node).cornerRadius).toEqual([4, 8, 4, 4]);
  });

  it("truncates very long text explicitly", () => {
    const text = makeSceneNode({
      type: "TEXT",
      name: "Body",
      characters: "x".repeat(10_050),
    });
    const summary = summarizeNode(text);
    expect(summary.characters?.endsWith("…[truncated]")).toBe(true);
    expect(summary.characters?.length).toBe(10_000 + "…[truncated]".length);
  });

  it("summarises pages without reading unloaded children", () => {
    const page = makePage({ id: "0:2", name: "02 Dark", children: [] });
    const summary = summarizeNode(page);
    expect(summary).toEqual({
      id: "0:2",
      name: "02 Dark",
      type: "PAGE",
      pageId: "0:2",
      pageName: "02 Dark",
    });
  });

  it("never returns a summary for the document root", () => {
    const documentNode = { id: "0:0", name: "Doc", type: "DOCUMENT", children: [] };
    expect(() => summarizeNode(documentNode as unknown as BaseNode)).toThrow(/document root/i);
  });

  it("builds compact node refs without page geometry", () => {
    const page = makePage({ id: "0:3", name: "Page" });
    expect(toNodeRef(page)).toEqual({ id: "0:3", name: "Page", type: "PAGE" });
  });
});

describe("summarizeNode component flags", () => {
  it("marks components and component sets", () => {
    const component = makeSceneNode({ type: "COMPONENT", id: "2:1", name: "Button" });
    expect(summarizeNode(component)).toMatchObject({ isComponent: true });

    const set = makeSceneNode({ type: "COMPONENT_SET", id: "2:2", name: "Button set" });
    expect(summarizeNode(set)).toMatchObject({ isComponent: true, isComponentSet: true });

    const instance = makeSceneNode({ type: "INSTANCE", id: "2:3", name: "Button/default" });
    expect(summarizeNode(instance)).toMatchObject({ isInstance: true });
  });

  it("links variants to their component set", () => {
    const set = makeSceneNode({ type: "COMPONENT_SET", id: "3:1", name: "Set" });
    const variant = makeSceneNode({
      type: "COMPONENT",
      id: "3:2",
      name: "Size=Large",
      parent: set,
    });
    expect(summarizeNode(variant).componentSetId).toBe("3:1");
  });
});

describe("summarizeNode text and child data", () => {
  it("counts children and descendants with a cap", () => {
    const grandchild: SceneNode = makeSceneNode({ id: "4:3", type: "ELLIPSE" });
    const child: SceneNode = makeSceneNode({ id: "4:2", type: "FRAME", children: [grandchild] });
    const root: SceneNode = makeSceneNode({ id: "4:1", type: "FRAME", children: [child] });

    const summary = summarizeNode(root, { withDescendantCount: true });
    expect(summary.childrenCount).toBe(1);
    expect(summary.descendantCount).toBe(2);
  });

  it("exposes raw text for text nodes", () => {
    const text = makeSceneNode({ type: "TEXT", characters: "Hello" });
    expect(summarizeNode(text).characters).toBe("Hello");
  });
});
