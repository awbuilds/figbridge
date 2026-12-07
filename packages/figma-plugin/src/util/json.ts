/**
 * JSON-safe conversions. Figma API objects contain proxies, symbols and
 * functions; only plain data is ever uploaded.
 */

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

const MAX_DEPTH = 12;

export function toJsonValue(value: unknown, depth = 0): JsonValue | undefined {
  if (value === null) return null;
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return value as string | boolean;
  if (kind === "number") {
    return Number.isFinite(value as number) ? (value as number) : undefined;
  }
  if (kind === "undefined" || kind === "function" || kind === "symbol" || kind === "bigint") {
    return undefined;
  }
  if (depth >= MAX_DEPTH) return undefined;
  if (Array.isArray(value)) {
    const result: JsonValue[] = [];
    for (const item of value) {
      const converted = toJsonValue(item, depth + 1);
      if (converted !== undefined) result.push(converted);
    }
    return result;
  }
  if (kind === "object") {
    const source = value as Record<string, unknown>;
    const result: Record<string, JsonValue> = {};
    for (const key of Object.keys(source)) {
      const converted = toJsonValue(source[key], depth + 1);
      if (converted !== undefined) result[key] = converted;
    }
    return result;
  }
  return undefined;
}

export function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max)}…[truncated]`;
}
