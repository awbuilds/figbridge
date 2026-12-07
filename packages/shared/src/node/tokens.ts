import type {
  RgbaColor,
  StyleInfo,
  VariableAlias,
  VariableCollectionInfo,
  VariableInfo,
  VariableValue,
} from "../types.js";

export interface TokensInput {
  variables: VariableInfo[];
  collections: VariableCollectionInfo[];
  styles: StyleInfo[];
}

export interface GeneratedTokens {
  tokens: Record<string, unknown>;
  css: string;
  markdown: string;
  warnings: string[];
}

interface ResolvedValue {
  value: VariableValue;
  warnings: string[];
}

interface TokenRecord {
  path: string[];
  type: "color" | "number" | "string" | "boolean" | "typography" | "shadow" | "other";
  value: unknown;
  cssValue?: string;
  modes?: Record<string, unknown>;
  source: "variable" | "style";
  sourceName: string;
  description?: string;
  aliasOf?: string;
}

export function generateTokens(input: TokensInput): GeneratedTokens {
  const warnings: string[] = [];
  const collectionById = new Map(
    input.collections.map((collection) => [collection.id, collection]),
  );
  const variableById = new Map(input.variables.map((variable) => [variable.id, variable]));
  const records: TokenRecord[] = [];

  const variables = [...input.variables].sort((left, right) => {
    const leftCollection = collectionById.get(left.collectionId)?.name ?? "";
    const rightCollection = collectionById.get(right.collectionId)?.name ?? "";
    return `${leftCollection}|${left.name}|${left.id}`.localeCompare(
      `${rightCollection}|${right.name}|${right.id}`,
    );
  });

  // Design files commonly keep light and dark variables in separate collections with the
  // same names. Merge those into one token with one mode per collection instead of
  // silently dropping the second value.
  const groups = new Map<string, VariableInfo[]>();
  for (const variable of variables) {
    const key = `${variable.resolvedType}\u0000${variable.name}`;
    const group = groups.get(key) ?? [];
    group.push(variable);
    groups.set(key, group);
  }

  for (const group of groups.values()) {
    const ordered = [...group].sort((left, right) => {
      const leftCollection = collectionById.get(left.collectionId)?.name ?? "";
      const rightCollection = collectionById.get(right.collectionId)?.name ?? "";
      const rank = (name: string): number => (/light/i.test(name) ? 0 : 1);
      return (
        rank(leftCollection) - rank(rightCollection) ||
        leftCollection.localeCompare(rightCollection) ||
        left.id.localeCompare(right.id)
      );
    });
    const first = ordered[0];
    if (first === undefined) continue;
    const modeValues: Record<string, unknown> = {};
    let defaultValue: ResolvedValue | undefined;
    let sourceDescription: string | undefined;

    for (const variable of ordered) {
      const collection = collectionById.get(variable.collectionId);
      if (collection === undefined) {
        warnings.push(`Variable "${variable.name}" has no matching collection.`);
      }
      const modes = collection?.modes ?? [];
      for (const mode of modes) {
        const raw = variable.valuesByMode[mode.modeId];
        if (raw === undefined) continue;
        const resolved = resolveValue(raw, variableById, new Set<string>());
        const label =
          group.length > 1 ? `${collection?.name ?? "Collection"} / ${mode.name}` : mode.name;
        modeValues[label] = serializeValue(resolved.value);
        warnings.push(...resolved.warnings);
      }

      if (defaultValue === undefined) {
        const modeId = collection?.defaultModeId;
        const raw = modeId === undefined ? undefined : variable.valuesByMode[modeId];
        const resolved =
          raw === undefined
            ? { value: firstValue(variable.valuesByMode), warnings: [] }
            : resolveValue(raw, variableById, new Set<string>());
        defaultValue = resolved;
        warnings.push(...resolved.warnings);
      }
      if (
        sourceDescription === undefined &&
        variable.description !== undefined &&
        variable.description.trim().length > 0
      ) {
        sourceDescription = variable.description.trim();
      }
    }

    const resolved = defaultValue ?? { value: "", warnings: [] };
    const type = tokenTypeForVariable(first);
    const aliasTarget =
      isAlias(resolved.value) && resolved.value.id !== undefined
        ? variableById.get(resolved.value.id)
        : undefined;
    const value = isAlias(resolved.value)
      ? aliasTarget === undefined
        ? null
        : serializeValue(resolveValue(resolved.value, variableById, new Set<string>()).value)
      : serializeValue(resolved.value);

    records.push({
      path: splitName(first.name),
      type,
      value,
      ...(type === "color" || type === "number" || type === "string"
        ? { cssValue: cssValueFor(resolved.value) }
        : {}),
      ...(Object.keys(modeValues).length > 1 ? { modes: modeValues } : {}),
      source: "variable",
      sourceName: first.name,
      ...(sourceDescription === undefined ? {} : { description: sourceDescription }),
      ...(aliasTarget === undefined ? {} : { aliasOf: aliasTarget.name }),
    });

    if (isAlias(resolved.value) && aliasTarget === undefined) {
      warnings.push(`Variable "${first.name}" aliases an unavailable variable.`);
    }
  }

  const styles = [...input.styles].sort((left, right) =>
    `${left.name}|${left.id}`.localeCompare(`${right.name}|${right.id}`),
  );
  for (const style of styles) {
    const path = splitName(style.name);
    if (style.styleType === "PAINT") {
      const solid = style.paints?.find(
        (paint) => paint.type === "SOLID" && paint.visible !== false && paint.color !== undefined,
      );
      if (solid?.color === undefined) {
        warnings.push(
          `Paint style "${style.name}" has no solid colour; it was not emitted as a colour token.`,
        );
        continue;
      }
      const color = solid.color;
      records.push({
        path,
        type: "color",
        value: hexColor(color),
        cssValue: cssColor(color),
        source: "style",
        sourceName: style.name,
        ...(style.description === undefined || style.description.trim() === ""
          ? {}
          : { description: style.description.trim() }),
      });
    } else if (style.styleType === "TEXT") {
      records.push({
        path,
        type: "typography",
        value: {
          fontFamily: style.fontName?.family ?? "Unknown",
          fontStyle: style.fontName?.style ?? "Unknown",
          ...(style.fontWeight === undefined ? {} : { fontWeight: style.fontWeight }),
          ...(style.fontSize === undefined ? {} : { fontSize: `${style.fontSize}px` }),
          ...(style.lineHeight === undefined
            ? {}
            : { lineHeight: unitValue(style.lineHeight.unit, style.lineHeight.value) }),
          ...(style.letterSpacing === undefined
            ? {}
            : { letterSpacing: unitValue(style.letterSpacing.unit, style.letterSpacing.value) }),
          ...(style.textCase === undefined ? {} : { textCase: style.textCase }),
        },
        source: "style",
        sourceName: style.name,
        ...(style.description === undefined || style.description.trim() === ""
          ? {}
          : { description: style.description.trim() }),
      });
    } else if (style.styleType === "EFFECT") {
      const effect = style.effects?.find((entry) => entry.visible !== false);
      if (effect === undefined) {
        warnings.push(`Effect style "${style.name}" has no visible effect; it was skipped.`);
        continue;
      }
      records.push({
        path,
        type: "shadow",
        value: {
          type: effect.type,
          ...(effect.radius === undefined ? {} : { radius: effect.radius }),
          ...(effect.spread === undefined ? {} : { spread: effect.spread }),
          ...(effect.offset === undefined
            ? {}
            : { offsetX: effect.offset.x, offsetY: effect.offset.y }),
          ...(effect.color === undefined ? {} : { color: hexColor(effect.color) }),
        },
        source: "style",
        sourceName: style.name,
        ...(style.description === undefined || style.description.trim() === ""
          ? {}
          : { description: style.description.trim() }),
      });
    } else {
      warnings.push(`Grid style "${style.name}" is not emitted as a token in v0.0.1.`);
    }
  }

  const unique = dedupe(records, warnings);
  return {
    tokens: buildTokenTree(unique),
    css: buildCss(unique),
    markdown: buildMarkdown(unique, warnings),
    warnings: [...new Set(warnings)],
  };
}

