import type { createColors } from "picocolors";
import { stripControlSequences } from "./human.js";

export type Colors = ReturnType<typeof createColors>;

export interface TableColumn<T> {
  header: string;
  value: (row: T) => string;
  align?: "left" | "right";
  maxWidth?: number;
}

function visibleLength(value: string): number {
  // eslint-disable-next-line no-control-regex
  return value.replace(/\u001b\[[0-9;]*m/g, "").length;
}

function clip(value: string, maxWidth: number | undefined): string {
  if (maxWidth === undefined || maxWidth <= 0) return value;
  const plain = value.replace(/\r?\n/g, " ");
  if (visibleLength(plain) <= maxWidth) return plain;
  return `${plain.slice(0, Math.max(0, maxWidth - 1))}…`;
}

export function renderTable<T>(
  rows: readonly T[],
  columns: readonly TableColumn<T>[],
  colors?: Colors,
): string {
  if (rows.length === 0) return "";
  const cells = rows.map((row) =>
    columns.map((column) =>
      clip(stripControlSequences(column.value(row)).replace(/\r?\n/g, " "), column.maxWidth),
    ),
  );
  const widths = columns.map((column, index) => {
    const values = cells.map((row) => row[index] ?? "");
    return Math.max(visibleLength(column.header), ...values.map(visibleLength));
  });
  const pad = (value: string, width: number, align: "left" | "right" | undefined): string => {
    const missing = width - visibleLength(value);
    if (missing <= 0) return value;
    return align === "right" ? `${" ".repeat(missing)}${value}` : `${value}${" ".repeat(missing)}`;
  };
  const header = columns
    .map((column, index) => pad(column.header, widths[index] ?? 0, column.align))
    .join("  ");
  const divider = widths.map((width) => "-".repeat(Math.max(1, width))).join("  ");
  const body = cells.map((row) =>
    row.map((value, index) => pad(value, widths[index] ?? 0, columns[index]?.align)).join("  "),
  );
  return [colors?.bold(header) ?? header, colors?.dim(divider) ?? divider, ...body].join("\n");
}

export function renderKeyValue(
  pairs: ReadonlyArray<readonly [string, string | number | undefined]>,
): string {
  const present = pairs.filter(([, value]) => value !== undefined && String(value).length > 0);
  if (present.length === 0) return "";
  const width = Math.max(...present.map(([key]) => key.length));
  return present
    .map(([key, value]) => `${key.padEnd(width)}  ${stripControlSequences(String(value))}`)
    .join("\n");
}
