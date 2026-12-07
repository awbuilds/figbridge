import type { NodeSummary } from "@figbridge/shared";
import type { Command } from "commander";
import { stripControlSequences } from "../output/human.js";
import { renderKeyValue } from "../output/table.js";
import { assertNodeId } from "../util/ids.js";
import { contextFor, requireOnline, type CommandDeps } from "./shared.js";
import { nodeSummaryPairs } from "./node.js";

const MAX_LINES = 600;

function preview(value: string | undefined): string | undefined {
  if (value === undefined || value.length === 0) return undefined;
  const normalized = stripControlSequences(value).replace(/\s+/g, " ").trim();
  return normalized.length > 56 ? `${normalized.slice(0, 55)}…` : normalized;
}

function detailFor(node: NodeSummary): string {
  const parts: string[] = [];
  if (node.characters !== undefined) parts.push(`text "${preview(node.characters) ?? ""}"`);
  if (node.layoutMode !== undefined && node.layoutMode !== "NONE") {
    parts.push(`auto-layout ${node.layoutMode.toLowerCase()}`);
  }
  if (node.visible === false) parts.push("hidden");
  if (node.isComponent === true) parts.push("component");
  if (node.isInstance === true) parts.push(`instance of ${node.componentId ?? "?"}`);
  return parts.length === 0 ? "" : ` · ${parts.join(" · ")}`;
}

function lineFor(node: NodeSummary, depth: number): string {
  return `${"  ".repeat(depth)}- ${node.type} "${preview(node.name) ?? "(unnamed)"}" ${node.id} · ${Math.round(
    node.width ?? 0,
  )}×${Math.round(node.height ?? 0)}${detailFor(node)}`;
}

export function registerInspect(program: Command, deps: CommandDeps): void {
  program
    .command("inspect <id>")
    .description("Render a bounded node tree with type, size, text and ids.")
    .option("--depth <depth>", "Maximum child depth (1-4).", (value) => Number(value), 3)
    .action(async (id: string, options: { depth?: number }, command: Command) => {
      const ctx = contextFor(command, deps);
      requireOnline(ctx, "inspect");
      const nodeId = assertNodeId(id);
      const depth = Math.min(4, Math.max(1, options.depth ?? 3));
      const api = await ctx.api();
      const root = await api.getNode(nodeId);
      const payload = await api.getNodeChildren(nodeId, depth);
      ctx.setSource("live");

      ctx.out.detail(renderKeyValue(nodeSummaryPairs(root)));
      ctx.out.detail("");

      const participants = payload.nodes.filter((node) => node.id !== root.id);
      const byParent = new Map<string, NodeSummary[]>();
      const known = new Set<string>([root.id, ...participants.map((node) => node.id)]);
      let hasParentLinks = false;
      for (const node of participants) {
        if (node.parentId !== undefined && known.has(node.parentId)) {
          hasParentLinks = true;
          const list = byParent.get(node.parentId) ?? [];
          list.push(node);
          byParent.set(node.parentId, list);
        }
      }

      const lines: string[] = [lineFor(root, 0)];
      if (hasParentLinks) {
        const visit = (parentId: string, level: number): void => {
          if (level > depth || lines.length >= MAX_LINES) return;
          const children = byParent.get(parentId) ?? [];
          for (const child of children) {
            if (lines.length >= MAX_LINES) return;
            lines.push(lineFor(child, level));
            visit(child.id, level + 1);
          }
        };
        visit(root.id, 1);
      } else {
        for (const node of participants) {
          if (lines.length >= MAX_LINES) break;
          lines.push(lineFor(node, 1));
        }
        if (participants.length > 0) {
          lines.push("");
          lines.push(
            "> The server did not return parent links; descendants are shown as a flat list.",
          );
        }
      }
      if (lines.length >= MAX_LINES) {
        lines.push(
          `> Output truncated at ${MAX_LINES} lines. Increase --depth, or inspect a subtree.`,
        );
      }
      ctx.out.detail(lines.join("\n"));

      ctx.emitSuccess({
        node: root,
        nodes: payload.nodes,
        depth: payload.depth,
        source: "live",
      });
      deps.exit(0);
      return;
    });
}
