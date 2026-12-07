/**
 * Page inventory extraction.
 *
 * With `documentAccess: "dynamic-page"`, page contents may only be read after
 * `page.loadAsync()`. Every function here loads the page itself so a caller
 * cannot accidentally read an unloaded page.
 */

import { BridgeError } from "@figbridge/shared";
import type { ComponentInfo, ScreenInfo, SectionInfo } from "@figbridge/shared";
import type { PluginEnv } from "../env";
import {
  MAX_COMPONENT_CHILDREN,
  MAX_PAGE_COMPONENTS,
  MAX_PAGE_SCREENS,
  MAX_PAGE_SECTIONS,
} from "../constants";
import { toJsonValue } from "../util/json";

const SCREEN_TYPES = new Set(["FRAME", "COMPONENT", "COMPONENT_SET"]);
const MAX_SCREEN_WIDTH = 2_400;
const MAX_SCREEN_HEIGHT = 2_400;

/**
 * A frame is treated as a screen when it is large enough to be a device/page
 * canvas. Large board frames (for example a 2200×2910 collection board) are
 * containers and are traversed instead of being listed as screens.
 */
function isBoard(node: SceneNode): boolean {
  return (
    node.type === "FRAME" && (node.width > MAX_SCREEN_WIDTH || node.height > MAX_SCREEN_HEIGHT)
  );
}

function isPlausibleScreen(node: SceneNode): boolean {
  if (node.type !== "FRAME" || isBoard(node)) return false;
  const min = Math.min(node.width, node.height);
  const max = Math.max(node.width, node.height);
  return min >= 200 && max >= 300;
}

export interface PageScreensScan {
  screens: ScreenInfo[];
  sections: SectionInfo[];
  truncated: boolean;
}

export async function loadPageForRead(page: PageNode): Promise<void> {
  await page.loadAsync();
}

export function findPageById(env: PluginEnv, pageId: string): PageNode {
  const page = env.root.children.find((candidate) => candidate.id === pageId);
  if (page === undefined) {
    throw new BridgeError("NODE_NOT_FOUND", `Page ${pageId} was not found in this document.`, {
      details: { pageId },
    });
  }
  return page;
}

function readComponentSetId(node: SceneNode): string | undefined {
  if (node.type === "COMPONENT" && node.parent !== null && node.parent.type === "COMPONENT_SET") {
    return node.parent.id;
  }
  return undefined;
}

export function toScreenInfo(
  node: SceneNode,
  page: PageNode,
  path: string[],
  sectionId: string | undefined,
): ScreenInfo {
  const info: ScreenInfo = {
    id: node.id,
    name: node.name,
    type: node.type,
    pageId: page.id,
    pageName: page.name,
    width: node.width,
    height: node.height,
    x: node.x,
    y: node.y,
    path: [...path],
  };
  if (node.parent !== null && node.parent.type !== "PAGE" && node.parent.type !== "DOCUMENT") {
    info.parentId = node.parent.id;
  }
  if (sectionId !== undefined) info.sectionId = sectionId;
  const componentSetId = readComponentSetId(node);
  if (componentSetId !== undefined) info.componentId = componentSetId;
  if (node.type === "COMPONENT" || node.type === "COMPONENT_SET") info.isComponent = true;
  if (node.type === "INSTANCE") info.isInstance = true;
  if ("children" in node) info.childCount = node.children.length;
  return info;
}

/**
 * Walk the page surface: page-level frames/components and the frames inside
 * sections, including nested sections. `path` holds ancestor names (the screen
 * itself is not included).
 */
