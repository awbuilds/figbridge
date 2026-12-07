import { BridgeError } from "@figbridge/shared";
import type { Command } from "commander";
import { renderTable } from "../output/table.js";
import { searchInventory } from "../offline/inventory.js";
import { contextFor, fetchInventory, loadOfflineState, type CommandDeps } from "./shared.js";

interface SearchOptions {
  limit?: number;
  refresh?: boolean;
}

function suggestions(query: string): string[] {
  return [
    "Refresh the inventory while the plugin is connected: figbridge screens --all --refresh",
    `Then search again: figbridge search "${query}"`,
    "Or plan from a previous export with --offline after the inventory exists.",
  ];
}

export function registerSearch(program: Command, deps: CommandDeps): void {
  program
    .command("search <query>")
    .description("Search the cached document inventory for pages, screens and sections.")
    .option("--limit <count>", "Maximum results (default 50).", (value) => Number(value))
    .option("--refresh", "Refresh the inventory before searching (online only).", false)
    .action(async (query: string, options: SearchOptions, command: Command) => {
      const ctx = contextFor(command, deps);
      if (query.trim().length === 0) {
        throw new BridgeError("VALIDATION_FAILED", "The search query must not be empty.");
      }
      const limit = options.limit ?? 50;
      if (!Number.isInteger(limit) || limit <= 0 || limit > 1000) {
        throw new BridgeError(
          "VALIDATION_FAILED",
          "--limit must be an integer between 1 and 1000.",
        );
      }

      if (ctx.options.offline) {
        if (options.refresh === true) {
          throw new BridgeError(
            "VALIDATION_FAILED",
            "--refresh cannot be used with --offline; cached data can only be read.",
          );
        }
        const { selection } = await loadOfflineState(ctx);
        const results = searchInventory(selection.inventory, query, limit);
        ctx.out.detail(
          renderTable(
            results,
            [
              { header: "Type", value: (result) => result.type },
              { header: "Name", value: (result) => result.name, maxWidth: 38 },
              { header: "Page", value: (result) => result.pageName, maxWidth: 18 },
              { header: "Node", value: (result) => result.nodeType ?? "" },
              { header: "ID", value: (result) => result.id },
            ],
            ctx.out.colors,
          ) || `No cached matches for "${query}".`,
        );
        ctx.setSource("cache");
        ctx.emitSuccess({
          query,
          results,
          total: results.length,
          source: "cache",
          scannedAt: selection.cachedAt ?? selection.inventory.scannedAt,
          documentId: selection.documentId,
        });
        deps.exit(0);
        return;
      }

      const api = await ctx.api();
      if (options.refresh === true) {
        await fetchInventory(ctx, { refresh: true });
      } else {
        try {
          await api.getInventory();
        } catch (error) {
          if (error instanceof BridgeError && error.code === "CACHE_MISS") {
            throw new BridgeError("CACHE_MISS", "No inventory snapshot exists yet.", {
              details: { suggestions: suggestions(query) },
            });
          }
          throw error;
        }
      }
      let results;
      try {
        results = await api.search(query, limit);
      } catch (error) {
        if (error instanceof BridgeError && error.code === "CACHE_MISS") {
          throw new BridgeError("CACHE_MISS", "No inventory snapshot exists yet.", {
            details: { suggestions: suggestions(query) },
          });
        }
        throw error;
      }
      ctx.setSource("live");
      ctx.out.detail(
        renderTable(
          results,
          [
            { header: "Type", value: (result) => result.type },
            { header: "Name", value: (result) => result.name, maxWidth: 38 },
            { header: "Page", value: (result) => result.pageName ?? "", maxWidth: 18 },
            { header: "Node", value: (result) => result.nodeType ?? "" },
            { header: "ID", value: (result) => result.id },
          ],
          ctx.out.colors,
        ) || `No matches for "${query}".`,
      );
      ctx.emitSuccess({ query, results, total: results.length, source: "live" });
      deps.exit(0);
      return;
    });
}
