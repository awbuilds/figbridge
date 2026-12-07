import type {
  VariableAlias,
  VariableCollectionInfo,
  VariableInfo,
  VariableResolvedType,
  VariableValue,
  VariablesPayload,
} from "@figbridge/shared";
import type { PluginEnv } from "../env";
import { toJsonValue } from "../util/json";
import { toRgbaColor } from "./paints";

const SHARED_RESOLVED_TYPES = new Set<string>(["BOOLEAN", "FLOAT", "STRING", "COLOR"]);

export function toSharedResolvedType(value: string): VariableResolvedType | undefined {
  return SHARED_RESOLVED_TYPES.has(value) ? (value as VariableResolvedType) : undefined;
}

function isVariableAlias(value: unknown): value is VariableAlias {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { type?: unknown; id?: unknown };
  return candidate.type === "VARIABLE_ALIAS" && typeof candidate.id === "string";
}

/**
 * Convert a Plugin API variable value into protocol JSON. Shapes that protocol
 * v1 does not model (motion easings, composed colors, expressions) are preserved
 * as plain JSON rather than coerced into a different type.
 */
export function toVariableValue(value: unknown): VariableValue | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (isVariableAlias(value)) return { type: "VARIABLE_ALIAS", id: value.id };

  const color = toRgbaColor(value);
  if (color) return color;

  const json = toJsonValue(value);
  if (json === undefined) return undefined;
  if (json === null) return undefined;
  if (Array.isArray(json)) return { value: json };
  return typeof json === "object" ? json : undefined;
}

export function toVariableModeValues(valuesByMode: {
  [modeId: string]: unknown;
}): Record<string, VariableValue> {
  const result: Record<string, VariableValue> = {};
  for (const [modeId, value] of Object.entries(valuesByMode)) {
    const converted = toVariableValue(value);
    if (converted !== undefined) result[modeId] = converted;
  }
  return result;
}

export function toVariableInfo(variable: Variable): VariableInfo | undefined {
  const resolvedType = toSharedResolvedType(variable.resolvedType);
  if (resolvedType === undefined) return undefined;

  const info: VariableInfo = {
    id: variable.id,
    name: variable.name,
    collectionId: variable.variableCollectionId,
    resolvedType,
    valuesByMode: toVariableModeValues(variable.valuesByMode),
    remote: variable.remote,
    scopes: [...variable.scopes],
  };
  if (variable.description.length > 0) info.description = variable.description;

  const codeSyntax: Record<string, string> = {};
  for (const platform of ["WEB", "ANDROID", "iOS"] as const) {
    const value = variable.codeSyntax[platform];
    if (typeof value === "string" && value.length > 0) codeSyntax[platform] = value;
  }
  if (Object.keys(codeSyntax).length > 0) info.codeSyntax = codeSyntax;

  return info;
}

export function toCollectionInfo(collection: VariableCollection): VariableCollectionInfo {
  return {
    id: collection.id,
    name: collection.name,
    modes: collection.modes.map((mode) => ({ modeId: mode.modeId, name: mode.name })),
    defaultModeId: collection.defaultModeId,
    remote: collection.remote,
    hiddenFromPublishing: collection.hiddenFromPublishing,
    variableCount: collection.variableIds.length,
  };
}

export async function collectVariables(env: PluginEnv): Promise<VariablesPayload> {
  const [collections, variables] = await Promise.all([
    env.variables.getLocalVariableCollectionsAsync(),
    env.variables.getLocalVariablesAsync(),
  ]);

  const unsupported: string[] = [];
  const infos: VariableInfo[] = [];

  for (const variable of variables) {
    const info = toVariableInfo(variable);
    if (info === undefined) {
      unsupported.push(
        `Variable ${variable.name} has resolved type ${variable.resolvedType}, which is not part of protocol v1.`,
      );
      continue;
    }
    infos.push(info);
  }

  unsupported.push(
    "Only local variable collections are enumerated. Remote library variables are referenced by id and are not resolved by the Plugin API.",
  );

  return {
    collections: collections.map(toCollectionInfo),
    variables: infos,
    unsupported,
  };
}
