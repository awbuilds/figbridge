/**
 * Node metadata extraction. Everything here is a read. Values that the Plugin
 * API reports as `figma.mixed` are omitted rather than guessed.
 */

import { BridgeError } from "@figbridge/shared";
import type { NodeRef, NodeSummary, PaddingInfo } from "@figbridge/shared";
import { MAX_SUBTREE_SCAN_NODES, MAX_TEXT_CHARACTERS } from "../constants";
import { toEffectInfoList, toPaintInfoList } from "./paints";

export function findPage(node: BaseNode): PageNode | null {
  if (node.type === "PAGE") return node;
  if (node.type === "DOCUMENT") return null;
  let current: BaseNode | null = node.parent;
  let depth = 0;
  while (current !== null && depth < 128) {
    if (current.type === "PAGE") return current;
    current = current.parent;
    depth += 1;
  }
  return null;
}

export function countDescendants(node: BaseNode, cap = MAX_SUBTREE_SCAN_NODES): number {
  if (node.type === "DOCUMENT") return 0;
  if (!("children" in node)) return 0;
  let total = 0;
  const queue: SceneNode[] = [...node.children];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    total += 1;
    if (total >= cap) return total;
    if ("children" in current) queue.push(...current.children);
  }
  return total;
}

export function toNodeRef(node: SceneNode | PageNode): NodeRef {
  const ref: NodeRef = { id: node.id, name: node.name, type: node.type };
  if (node.type !== "PAGE") {
    ref.width = node.width;
    ref.height = node.height;
    ref.x = node.x;
    ref.y = node.y;
    ref.visible = node.visible;
  }
  return ref;
}

function readPadding(node: SceneNode): PaddingInfo | undefined {
  if (!("paddingTop" in node)) return undefined;
  return {
    top: node.paddingTop,
    right: node.paddingRight,
    bottom: node.paddingBottom,
    left: node.paddingLeft,
  };
}

function readCornerRadius(node: SceneNode): number | number[] | undefined {
  if ("topLeftRadius" in node) {
    const radii = [
      node.topLeftRadius,
      node.topRightRadius,
      node.bottomRightRadius,
      node.bottomLeftRadius,
    ];
    const uniform = radii.every((radius) => radius === radii[0]);
    if (!uniform) return radii;
    const first = radii[0];
    return typeof first === "number" ? first : undefined;
  }
  if ("cornerRadius" in node && typeof node.cornerRadius === "number") return node.cornerRadius;
  return undefined;
}

/**
 * Summarise any node. `pageId`/`pageName` are resolved from the parent chain,
 * which does not require loading other pages.
 */
export function summarizeNode(
  node: BaseNode,
  options: { withDescendantCount?: boolean } = {},
): NodeSummary {
  if (node.type === "DOCUMENT") {
    throw new BridgeError("UNSUPPORTED_NODE", "The document root has no node summary.", {
      details: { nodeId: node.id },
    });
  }

  const page = findPage(node);
  const summary: NodeSummary = { id: node.id, name: node.name, type: node.type };
  if (page) {
    summary.pageId = page.id;
    summary.pageName = page.name;
  }

  if (node.type === "PAGE") {
    // With documentAccess: "dynamic-page" a page's children are only readable
    // after page.loadAsync(), which this synchronous summary cannot perform.
    return summary;
  }

  summary.width = node.width;
  summary.height = node.height;
  summary.x = node.x;
  summary.y = node.y;
  summary.visible = node.visible;
  if ("opacity" in node) summary.opacity = node.opacity;
  if ("rotation" in node) summary.rotation = node.rotation;

  const parent = node.parent;
  if (parent !== null && parent.type !== "DOCUMENT") summary.parentId = parent.id;

  if ("clipsContent" in node) summary.clipsContent = node.clipsContent;

  if ("layoutMode" in node) {
    summary.layoutMode = node.layoutMode;
    summary.primaryAxisAlignItems = node.primaryAxisAlignItems;
    summary.counterAxisAlignItems = node.counterAxisAlignItems;
    summary.primaryAxisSizingMode = node.primaryAxisSizingMode;
    summary.counterAxisSizingMode = node.counterAxisSizingMode;
    summary.itemSpacing = node.itemSpacing;
  }

  const padding = readPadding(node);
  if (padding) summary.padding = padding;

  if ("fills" in node) {
    const fills = toPaintInfoList(node.fills);
    if (fills) summary.fills = fills;
  }
  if ("strokes" in node) {
    const strokes = toPaintInfoList(node.strokes);
    if (strokes) summary.strokes = strokes;
    if (typeof node.strokeWeight === "number") summary.strokeWeight = node.strokeWeight;
  }
  if ("effects" in node) {
    const effects = toEffectInfoList(node.effects);
    if (effects) summary.effects = effects;
  }

  const cornerRadius = readCornerRadius(node);
  if (cornerRadius !== undefined) summary.cornerRadius = cornerRadius;

  if ("children" in node) summary.childrenCount = node.children.length;
  if (options.withDescendantCount === true) {
    summary.descendantCount = countDescendants(node);
  }

  if (node.type === "TEXT") {
    const characters = node.characters;
    summary.characters =
      characters.length > MAX_TEXT_CHARACTERS
        ? `${characters.slice(0, MAX_TEXT_CHARACTERS)}…[truncated]`
        : characters;
  }

  switch (node.type) {
    case "COMPONENT":
      summary.isComponent = true;
      if (node.parent !== null && node.parent.type === "COMPONENT_SET") {
        summary.componentSetId = node.parent.id;
      }
      break;
    case "COMPONENT_SET":
      summary.isComponent = true;
      summary.isComponentSet = true;
      break;
    case "INSTANCE":
      summary.isInstance = true;
      break;
    default:
      break;
  }

  return summary;
}
