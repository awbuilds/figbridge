import { z } from "zod";
import type { FastifyBaseLogger } from "fastify";
import {
  BridgeError,
  PageRefSchema,
  type ComponentInfo,
  type DocumentInventory,
  type PageInventory,
  type PageRef,
  type ScreenInfo,
  type SectionInfo,
} from "@figbridge/shared";
import { nowIso } from "@figbridge/shared/node";
import type { ArtifactCache } from "./cache.js";
import { runJob } from "./jobs.js";
import type { JobRunnerContext } from "./jobs.js";
import type { SessionRecord } from "./state.js";

export const INVENTORY_SNAPSHOT = "inventory.json";

export interface InventorySearchHit {
  nodeId: string;
  name: string;
  pageId: string;
  pageName: string;
  path: string[];
  type: string;
  kind: "screen" | "section" | "component";
  width?: number;
  height?: number;
}

export interface InventorySearchResult {
  query: string;
  total: number;
  limit: number;
  results: InventorySearchHit[];
  scannedAt: string;
}

const PageListSchema = z.array(PageRefSchema).max(10_000);

const ScreensPayloadSchema = z
  .object({
    page: PageRefSchema,
    screens: z.array(z.unknown()),
    sections: z.array(z.unknown()),
    components: z.array(z.unknown()).optional(),
  })
  .passthrough();

function invalidPayload(what: string): BridgeError {
  return new BridgeError("INTERNAL", `The Figma plugin returned an invalid ${what} payload.`);
}

/**
 * Builds and serves the document inventory snapshot. A refresh is always
 * explicit and uses one `page.screens` job per page.
 */
export class InventoryService {
  constructor(
    private readonly cache: ArtifactCache,
    private readonly runner: JobRunnerContext,
    private readonly log: FastifyBaseLogger,
  ) {}

  async refresh(session: SessionRecord, pageIds?: string[]): Promise<DocumentInventory> {
    const pagesExecution = await runJob(this.runner, {
      session,
      params: { type: "pages.list" },
    });
    const pages = PageListSchema.safeParse(pagesExecution.payload);
    if (!pages.success) throw invalidPayload("pages.list");

    let targets: PageRef[];
    if (pageIds !== undefined && pageIds.length > 0) {
      const byId = new Map(pages.data.map((page) => [page.id, page]));
      targets = [];
      for (const pageId of pageIds) {
        const page = byId.get(pageId);
        if (page === undefined) {
          throw new BridgeError("BAD_REQUEST", "Unknown page id for this document.", {
            details: { pageId, availablePages: pages.data.map((candidate) => candidate.id) },
          });
        }
        if (!targets.some((candidate) => candidate.id === page.id)) targets.push(page);
      }
    } else {
      targets = pages.data;
    }

    const inventories: PageInventory[] = [];
    for (const page of targets) {
      const execution = await runJob(this.runner, {
        session,
        params: { type: "page.screens", pageId: page.id, includeComponents: true },
      });
      const payload = ScreensPayloadSchema.safeParse(execution.payload);
      if (!payload.success) throw invalidPayload("page.screens");
      const screens = payload.data.screens as ScreenInfo[];
      const sections = payload.data.sections as SectionInfo[];
      const components = (payload.data.components ?? []) as ComponentInfo[];
      inventories.push({
        pageId: page.id,
        pageName: page.name,
        index: page.index,
        screens,
        sections,
        componentCount: components.length,
        scannedAt: nowIso(),
        source: "live",
      });
    }

    const inventory: DocumentInventory = {
      documentId: session.documentId,
      documentName: session.documentName,
      pageCount: pages.data.length,
      pages: inventories,
      scannedAt: nowIso(),
      source: "live",
    };
    // A page-scoped refresh must not overwrite the complete offline snapshot with a
    // single page. Return the partial result to the caller; only a full scan persists.
    const partial = pageIds !== undefined && pageIds.length > 0;
    if (!partial) {
      await this.cache.writeSnapshot(session.documentId, INVENTORY_SNAPSHOT, inventory);
    }
    this.log.info(
      {
        documentId: session.documentId,
        pages: inventories.length,
        partial,
      },
      "Inventory refreshed",
    );
    return inventory;
  }

  async read(documentId: string): Promise<DocumentInventory> {
    const stored = await this.cache.readSnapshot<unknown>(documentId, INVENTORY_SNAPSHOT);
    if (stored === null) {
      throw new BridgeError("CACHE_MISS", "No inventory snapshot exists for this document yet.", {
        details: { documentId },
      });
    }
    const parsed = parseInventory(stored);
    if (parsed === null) {
      throw new BridgeError("CACHE_CORRUPT", "The stored inventory snapshot is not usable.", {
        details: { documentId },
      });
    }
    return { ...parsed, source: "cache" };
  }

  search(inventory: DocumentInventory, query: string, limit: number): InventorySearchResult {
    const needle = query.trim().toLowerCase();
    if (needle === "") {
      throw new BridgeError("BAD_REQUEST", "A non-empty search query is required.");
    }
    const hits: InventorySearchHit[] = [];

    for (const page of inventory.pages) {
      for (const screen of page.screens) {
        const hit = toHit(screen, page, "screen");
        if (matches(hit, needle)) hits.push(hit);
      }
      for (const section of page.sections) {
        const hit = toHit(section, page, "section");
        if (matches(hit, needle)) hits.push(hit);
      }
    }

    hits.sort((left, right) => left.name.localeCompare(right.name));
    const capped = Math.max(1, Math.min(200, Math.round(limit)));
    return {
      query,
      total: hits.length,
      limit: capped,
      results: hits.slice(0, capped),
      scannedAt: inventory.scannedAt,
    };
  }
}

function toHit(
  node: ScreenInfo | SectionInfo,
  page: PageInventory,
  kind: "screen" | "section",
): InventorySearchHit {
  const path =
    Array.isArray(node.path) && node.path.length > 0 ? node.path : [page.pageName, node.name];
  const width = "width" in node ? node.width : undefined;
  const height = "height" in node ? node.height : undefined;
  return {
    nodeId: node.id,
    name: node.name,
    pageId: page.pageId,
    pageName: page.pageName,
    path,
    type: node.type,
    kind,
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
  };
}

function matches(hit: InventorySearchHit, needle: string): boolean {
  if (hit.name.toLowerCase().includes(needle)) return true;
  if (hit.pageName.toLowerCase().includes(needle)) return true;
  return hit.path.some((segment) => segment.toLowerCase().includes(needle));
}

function parseInventory(value: unknown): DocumentInventory | null {
  if (value === null || typeof value !== "object") return null;
  const candidate = value as Partial<DocumentInventory>;
  if (typeof candidate.documentId !== "string") return null;
  if (typeof candidate.scannedAt !== "string") return null;
  if (!Array.isArray(candidate.pages)) return null;
  return {
    documentId: candidate.documentId,
    documentName:
      typeof candidate.documentName === "string" ? candidate.documentName : candidate.documentId,
    pageCount:
      typeof candidate.pageCount === "number" ? candidate.pageCount : candidate.pages.length,
    pages: candidate.pages as PageInventory[],
    scannedAt: candidate.scannedAt,
    source: "cache",
  };
}
