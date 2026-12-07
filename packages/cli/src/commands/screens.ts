import {
  BridgeError,
  type PageRef,
  type PageScreensPayload,
  type ScreenInfo,
} from "@figbridge/shared";
import type { Command } from "commander";
import { renderTable } from "../output/table.js";
import {
  contextFor,
  fetchInventory,
  filterScreens,
  loadOfflineState,
  resolvePage,
  type CommandDeps,
} from "./shared.js";

interface ScreensOptions {
  page?: string;
  all?: boolean;
  refresh?: boolean;
  limit?: number;
  type?: string[];
  exclude?: string[];
}

function screenTable(screens: ScreenInfo[], colors: Parameters<typeof renderTable>[2]): string {
  return renderTable(
    screens,
    [
      { header: "#", value: (screen) => String(screen.path.length + 1), align: "right" },
      { header: "Name", value: (screen) => screen.name, maxWidth: 34 },
      { header: "Type", value: (screen) => screen.type },
      {
        header: "Size",
        value: (screen) => `${Math.round(screen.width)}×${Math.round(screen.height)}`,
      },
      { header: "Page", value: (screen) => screen.pageName, maxWidth: 18 },
      { header: "ID", value: (screen) => screen.id },
    ],
    colors,
  );
}

export function registerScreens(program: Command, deps: CommandDeps): void {
  program
    .command("screens")
    .description("List top-level screens on a page, or across the document with --all.")
    .option("--page <name|id>", "Page name or id (defaults to the current page).")
    .option("--all", "Use the document inventory to list screens on every page.", false)
    .option("--refresh", "Refresh the cached document inventory before listing.", false)
    .option("--limit <count>", "Maximum screens to return (default 200).", (value) => Number(value))
    .option("--type <types...>", "Only include these node types (for example FRAME SECTION).")
    .option("--exclude <patterns...>", "Exclude screens whose name, id or type matches a glob.")
    .action(async (options: ScreensOptions, command: Command) => {
      const ctx = contextFor(command, deps);
      const filter = {
        ...(options.limit === undefined ? {} : { limit: options.limit }),
        ...(options.type === undefined ? {} : { types: options.type }),
        ...(options.exclude === undefined ? {} : { exclude: options.exclude }),
      };
      if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit <= 0)) {
        throw new BridgeError("VALIDATION_FAILED", "--limit must be a positive integer.");
      }

      if (ctx.options.offline) {
        if (options.refresh === true) {
          throw new BridgeError(
            "VALIDATION_FAILED",
            "--refresh cannot be used with --offline; cached data can only be read.",
          );
        }
        const { selection } = await loadOfflineState(ctx);
        const pages = selection.inventory.pages;
        let selectedPages = pages;
        if (options.page !== undefined) {
          const refs: PageRef[] = pages.map((page) => ({
            id: page.pageId,
            name: page.pageName,
            index: page.index,
          }));
          const resolved = resolvePage(refs, options.page);
          selectedPages = pages.filter((page) => page.pageId === resolved.page.id);
        } else if (options.all !== true) {
          const first = pages[0];
          if (first === undefined) {
            throw new BridgeError("CACHE_MISS", "The cached inventory has no pages.");
          }
          selectedPages = [first];
          ctx.out.warn(`Offline: using the first cached page "${first.pageName}".`);
        }
        const allScreens = selectedPages.flatMap((page) => page.screens);
        const filtered = filterScreens(allScreens, filter);
        const sections = selectedPages.flatMap((page) => page.sections);
        ctx.out.detail(
          screenTable(filtered.screens, ctx.out.colors) ||
            "No screens matched. Cached inventories only list top-level frames and sections.",
        );
        if (filtered.total > filtered.screens.length) {
          ctx.out.info(`Showing ${filtered.screens.length} of ${filtered.total} matching screens.`);
        }
        ctx.emitSuccess({
          pages: selectedPages.map((page) => ({ pageId: page.pageId, pageName: page.pageName })),
          screens: filtered.screens,
          sections,
          total: filtered.total,
          source: "cache",
          scannedAt: selection.cachedAt ?? selection.inventory.scannedAt,
        });
        deps.exit(0);
        return;
      }

      const api = await ctx.api();
      let page: PageRef | undefined;
      let pages = undefined;
      let sections: PageScreensPayload["sections"];
      let components = [] as Awaited<ReturnType<typeof api.getPageScreens>>["components"];
      let screens: ScreenInfo[];

      if (options.all === true || options.refresh === true) {
        const pagesList = await api.getPages();
        const resolved =
          options.page === undefined ? undefined : resolvePage(pagesList, options.page);
        if (resolved?.warning !== undefined) ctx.out.warn(resolved.warning);
        page = resolved?.page;
        const inventory = await fetchInventory(ctx, {
          refresh: options.refresh === true,
          ...(page === undefined ? {} : { pageIds: [page.id] }),
        });
        ctx.meta.documentId = inventory.documentId;
        const inventoryPages =
          page === undefined
            ? inventory.pages
            : inventory.pages.filter((entry) => entry.pageId === page?.id);
        screens = inventoryPages.flatMap((entry) => entry.screens);
        sections = inventoryPages.flatMap((entry) => entry.sections);
        pages = inventoryPages.map((entry) => ({ pageId: entry.pageId, pageName: entry.pageName }));
      } else {
        const pagesList = await api.getPages();
        const resolved = resolvePage(pagesList, options.page);
        if (resolved.warning !== undefined) ctx.out.warn(resolved.warning);
        page = resolved.page;
        const payload = await api.getPageScreens(page.id);
        screens = payload.screens;
        sections = payload.sections;
        components = payload.components;
      }

      const filtered = filterScreens(screens, filter);
      if (page !== undefined)
        ctx.out.detail(ctx.out.colors.bold(`Page: ${page.name} (${page.id})`));
      ctx.out.detail(
        screenTable(filtered.screens, ctx.out.colors) ||
          "No top-level screens matched. Try --all to use the inventory.",
      );
      if (filtered.total > filtered.screens.length) {
        ctx.out.info(`Showing ${filtered.screens.length} of ${filtered.total} matching screens.`);
      }

      ctx.setSource("live");
      ctx.emitSuccess({
        ...(page === undefined ? {} : { page }),
        ...(pages === undefined ? {} : { pages }),
        screens: filtered.screens,
        sections,
        components,
        total: filtered.total,
        source: "live",
      });
      deps.exit(0);
      return;
    });
}
