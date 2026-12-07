import type { NodeSummary } from "@figbridge/shared";
import type { Command } from "commander";
import { stripControlSequences } from "../output/human.js";
import { renderKeyValue } from "../output/table.js";
import { assertNodeId } from "../util/ids.js";
import { contextFor, requireOnline, type CommandDeps } from "./shared.js";

function textPreview(value: string | undefined): string | undefined {
  if (value === undefined || value.length === 0) return undefined;
  const normalized = stripControlSequences(value).replace(/\s+/g, " ").trim();
  return normalized.length > 80 ? `${normalized.slice(0, 79)}…` : normalized;
}

export function nodeSummaryPairs(node: NodeSummary): Array<[string, string | number | undefined]> {
  const padding =
    node.padding === undefined
      ? undefined
      : `${node.padding.top}/${node.padding.right}/${node.padding.bottom}/${node.padding.left}`;
  return [
    ["Name", node.name],
    ["ID", node.id],
    ["Type", node.type],
    ["Page", node.pageName === undefined ? undefined : `${node.pageName} (${node.pageId ?? "?"})`],
    ["Size", `${Math.round(node.width ?? 0)} × ${Math.round(node.height ?? 0)} px`],
    ["Position", `x ${Math.round(node.x ?? 0)}, y ${Math.round(node.y ?? 0)}`],
    ["Visible", node.visible === false ? "no" : "yes"],
    ["Opacity", node.opacity === undefined ? undefined : String(node.opacity)],
    [
      "Layout",
      node.layoutMode === undefined || node.layoutMode === "NONE" ? undefined : node.layoutMode,
    ],
    ["Padding", padding],
    ["Gap", node.itemSpacing === undefined ? undefined : String(node.itemSpacing)],
    [
      "Corner radius",
      Array.isArray(node.cornerRadius) ? node.cornerRadius.join("/") : node.cornerRadius,
    ],
    ["Children", node.childrenCount],
    ["Descendants", node.descendantCount],
    ["Component", node.isComponent === true ? "yes" : undefined],
    ["Instance", node.isInstance === true ? `of ${node.componentId ?? "unknown"}` : undefined],
    ["Text", textPreview(node.characters)],
  ];
}

export function registerNode(program: Command, deps: CommandDeps): void {
  program
    .command("node <id>")
    .description("Show a node summary (type, size, layout, text preview).")
    .action(async (id: string, _options: unknown, command: Command) => {
      const ctx = contextFor(command, deps);
      requireOnline(ctx, "node");
      const nodeId = assertNodeId(id);
      const api = await ctx.api();
      const node = await api.getNode(nodeId);
      ctx.setSource("live");
      ctx.out.detail(renderKeyValue(nodeSummaryPairs(node)));
      ctx.emitSuccess({ node, source: "live" });
      deps.exit(0);
      return;
    });
}
