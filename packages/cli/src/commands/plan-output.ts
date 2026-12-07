import type { CliContext } from "../context.js";
import { renderKeyValue, renderTable, type TableColumn } from "../output/table.js";
import type { ExportPlan, PlannedScreen } from "../exports/plan.js";

export function printPlan(
  ctx: CliContext,
  plan: ExportPlan,
  output: string,
  source: "live" | "cache",
): void {
  const pages = new Set(plan.items.map((item) => item.pageName));
  const rows: Array<[string, string | number]> = [
    ["Output", output],
    ["Source", source === "cache" ? "cache (offline)" : "live"],
    ["Screens", plan.items.length],
    ["Pages", pages.size],
  ];
  if (plan.profileName !== undefined) rows.push(["Profile", plan.profileName]);
  ctx.out.detail(renderKeyValue(rows));
  ctx.out.detail("");

  const columns: TableColumn<PlannedScreen>[] = [
    { header: "#", value: (item) => String(item.index), align: "right" },
  ];
  if (plan.items.some((item) => item.categoryIndex !== undefined)) {
    columns.push({
      header: "Cat #",
      value: (item) => (item.categoryIndex === undefined ? "—" : String(item.categoryIndex)),
      align: "right",
    });
  }
  columns.push(
    { header: "Screen", value: (item) => item.name, maxWidth: 32 },
    { header: "Node", value: (item) => item.nodeId },
    { header: "Page", value: (item) => item.pageName, maxWidth: 18 },
  );
  if (plan.items.some((item) => item.category !== undefined)) {
    columns.push({ header: "Category", value: (item) => item.category ?? "—" });
  }
  columns.push(
    { header: "Directory", value: (item) => item.dir },
    { header: "Formats", value: (item) => item.formats.join(",") },
  );

  ctx.out.detail(
    renderTable(plan.items, columns, ctx.out.colors) || "No screens matched the plan.",
  );
  if (plan.expected.length > 0) {
    ctx.out.detail("");
    ctx.out.detail(
      renderTable(
        plan.expected,
        [
          { header: "Category", value: (entry) => entry.id },
          { header: "Expected", value: (entry) => String(entry.expected), align: "right" },
          { header: "Matched", value: (entry) => String(entry.actual), align: "right" },
          { header: "Status", value: (entry) => (entry.ok ? "ok" : "mismatch") },
        ],
        ctx.out.colors,
      ),
    );
  }
  for (const warning of plan.warnings) ctx.out.warn(warning);
}
