import type { Command } from "commander";
import {
  BridgeError,
  type DocumentInventory,
  type PageRef,
  type ScreenInfo,
} from "@figbridge/shared";
import { matchesAny, matchesPattern } from "../exports/plan.js";
import type { CliContext, RawGlobalOptions } from "../context.js";
import type { CliIo } from "../io.js";
import { latestInventory, type InventorySelection } from "../offline/inventory.js";
import { loadOfflineCache, type OfflineCache } from "../offline/cache-reader.js";

export interface CommandDeps {
  io: CliIo;
  createContext(raw: RawGlobalOptions): CliContext;
  /** Records the process exit code for a command that finished with a partial result. */
  exit(code: number): void;
}

export function contextFor(command: Command, deps: CommandDeps): CliContext {
  const raw = command.optsWithGlobals() as RawGlobalOptions;
  return deps.createContext(raw);
}

export interface ResolvedPage {
  page: PageRef;
  warning?: string;
}

export function resolvePage(pages: PageRef[], selector: string | undefined): ResolvedPage {
  if (pages.length === 0) {
    throw new BridgeError(
      "NOT_FOUND",
      "The document has no pages, or no plugin session is connected.",
    );
  }
  if (selector === undefined) {
    const current = pages.find((page) => page.isCurrent === true);
    if (current !== undefined) return { page: current };
    const first = pages[0];
    if (first === undefined) {
      throw new BridgeError("NOT_FOUND", "The document has no pages.");
    }
    return {
      page: first,
      warning: `No current page was reported; using "${first.name}".`,
    };
  }
  const byId = pages.find((page) => page.id === selector);
  if (byId !== undefined) return { page: byId };
  const byName = pages.find((page) => page.name === selector);
  if (byName !== undefined) return { page: byName };
  const lower = selector.toLowerCase();
  const insensitive = pages.filter((page) => page.name.toLowerCase() === lower);
  if (insensitive.length === 1 && insensitive[0] !== undefined) return { page: insensitive[0] };
  const fuzzy = pages.filter((page) => matchesPattern(page.name, selector) || page.id === selector);
  if (fuzzy.length === 1 && fuzzy[0] !== undefined) return { page: fuzzy[0] };
  throw new BridgeError("NOT_FOUND", `No page matches "${selector}".`, {
    details: {
      pages: pages.map((page) => ({ id: page.id, name: page.name })),
      suggestions: pages.map((page) => `figbridge screens --page "${page.name}"`),
    },
  });
}

export function pageToInventoryPage(page: PageRef): {
  pageId: string;
  pageName: string;
  index: number;
  screens: ScreenInfo[];
} {
  return { pageId: page.id, pageName: page.name, index: page.index, screens: [] };
}

export async function fetchInventory(
  ctx: CliContext,
  options: { refresh?: boolean; pageIds?: string[] } = {},
): Promise<DocumentInventory> {
  const api = await ctx.api();
  if (options.refresh === true) {
    ctx.out.progress("Refreshing the document inventory (this scans pages in Figma)…");
    return api.refreshInventory(options.pageIds);
  }
  try {
    return await api.getInventory();
  } catch (error) {
    if (error instanceof BridgeError && error.code === "CACHE_MISS") {
      ctx.out.progress("No inventory snapshot exists yet; scanning pages in Figma…");
      return api.refreshInventory(options.pageIds);
    }
    throw error;
  }
}

export interface OfflineState {
  cache: OfflineCache;
  selection: InventorySelection;
}

export async function loadOfflineState(ctx: CliContext): Promise<OfflineState> {
  const cache = await loadOfflineCache(ctx.home);
  for (const warning of cache.warnings) ctx.out.warn(warning);
  const selection = latestInventory(cache.documents);
  if (selection === undefined) {
    throw new BridgeError("CACHE_MISS", "No cached inventory snapshot was found.", {
      details: {
        home: ctx.home,
        suggestions: [
          "Connect the plugin and run: figbridge screens --all --refresh",
          "Then retry with --offline",
        ],
      },
    });
  }
  const withInventory = cache.documents.filter((document) => document.inventory !== undefined);
  if (withInventory.length > 1) {
    ctx.out.warn(
      `Multiple cached documents have inventory snapshots; using "${selection.documentName}" (most recent).`,
    );
  }
  ctx.setSource("cache");
  ctx.meta.documentId = selection.documentId;
  return { cache, selection };
}

export interface ScreenFilterOptions {
  limit?: number;
  types?: string[];
  exclude?: string[];
}

export interface FilteredScreens {
  screens: ScreenInfo[];
  total: number;
}

export function filterScreens(
  screens: ScreenInfo[],
  options: ScreenFilterOptions,
): FilteredScreens {
  const types = (options.types ?? []).map((type) => type.toUpperCase());
  let filtered = screens;
  if (types.length > 0) {
    filtered = filtered.filter((screen) => types.includes(screen.type.toUpperCase()));
  }
  if (options.exclude !== undefined && options.exclude.length > 0) {
    const patterns = options.exclude;
    filtered = filtered.filter(
      (screen) =>
        !matchesAny([screen.name, screen.id, screen.type, screen.path.join(" / ")], patterns),
    );
  }
  const total = filtered.length;
  const limit = options.limit ?? 200;
  return { screens: filtered.slice(0, limit), total };
}

export interface Cancellation {
  signal: AbortSignal;
  dispose(): void;
}

/** Installs SIGINT/SIGTERM handlers that abort cooperative work. */
export function installCancellation(ctx: CliContext): Cancellation {
  const controller = new AbortController();
  const onSignal = (): void => {
    if (controller.signal.aborted) return;
    ctx.out.progress("Cancellation requested; stopping after the current item…");
    controller.abort();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  return {
    signal: controller.signal,
    dispose: () => {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    },
  };
}

export function requireOnline(ctx: CliContext, command: string): void {
  if (ctx.options.offline) {
    throw new BridgeError(
      "OFFLINE",
      `${command} needs a live plugin session and is not available offline.`,
      { details: { command } },
    );
  }
}

export function configValue(value: string | undefined, fallback: string): string {
  return value === undefined || value.length === 0 ? fallback : value;
}
