import type { Command } from "commander";
import { renderTable } from "../output/table.js";
import { contextFor, requireOnline, resolvePage, type CommandDeps } from "./shared.js";

interface PageOption {
  page?: string;
}

async function resolveOptionalPage(
  ctx: Awaited<ReturnType<typeof contextFor>>,
  selector: string | undefined,
): Promise<string | undefined> {
  if (selector === undefined) return undefined;
  const api = await ctx.api();
  const pages = await api.getPages();
  return resolvePage(pages, selector).page.id;
}

export function registerComponents(program: Command, deps: CommandDeps): void {
  program
    .command("components")
    .description("List components, optionally for one page.")
    .option("--page <name|id>", "Page name or id.")
    .action(async (options: PageOption, command: Command) => {
      const ctx = contextFor(command, deps);
      requireOnline(ctx, "components");
      const pageId = await resolveOptionalPage(ctx, options.page);
      const api = await ctx.api();
      const payload = await api.getComponents(pageId);
      ctx.setSource("live");
      ctx.out.detail(
        renderTable(
          payload.components,
          [
            { header: "Name", value: (component) => component.name, maxWidth: 38 },
            { header: "Kind", value: (component) => component.type },
            { header: "Page", value: (component) => component.pageName, maxWidth: 18 },
            {
              header: "Size",
              value: (component) =>
                `${Math.round(component.width)}×${Math.round(component.height)}`,
            },
            { header: "ID", value: (component) => component.id },
          ],
          ctx.out.colors,
        ) || "No components were reported.",
      );
      for (const note of payload.unsupported ?? []) ctx.out.warn(note);
      ctx.emitSuccess({ ...payload, ...(pageId === undefined ? {} : { pageId }), source: "live" });
      deps.exit(0);
      return;
    });

  program
    .command("styles")
    .description("List local paint, text, effect and grid styles.")
    .action(async (_options: unknown, command: Command) => {
      const ctx = contextFor(command, deps);
      requireOnline(ctx, "styles");
      const api = await ctx.api();
      const payload = await api.getStyles();
      ctx.setSource("live");
      ctx.out.detail(
        renderTable(
          payload.styles,
          [
            { header: "Name", value: (style) => style.name, maxWidth: 40 },
            { header: "Type", value: (style) => style.styleType },
            { header: "Description", value: (style) => style.description ?? "", maxWidth: 30 },
            { header: "ID", value: (style) => style.id },
          ],
          ctx.out.colors,
        ) || "No local styles were reported.",
      );
      for (const note of payload.unsupported ?? []) ctx.out.warn(note);
      ctx.emitSuccess({ ...payload, source: "live" });
      deps.exit(0);
      return;
    });

  program
    .command("prototype")
    .description("List prototype flows and reactions.")
    .option("--page <name|id>", "Page name or id.")
    .action(async (options: PageOption, command: Command) => {
      const ctx = contextFor(command, deps);
      requireOnline(ctx, "prototype");
      const pageId = await resolveOptionalPage(ctx, options.page);
      const api = await ctx.api();
      const payload = await api.getPrototype(pageId);
      ctx.setSource("live");
      ctx.out.detail(ctx.out.colors.bold("Flows"));
      ctx.out.detail(
        renderTable(
          payload.prototype.flows,
          [
            { header: "Name", value: (flow) => flow.name, maxWidth: 34 },
            { header: "Start", value: (flow) => flow.startingNodeName ?? flow.startingNodeId },
            { header: "Page", value: (flow) => flow.pageId },
            { header: "ID", value: (flow) => flow.id },
          ],
          ctx.out.colors,
        ) || "No prototype flows were reported.",
      );
      ctx.out.detail("");
      ctx.out.detail(ctx.out.colors.bold("Reactions"));
      ctx.out.detail(
        renderTable(
          payload.prototype.reactions,
          [
            { header: "Node", value: (reaction) => reaction.nodeName, maxWidth: 30 },
            { header: "Trigger", value: (reaction) => String(reaction.trigger.type ?? "UNKNOWN") },
            {
              header: "Actions",
              value: (reaction) =>
                reaction.actions
                  .map((action) => `${action.type}->${action.destinationId ?? action.url ?? "?"}`)
                  .join(", "),
              maxWidth: 40,
            },
            { header: "Page", value: (reaction) => reaction.pageId },
          ],
          ctx.out.colors,
        ) || "No prototype reactions were reported.",
      );
      for (const note of [
        ...(payload.unsupported ?? []),
        ...(payload.prototype.unsupported ?? []),
      ]) {
        ctx.out.warn(note);
      }
      ctx.emitSuccess({ ...payload, ...(pageId === undefined ? {} : { pageId }), source: "live" });
      deps.exit(0);
      return;
    });
}
