import { BridgeError, type PageRef } from "@figbridge/shared";
import type { CliContext } from "../context.js";
import type { PlanPage } from "../exports/plan.js";
import { fetchInventory, loadOfflineState, resolvePage } from "./shared.js";

export interface PlanSourceOptions {
  pageSelector?: string;
  allPages: boolean;
  refresh?: boolean;
  offline: boolean;
}

export interface LoadedPlanSource {
  pages: PlanPage[];
  document: { localId: string; name: string };
  source: "live" | "cache";
  cachedAt?: string;
}

/** Loads document identity plus pages/screens for planning. */
export async function loadPlanSource(
  ctx: CliContext,
  options: PlanSourceOptions,
): Promise<LoadedPlanSource> {
  if (options.offline) {
    const { selection } = await loadOfflineState(ctx);
    let pages = selection.inventory.pages;
    if (options.pageSelector !== undefined) {
      const refs: PageRef[] = pages.map((page) => ({
        id: page.pageId,
        name: page.pageName,
        index: page.index,
      }));
      const resolved = resolvePage(refs, options.pageSelector);
      pages = pages.filter((page) => page.pageId === resolved.page.id);
    }
    return {
      pages: pages.map((page) => ({
        pageId: page.pageId,
        pageName: page.pageName,
        pageIndex: page.index,
        screens: page.screens,
      })),
      document: {
        localId: selection.documentId,
        name: selection.documentName,
      },
      source: "cache",
      ...(selection.cachedAt === undefined ? {} : { cachedAt: selection.cachedAt }),
    };
  }

  const api = await ctx.api();
  const document = await api.getDocument();
  ctx.meta.documentId = document.localId;

  if (options.allPages) {
    const inventory = await fetchInventory(ctx, { refresh: options.refresh !== false });
    ctx.meta.documentId = inventory.documentId;
    let pages = inventory.pages;
    if (options.pageSelector !== undefined) {
      const refs: PageRef[] = pages.map((page) => ({
        id: page.pageId,
        name: page.pageName,
        index: page.index,
      }));
      const resolved = resolvePage(refs, options.pageSelector);
      pages = pages.filter((page) => page.pageId === resolved.page.id);
    }
    return {
      pages: pages.map((page) => ({
        pageId: page.pageId,
        pageName: page.pageName,
        pageIndex: page.index,
        screens: page.screens,
      })),
      document: { localId: document.localId, name: document.name },
      source: "live",
    };
  }

  const pages = await api.getPages();
  const resolved = resolvePage(pages, options.pageSelector);
  if (resolved.warning !== undefined) ctx.out.warn(resolved.warning);
  const payload = await api.getPageScreens(resolved.page.id);
  return {
    pages: [
      {
        pageId: payload.page.id,
        pageName: payload.page.name,
        pageIndex: payload.page.index,
        screens: payload.screens,
      },
    ],
    document: { localId: document.localId, name: document.name },
    source: "live",
  };
}

export function shellQuote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function assertOfflineBatchAllowed(ctx: CliContext, dryRun: boolean): void {
  if (ctx.options.offline && !dryRun) {
    throw new BridgeError(
      "OFFLINE",
      "Batch export needs a live plugin session. Use --offline with --dry-run to plan from cache.",
    );
  }
}