export async function scanPageScreens(page: PageNode): Promise<PageScreensScan> {
  await page.loadAsync();
  const screens: ScreenInfo[] = [];
  const sections: SectionInfo[] = [];
  let truncated = false;

  const visit = (
    nodes: ReadonlyArray<SceneNode>,
    path: string[],
    sectionId: string | undefined,
    insideScreen: boolean,
    insideBoard: boolean,
  ): void => {
    for (const node of nodes) {
      if (truncated) return;
      if (node.type === "SECTION") {
        if (sections.length >= MAX_PAGE_SECTIONS) {
          truncated = true;
          return;
        }
        const section: SectionInfo = {
          id: node.id,
          name: node.name,
          type: node.type,
          width: node.width,
          height: node.height,
          x: node.x,
          y: node.y,
          visible: node.visible,
          pageId: page.id,
          pageName: page.name,
          path: [...path],
        };
        sections.push(section);
        visit(node.children, [...path, node.name], node.id, false, false);
        continue;
      }

      if (SCREEN_TYPES.has(node.type)) {
        if (node.type === "FRAME") {
          if (insideScreen) continue;

          const board = isBoard(node);
          const plausible = !board && isPlausibleScreen(node);
          if (plausible) {
            if (screens.length >= MAX_PAGE_SCREENS) {
              truncated = true;
              return;
            }
            screens.push(toScreenInfo(node, page, path, sectionId));
            continue;
          }

          // A board/container frame: recurse into it. Once a plausible screen is
          // found, its descendants are internals and must not become screens.
          if ("children" in node) {
            visit(
              node.children,
              [...path, node.name],
              sectionId,
              insideScreen,
              insideBoard || board,
            );
          }
          continue;
        }

        // Component masters are listed at the page/section surface but not
        // recursed into; their descendants are implementation details.
        if (!insideScreen && !insideBoard) {
          if (screens.length >= MAX_PAGE_SCREENS) {
            truncated = true;
            return;
          }
          screens.push(toScreenInfo(node, page, path, sectionId));
        }
        continue;
      }

      if ("children" in node) {
        visit(node.children, [...path, node.name], sectionId, insideScreen, insideBoard);
      }
    }
  };

  visit(page.children, [], undefined, false, false);
  return { screens, sections, truncated };
}

export function toComponentInfo(
  node: ComponentNode | ComponentSetNode,
  page: PageNode,
): ComponentInfo {
  const info: ComponentInfo = {
    id: node.id,
    name: node.name,
    type: node.type === "COMPONENT" ? "COMPONENT" : "COMPONENT_SET",
    pageId: page.id,
    pageName: page.name,
    width: node.width,
    height: node.height,
    description: node.description,
    key: node.key,
    remote: node.remote,
  };

  if (node.type === "COMPONENT" && node.parent !== null && node.parent.type === "COMPONENT_SET") {
    info.componentSetId = node.parent.id;
  }

  if ("variantProperties" in node) {
    const variants = node.variantProperties;
    if (variants !== null && typeof variants === "object") {
      info.variantProperties = { ...variants };
    }
  }

  const definitions = node.componentPropertyDefinitions;
  if (definitions && Object.keys(definitions).length > 0) {
    const mapped: NonNullable<ComponentInfo["componentPropertyDefinitions"]> = {};
    for (const [name, definition] of Object.entries(definitions)) {
      mapped[name] = {
        name,
        type: definition.type,
        defaultValue: toJsonValue(definition.defaultValue),
      };
      if (definition.type === "VARIANT" && definition.variantOptions) {
        mapped[name].variantOptions = [...definition.variantOptions];
      }
    }
    info.componentPropertyDefinitions = mapped;
  }

  if ("children" in node && node.children.length > 0) {
    info.children = node.children.slice(0, MAX_COMPONENT_CHILDREN).map((child) => ({
      id: child.id,
      name: child.name,
      type: child.type,
    }));
  }

  return info;
}

export async function collectPageComponents(
  page: PageNode,
  limit = MAX_PAGE_COMPONENTS,
): Promise<ComponentInfo[]> {
  await page.loadAsync();
  const nodes = page.findAllWithCriteria({ types: ["COMPONENT", "COMPONENT_SET"] });
  return nodes.slice(0, limit).map((node) => toComponentInfo(node, page));
}