function tokenTypeForVariable(variable: VariableInfo): TokenRecord["type"] {
  switch (variable.resolvedType) {
    case "COLOR":
      return "color";
    case "FLOAT":
      return "number";
    case "STRING":
      return "string";
    case "BOOLEAN":
      return "boolean";
    default:
      return "other";
  }
}

function splitName(name: string): string[] {
  const parts = name
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.length === 0 ? ["unnamed"] : parts;
}

function firstValue(values: Record<string, VariableValue>): VariableValue {
  const first = Object.keys(values)
    .sort()
    .map((key) => values[key])
    .find((value) => value !== undefined);
  return first ?? "";
}

function resolveValue(
  value: VariableValue,
  variableById: Map<string, VariableInfo>,
  seen: Set<string>,
): ResolvedValue {
  if (!isAlias(value)) return { value, warnings: [] };
  const target = variableById.get(value.id);
  if (target === undefined) {
    return { value, warnings: [`Alias target ${value.id} is not a local variable.`] };
  }
  if (seen.has(target.id)) {
    return { value, warnings: [`Circular variable alias detected at "${target.name}".`] };
  }
  seen.add(target.id);
  const modes = Object.keys(target.valuesByMode).sort();
  const firstMode = modes[0];
  if (firstMode === undefined) {
    return { value, warnings: [`Variable "${target.name}" has no mode values.`] };
  }
  const raw = target.valuesByMode[firstMode];
  if (raw === undefined) {
    return { value, warnings: [`Variable "${target.name}" has no value in the first mode.`] };
  }
  const resolved = resolveValue(raw, variableById, seen);
  return { value: resolved.value, warnings: resolved.warnings };
}

function isAlias(value: VariableValue): value is VariableAlias {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as Record<string, unknown>).type === "VARIABLE_ALIAS" &&
    typeof (value as Record<string, unknown>).id === "string"
  );
}

