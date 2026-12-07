import type { DocumentInventory, PageInventory, ScreenInfo } from "@figbridge/shared";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseScreen(value: unknown): ScreenInfo | undefined {
  if (!isRecord(value)) return undefined;
  const id = asString(value.id);
  const name = asString(value.name);
  const pageId = asString(value.pageId);
  const pageName = asString(value.pageName);
  if (id === undefined || name === undefined || pageId === undefined || pageName === undefined) {
    return undefined;
  }
  return {
    id,
    name,
    type: asString(value.type) ?? "FRAME",
    pageId,
    pageName,
    width: asNumber(value.width) ?? 0,
    height: asNumber(value.height) ?? 0,
    x: asNumber(value.x) ?? 0,
    y: asNumber(value.y) ?? 0,
    ...(asString(value.parentId) === undefined ? {} : { parentId: asString(value.parentId) }),
    path: Array.isArray(value.path)
      ? value.path.filter((part): part is string => typeof part === "string")
      : [],
    ...(asString(value.sectionId) === undefined ? {} : { sectionId: asString(value.sectionId) }),
    ...(asString(value.componentId) === undefined
      ? {}
      : { componentId: asString(value.componentId) }),
    ...(typeof value.isComponent === "boolean" ? { isComponent: value.isComponent } : {}),
    ...(typeof value.isInstance === "boolean" ? { isInstance: value.isInstance } : {}),
    ...(asNumber(value.childCount) === undefined ? {} : { childCount: asNumber(value.childCount) }),
    ...(asNumber(value.descendantCount) === undefined
      ? {}
      : { descendantCount: asNumber(value.descendantCount) }),
  };
}

function parsePage(value: unknown): PageInventory | undefined {
  if (!isRecord(value)) return undefined;
  const pageId = asString(value.pageId);
  const pageName = asString(value.pageName);
  if (pageId === undefined || pageName === undefined) return undefined;
  return {
    pageId,
    pageName,
    index: asNumber(value.index) ?? 0,
    screens: Array.isArray(value.screens)
      ? value.screens
          .map(parseScreen)
          .filter((screen): screen is ScreenInfo => screen !== undefined)
      : [],
    sections: Array.isArray(value.sections)
      ? value.sections.filter(isRecord).map((section, index) => ({
          id: asString(section.id) ?? `section-${index}`,
          name: asString(section.name) ?? "Untitled section",
          type: asString(section.type) ?? "SECTION",
          pageId,
          pageName,
          path: Array.isArray(section.path)
            ? section.path.filter((part): part is string => typeof part === "string")
            : [],
          ...(asNumber(section.width) === undefined ? {} : { width: asNumber(section.width) }),
          ...(asNumber(section.height) === undefined ? {} : { height: asNumber(section.height) }),
          ...(asNumber(section.x) === undefined ? {} : { x: asNumber(section.x) }),
          ...(asNumber(section.y) === undefined ? {} : { y: asNumber(section.y) }),
        }))
      : [],
    componentCount: asNumber(value.componentCount) ?? 0,
    scannedAt: asString(value.scannedAt) ?? "",
    source: value.source === "live" ? "live" : "cache",
  };
}

/** Structural validation for a cached inventory snapshot. */
export function parseInventory(value: unknown): DocumentInventory | undefined {
  if (!isRecord(value)) return undefined;
  const documentId = asString(value.documentId);
  const documentName = asString(value.documentName);
  if (documentId === undefined || documentName === undefined || !Array.isArray(value.pages)) {
    return undefined;
  }
  return {
    documentId,
    documentName,
    pageCount: asNumber(value.pageCount) ?? value.pages.length,
    pages: value.pages
      .map(parsePage)
      .filter((page): page is PageInventory => page !== undefined)
      .sort((left, right) => left.index - right.index),
    scannedAt: asString(value.scannedAt) ?? "",
    source: value.source === "live" ? "live" : "cache",
  };
}

export interface InventorySelection {
  documentId: string;
  documentName: string;
  inventory: DocumentInventory;
  cachedAt?: string;
}

export function latestInventory(
  documents: ReadonlyArray<{
    documentId: string;
    documentName: string;
    inventory?: DocumentInventory;
    inventoryScannedAt?: string;
  }>,
): InventorySelection | undefined {
  const candidates = documents
    .filter((document) => document.inventory !== undefined)
    .sort((left, right) => {
      const leftTime = Date.parse(left.inventoryScannedAt ?? "") || 0;
      const rightTime = Date.parse(right.inventoryScannedAt ?? "") || 0;
      return rightTime - leftTime;
    });
  const best = candidates[0];
  if (best === undefined || best.inventory === undefined) return undefined;
  return {
    documentId: best.documentId,
    documentName: best.documentName,
    inventory: best.inventory,
    ...(best.inventoryScannedAt === undefined ? {} : { cachedAt: best.inventoryScannedAt }),
  };
}

export interface OfflineSearchMatch {
  type: "page" | "screen" | "section";
  id: string;
  name: string;
  pageId: string;
  pageName: string;
  nodeType?: string;
  path?: string[];
}

export function searchInventory(
  inventory: DocumentInventory,
  query: string,
  limit: number,
): OfflineSearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [];
  const results: OfflineSearchMatch[] = [];
  const matches = (...values: Array<string | undefined>): boolean =>
    values.some((value) => value !== undefined && value.toLowerCase().includes(needle));
  for (const page of inventory.pages) {
    if (results.length >= limit) break;
    if (matches(page.pageName, page.pageId)) {
      results.push({
        type: "page",
        id: page.pageId,
        name: page.pageName,
        pageId: page.pageId,
        pageName: page.pageName,
      });
    }
    for (const screen of page.screens) {
      if (results.length >= limit) break;
      if (matches(screen.name, screen.id, screen.type)) {
        results.push({
          type: "screen",
          id: screen.id,
          name: screen.name,
          pageId: page.pageId,
          pageName: page.pageName,
          nodeType: screen.type,
          path: screen.path,
        });
      }
    }
    for (const section of page.sections) {
      if (results.length >= limit) break;
      if (matches(section.name, section.id)) {
        results.push({
          type: "section",
          id: section.id,
          name: section.name,
          pageId: page.pageId,
          pageName: page.pageName,
          nodeType: section.type,
          path: section.path,
        });
      }
    }
  }
  return results;
}