function serializeValue(value: VariableValue): unknown {
  if (isAlias(value)) return null;
  if (isColor(value)) return hexColor(value);
  return value;
}

function isColor(value: VariableValue): value is RgbaColor {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).r === "number" &&
    typeof (value as Record<string, unknown>).g === "number" &&
    typeof (value as Record<string, unknown>).b === "number"
  );
}

function hexColor(color: RgbaColor): string {
  const channel = (value: number): string =>
    Math.round(Math.min(1, Math.max(0, value)) * 255)
      .toString(16)
      .padStart(2, "0");
  const alpha = color.a ?? 1;
  const base = `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
  return alpha >= 0.999 ? base : `${base}${channel(alpha)}`;
}

function cssColor(color: RgbaColor): string {
  const alpha = color.a ?? 1;
  const channel = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 255);
  if (alpha >= 0.999) return hexColor(color);
  return `rgba(${channel(color.r)}, ${channel(color.g)}, ${channel(color.b)}, ${Number(
    alpha.toFixed(3),
  )})`;
}

function cssValueFor(value: VariableValue): string | undefined {
  if (isAlias(value)) return undefined;
  if (isColor(value)) return cssColor(value);
  if (typeof value === "number" || typeof value === "string") return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return undefined;
}

function unitValue(unit: string, value: number): string {
  if (unit === "PERCENT") return `${value}%`;
  if (unit === "PIXELS") return `${value}px`;
  return String(value);
}

function dedupe(records: TokenRecord[], warnings: string[]): TokenRecord[] {
  const seen = new Set<string>();
  const output: TokenRecord[] = [];
  for (const record of records) {
    const key = record.path.join("/");
    if (seen.has(key)) {
      warnings.push(`Duplicate token path "${key}" was skipped.`);
      continue;
    }
    seen.add(key);
    output.push(record);
  }
  return output.sort((left, right) => left.path.join("/").localeCompare(right.path.join("/")));
}

function buildTokenTree(records: TokenRecord[]): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const record of records) {
    let cursor = root;
    record.path.forEach((part, index) => {
      const key = sanitizeKey(part);
      if (index === record.path.length - 1) {
        cursor[key] = {
          $type: record.type,
          $value: record.value,
          ...(record.description === undefined ? {} : { $description: record.description }),
          $extensions: {
            figbridge: {
              source: record.source,
              name: record.sourceName,
              ...(record.aliasOf === undefined ? {} : { aliasOf: record.aliasOf }),
              ...(record.modes === undefined ? {} : { modes: record.modes }),
            },
          },
        };
      } else {
        const next = cursor[key];
        if (next === undefined || typeof next !== "object" || Array.isArray(next)) {
          cursor[key] = {};
        }
        cursor = cursor[key] as Record<string, unknown>;
      }
    });
  }
  return root;
}

function sanitizeKey(value: string): string {
  return (
    value
      .trim()
      .replace(/\s+/g, "-")
      .replace(/[^A-Za-z0-9._-]/g, "-")
      .replace(/^-+|-+$/g, "") || "token"
  );
}

function cssVarName(record: TokenRecord): string {
  return (
    "--" +
    record.path
      .join("-")
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "")
  );
}

function buildCss(records: TokenRecord[]): string {
  const lines: string[] = ["/* Generated by FigBridge. Do not edit by hand. */", ":root {"];
  for (const record of records) {
    if (record.cssValue === undefined) continue;
    lines.push(`  /* ${record.source}: ${record.sourceName} */`);
    lines.push(`  ${cssVarName(record)}: ${record.cssValue};`);
  }
  lines.push("}", "");
  return lines.join("\n");
}

function mdCell(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
}

function buildMarkdown(records: TokenRecord[], warnings: string[]): string {
  const lines: string[] = [
    "# Design tokens",
    "",
    "Generated deterministically from Figma variables and local styles.",
    "",
  ];
  if (records.length === 0) {
    lines.push("No variables or styles were exposed by this document.");
  } else {
    lines.push("| Token | Type | Value | Modes / alias | Source |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const record of records) {
      const value =
        typeof record.value === "string"
          ? `\`${record.value}\``
          : "`" + JSON.stringify(record.value) + "`";
      const modes =
        record.modes === undefined
          ? record.aliasOf === undefined
            ? "—"
            : `alias of ${record.aliasOf}`
          : Object.entries(record.modes)
              .map(([mode, modeValue]) => `${mode}: ${JSON.stringify(modeValue)}`)
              .join("<br>");
      lines.push(
        `| ${mdCell(record.path.join(" / "))} | ${mdCell(record.type)} | ${mdCell(value)} | ${mdCell(modes)} | ${mdCell(record.source)} |`,
      );
    }
  }
  if (warnings.length > 0) {
    lines.push("", "## Warnings", "");
    for (const warning of [...new Set(warnings)].sort()) lines.push(`- ${warning}`);
  }
  lines.push("");
  return lines.join("\n");
}
