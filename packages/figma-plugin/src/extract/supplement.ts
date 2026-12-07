/**
 * NodeSupplement: data that `JSON_REST_V1` does not carry.
 *
 * Everything here is read from the official Plugin API. Values the API does not
 * expose are listed in `unsupported` instead of being invented.
 *
 * Variable binding key convention:
 *   `<nodeId>`               scalar node-field bindings
 *   `<nodeId>:<field>`       grouped bindings (fills, strokes, effects, layoutGrids,
 *                            componentProperties, textRangeFills)
 *   `<nodeId>:paint`         paint-level colour bindings
 */

import { SUPPLEMENT_SCHEMA_VERSION } from "@figbridge/shared";
import type {
  ComponentPropertyDefinitionInfo,
  ComponentRef,
  FontNameInfo,
  NodeSupplement,
  PaintInfo,
  PrototypeFlow,
  PrototypeReaction,
  StyleInfo,
  TextSegmentInfo,
  VariableBindingInfo,
  VariableCollectionInfo,
  VariableInfo,
  VariableValue,
} from "@figbridge/shared";
import { MAX_SUBTREE_SCAN_NODES } from "../constants";
import { toJsonValue } from "../util/json";
import { findPage } from "./node-summary";
import { toPaintInfoList } from "./paints";
import { toStyleInfo } from "./styles";
import { toVariableInfo, toVariableModeValues, toSharedResolvedType } from "./variables";
import { toPrototypeReactions } from "./prototype";

const MAX_TEXT_SEGMENTS = 1_000;
const MAX_SUPPLEMENT_REACTIONS = 200;

const STYLE_FIELDS = [
  "fillStyleId",
  "strokeStyleId",
  "effectStyleId",
  "gridStyleId",
  "textStyleId",
] as const;

const GROUPED_BINDING_FIELDS = new Set([
  "fills",
  "strokes",
  "effects",
  "layoutGrids",
  "componentProperties",
  "textRangeFills",
]);

export interface SupplementDeps {
  getStyleByIdAsync(id: string): Promise<BaseStyle | null>;
  getVariableByIdAsync(id: string): Promise<Variable | null>;
  getLocalVariableCollectionsAsync(): Promise<VariableCollection[]>;
}

export interface SupplementOptions {
  includeStyles?: boolean;
  includeVariables?: boolean;
  includePrototype?: boolean;
  maxNodes?: number;
}

/** Additive fields permitted by the passthrough supplement schema. */
export interface PluginNodeSupplement extends NodeSupplement {
  variableCollections?: VariableCollectionInfo[];
  prototypeFlows?: PrototypeFlow[];
}

export interface SupplementBuildResult {
  supplement: PluginNodeSupplement;
  unsupported: string[];
}

type AnyNode = SceneNode | PageNode;

function hasChildren(node: AnyNode): node is AnyNode & { children: ReadonlyArray<SceneNode> } {
  return "children" in node;
}

function collectSubtree(root: AnyNode, maxNodes: number): { nodes: AnyNode[]; truncated: boolean } {
  const nodes: AnyNode[] = [root];
  const queue: AnyNode[] = [root];
  let truncated = false;

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    if (!hasChildren(current)) continue;
    for (const child of current.children) {
      if (nodes.length >= maxNodes) {
        truncated = true;
        break;
      }
      nodes.push(child);
      queue.push(child);
    }
    if (truncated) break;
  }

  return { nodes, truncated };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function aliasIds(value: unknown): string[] {
  const record = asRecord(value);
  if (record === undefined) {
    if (!Array.isArray(value)) return [];
    const ids: string[] = [];
    for (const entry of value) {
      const alias = asRecord(entry);
      if (alias !== undefined && alias.type === "VARIABLE_ALIAS" && typeof alias.id === "string") {
        ids.push(alias.id);
      }
    }
    return ids;
  }
  if (record.type === "VARIABLE_ALIAS" && typeof record.id === "string") return [record.id];
  const ids: string[] = [];
  for (const entry of Object.values(record)) {
    const nested = asRecord(entry);
    if (nested !== undefined && nested.type === "VARIABLE_ALIAS" && typeof nested.id === "string") {
      ids.push(nested.id);
    }
  }
  return ids;
}

function nodeStyleIds(node: AnyNode): string[] {
  const record = node as unknown as Record<string, unknown>;
  const ids: string[] = [];
  for (const field of STYLE_FIELDS) {
    const value = record[field];
    if (typeof value === "string" && value.length > 0) ids.push(value);
  }
  return ids;
}

interface RawBindings {
  /** node id -> field name -> variable ids */
  byNode: Map<string, Map<string, string[]>>;
  variableIds: Set<string>;
}

function collectRawBindings(nodes: AnyNode[]): RawBindings {
  const byNode = new Map<string, Map<string, string[]>>();
  const variableIds = new Set<string>();

  const add = (nodeId: string, field: string, ids: string[]): void => {
    if (ids.length === 0) return;
    let fields = byNode.get(nodeId);
    if (fields === undefined) {
      fields = new Map<string, string[]>();
      byNode.set(nodeId, fields);
    }
    const existing = fields.get(field);
    if (existing === undefined) fields.set(field, [...ids]);
    else for (const id of ids) if (!existing.includes(id)) existing.push(id);
    for (const id of ids) variableIds.add(id);
  };

  for (const node of nodes) {
    const record = node as unknown as Record<string, unknown>;
    const bound = asRecord(record.boundVariables);
    if (bound !== undefined) {
      for (const [field, value] of Object.entries(bound)) {
        add(node.id, field, aliasIds(value));
      }
    }

    const fills = record.fills;
    if (Array.isArray(fills)) {
      const ids: string[] = [];
      for (const paint of fills) {
        const paintRecord = asRecord(paint);
        if (paintRecord === undefined) continue;
        ids.push(...aliasIds(paintRecord.boundVariables));
      }
      add(node.id, "paint", ids);
    }
  }

  return { byNode, variableIds };
}

/** Legacy root map key: scalar bindings collapse onto the node id, grouped bindings keep their field. */
function rootBindingKey(nodeId: string, field: string): string {
  return GROUPED_BINDING_FIELDS.has(field) ? `${nodeId}:${field}` : nodeId;
}

function formatSpacing(value: unknown): string | number | undefined {
  if (typeof value !== "object" || value === null) {
    return typeof value === "number" ? value : undefined;
  }
  const record = value as { unit?: unknown; value?: unknown };
  if (record.unit === "AUTO") return "AUTO";
  if (typeof record.value !== "number") return undefined;
  if (record.unit === "PIXELS") return `${record.value}px`;
  if (record.unit === "PERCENT") return `${record.value}%`;
  return record.value;
}

function hyperlinkValue(hyperlink: HyperlinkTarget | null): string | null | undefined {
  if (hyperlink === null) return null;
  if (hyperlink.type === "URL") return hyperlink.value;
  if (hyperlink.type === "NODE") return `node:${hyperlink.value}`;
  return undefined;
}

function fontNameInfo(fontName: FontName): FontNameInfo {
  return { family: fontName.family, style: fontName.style };
}

function textSegmentsOf(node: TextNode): {
  segments: TextSegmentInfo[];
  hasNodeHyperlink: boolean;
  error?: string;
} {
  const segments: TextSegmentInfo[] = [];
  let hasNodeHyperlink = false;

  try {
    const raw = node.getStyledTextSegments([
      "fontName",
      "fontWeight",
      "fontSize",
      "lineHeight",
      "letterSpacing",
      "textCase",
      "textDecoration",
      "fills",
      "hyperlink",
    ]);

    for (const segment of raw) {
      const info: TextSegmentInfo = {
        nodeId: node.id,
        start: segment.start,
        end: segment.end,
        characters: segment.characters,
      };
      if (segment.fontName !== undefined) info.fontName = fontNameInfo(segment.fontName);
      if (typeof segment.fontWeight === "number") info.fontWeight = segment.fontWeight;
      if (typeof segment.fontSize === "number") info.fontSize = segment.fontSize;
      const lineHeight = formatSpacing(segment.lineHeight);
      if (lineHeight !== undefined) info.lineHeight = lineHeight;
      const letterSpacing = formatSpacing(segment.letterSpacing);
      if (letterSpacing !== undefined) info.letterSpacing = letterSpacing;
      if (typeof segment.textCase === "string") info.textCase = segment.textCase;
      if (typeof segment.textDecoration === "string") info.textDecoration = segment.textDecoration;
      const fills: PaintInfo[] | undefined = toPaintInfoList(segment.fills);
      if (fills) info.fills = fills;

      const hyperlink = hyperlinkValue(segment.hyperlink);
      if (hyperlink === undefined) {
        if (segment.hyperlink !== null) hasNodeHyperlink = true;
      } else {
        info.hyperlink = hyperlink;
        if (segment.hyperlink !== null && segment.hyperlink.type === "NODE")
          hasNodeHyperlink = true;
      }

      segments.push(info);
    }
  } catch (error) {
    return {
      segments,
      hasNodeHyperlink,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  return { segments, hasNodeHyperlink };
}

function componentPropertyMap(
  node: ComponentNode | ComponentSetNode,
): Record<string, ComponentPropertyDefinitionInfo> | undefined {
  const definitions = node.componentPropertyDefinitions;
  if (!definitions) return undefined;
  const mapped: Record<string, ComponentPropertyDefinitionInfo> = {};
  let count = 0;
  for (const [name, definition] of Object.entries(definitions)) {
    const info: ComponentPropertyDefinitionInfo = {
      name,
      type: definition.type,
      defaultValue: toJsonValue(definition.defaultValue),
    };
    if (definition.type === "VARIANT" && definition.variantOptions) {
      info.variantOptions = [...definition.variantOptions];
    }
    mapped[name] = info;
    count += 1;
  }
  return count > 0 ? mapped : undefined;
}

function variantPropertyMap(node: SceneNode): Record<string, string> | undefined {
  if (!("variantProperties" in node)) return undefined;
  const variants = node.variantProperties;
  if (variants === null || variants === undefined) return undefined;
  return { ...variants };
}

async function mainComponentRef(node: SceneNode): Promise<ComponentRef | undefined> {
  if (node.type !== "INSTANCE") return undefined;
  try {
    const component = await node.getMainComponentAsync();
    if (component === null) return undefined;
    return {
      id: component.id,
      name: component.name,
      type: component.type,
      remote: component.remote,
    };
  } catch {
    return undefined;
  }
}

export async function buildNodeSupplement(
  root: AnyNode,
  deps: SupplementDeps,
  options: SupplementOptions = {},
): Promise<SupplementBuildResult> {
  const includeStyles = options.includeStyles ?? true;
  const includeVariables = options.includeVariables ?? true;
  const includePrototype = options.includePrototype ?? true;
  const maxNodes = options.maxNodes ?? MAX_SUBTREE_SCAN_NODES;

  const { nodes, truncated } = collectSubtree(root, maxNodes);
  const page = findPage(root);
  const unsupported = new Map<string, string>();
  const warnings: string[] = [];

  const addUnsupported = (message: string): void => {
    unsupported.set(message, message);
  };

  addUnsupported(
    "Remote style and variable definitions are not resolved; only local definitions are reported.",
  );
  addUnsupported("Effect and grid style bound variables are not exposed by the Plugin API.");
  addUnsupported("Instance and nested-instance property overrides are not exported.");
  addUnsupported(
    "Text list spacing, indentation and OpenType features are not part of TextSegmentInfo v1.",
  );

  if (truncated) {
    addUnsupported(
      `The supplement scanned the first ${maxNodes} nodes of this subtree; deeper bindings and text are omitted.`,
    );
  }

  const supplement: PluginNodeSupplement = {
    schemaVersion: SUPPLEMENT_SCHEMA_VERSION,
    nodeId: root.id,
  };
  if (page !== null) supplement.pageId = page.id;

  // Explicit variable modes on the exported node.
  const rootRecord = root as unknown as Record<string, unknown>;
  const explicitModes = asRecord(rootRecord.explicitVariableModes);
  if (explicitModes !== undefined) {
    const modes: Record<string, string> = {};
    for (const [collectionId, modeId] of Object.entries(explicitModes)) {
      if (typeof modeId === "string") modes[collectionId] = modeId;
    }
    if (Object.keys(modes).length > 0) supplement.explicitVariableModes = modes;
  }

  // Constraints and layout grids apply to the exported node itself.
  if (root.type !== "PAGE") {
    if ("constraints" in root) {
      const constraints = toJsonValue(root.constraints);
      if (constraints !== undefined) supplement.constraints = constraints;
    }
    if ("layoutGrids" in root) {
      const grids: unknown[] = [];
      for (const grid of root.layoutGrids) {
        const converted = toJsonValue(grid);
        if (converted !== undefined) grids.push(converted);
      }
      if (grids.length > 0) supplement.layoutGrids = grids;
    }
  }

  // Referenced styles.
  const styleIds = new Set<string>();
  for (const node of nodes) for (const id of nodeStyleIds(node)) styleIds.add(id);

  if (includeStyles) {
    const styleMap: Record<string, StyleInfo> = {};
    for (const styleId of styleIds) {
      const style = await deps.getStyleByIdAsync(styleId);
      const info = style === null ? undefined : toStyleInfo(style);
      if (info === undefined) {
        addUnsupported(
          `Style ${styleId} is referenced by this node but could not be resolved (remote or deleted).`,
        );
        continue;
      }
      styleMap[styleId] = info;
    }
    if (Object.keys(styleMap).length > 0) supplement.styleMap = styleMap;
  } else if (styleIds.size > 0) {
    warnings.push("Styles were excluded by the job's extraction flags.");
  }

  // Referenced variables and bindings.
  const { byNode: rawBindings, variableIds } = collectRawBindings(nodes);

  if (includeVariables) {
    const collections = await deps.getLocalVariableCollectionsAsync();
    const collectionById = new Map<string, VariableCollection>();
    for (const collection of collections) collectionById.set(collection.id, collection);

    const variablesById = new Map<string, Variable>();
    const missingVariableIds = new Set<string>();
    const pendingVariableIds: string[] = [...variableIds];
    const visitedVariableIds = new Set<string>();

    // Resolve bound variables and, transitively, the variables they alias.
    while (pendingVariableIds.length > 0 && visitedVariableIds.size < 2_000) {
      const variableId = pendingVariableIds.shift();
      if (variableId === undefined || visitedVariableIds.has(variableId)) continue;
      visitedVariableIds.add(variableId);

      const variable = await deps.getVariableByIdAsync(variableId);
      if (variable === null) {
        missingVariableIds.add(variableId);
        continue;
      }
      variablesById.set(variableId, variable);

      for (const value of Object.values(variable.valuesByMode)) {
        const alias = asRecord(value);
        if (
          alias !== undefined &&
          alias.type === "VARIABLE_ALIAS" &&
          typeof alias.id === "string" &&
          !visitedVariableIds.has(alias.id)
        ) {
          pendingVariableIds.push(alias.id);
        }
      }
    }

    const variableMap: Record<string, VariableInfo> = {};
    for (const [variableId, variable] of variablesById) {
      const info = toVariableInfo(variable);
      if (info === undefined) {
        addUnsupported(
          `Variable ${variable.name} has resolved type ${variable.resolvedType}, which is not part of protocol v1.`,
        );
        continue;
      }
      variableMap[variableId] = info;
    }
    if (Object.keys(variableMap).length > 0) supplement.variableMap = variableMap;

    let missingAliasTargets = false;

    const toBindingList = (ids: string[]): VariableBindingInfo[] => {
      const list: VariableBindingInfo[] = [];
      for (const variableId of ids) {
        const variable = variablesById.get(variableId);
        if (variable === undefined) continue;
        const resolvedType = toSharedResolvedType(variable.resolvedType);
        if (resolvedType === undefined) continue;

        const info: VariableBindingInfo = {
          variableId,
          variableName: variable.name,
          resolvedType,
        };
        const collection = collectionById.get(variable.variableCollectionId);
        if (collection !== undefined) {
          info.collectionName = collection.name;
          info.value = toVariableModeValues(variable.valuesByMode)[collection.defaultModeId];
        } else if (variable.remote) {
          addUnsupported(
            `Variable ${variable.name} belongs to collection ${variable.variableCollectionId}, which is remote and cannot be described locally.`,
          );
        }

        const value: VariableValue | undefined = info.value;
        const alias = asRecord(value);
        if (
          alias !== undefined &&
          alias.type === "VARIABLE_ALIAS" &&
          typeof alias.id === "string"
        ) {
          info.aliasOfVariableId = alias.id;
          const target = variablesById.get(alias.id);
          if (target !== undefined) info.aliasOfName = target.name;
          else missingAliasTargets = true;
        }

        list.push(info);
      }
      return list;
    };

    const rootBindings: Record<string, VariableBindingInfo[]> = {};
    const bindingsByNode: Record<string, Record<string, VariableBindingInfo[]>> = {};

    for (const [nodeId, fields] of rawBindings) {
      const nodeBindings: Record<string, VariableBindingInfo[]> = {};
      for (const [field, ids] of fields) {
        const list = toBindingList(ids);
        if (list.length === 0) continue;
        nodeBindings[field] = list;
        if (nodeId !== root.id) continue;
        const key = rootBindingKey(nodeId, field);
        const existing = rootBindings[key];
        if (existing === undefined) {
          rootBindings[key] = list;
        } else {
          const merged = [...existing];
          for (const entry of list) {
            if (!merged.some((item) => item.variableId === entry.variableId)) merged.push(entry);
          }
          rootBindings[key] = merged;
        }
      }
      if (Object.keys(nodeBindings).length > 0) bindingsByNode[nodeId] = nodeBindings;
    }

    if (Object.keys(rootBindings).length > 0) supplement.boundVariables = rootBindings;
    if (Object.keys(bindingsByNode).length > 0) supplement.boundVariablesByNode = bindingsByNode;

    if (missingVariableIds.size > 0) {
      addUnsupported(
        `Variable ids ${[...missingVariableIds].sort().join(", ")} are referenced by this subtree but could not be resolved (remote or deleted).`,
      );
    }
    if (missingAliasTargets) {
      addUnsupported("Some variables alias another variable that could not be resolved locally.");
    }

    const referencedCollections = new Set<string>();
    for (const variable of variablesById.values()) {
      referencedCollections.add(variable.variableCollectionId);
    }
    const collectionInfos: VariableCollectionInfo[] = [];
    for (const collectionId of referencedCollections) {
      const collection = collectionById.get(collectionId);
      if (collection !== undefined) {
        collectionInfos.push({
          id: collection.id,
          name: collection.name,
          modes: collection.modes.map((mode) => ({ modeId: mode.modeId, name: mode.name })),
          defaultModeId: collection.defaultModeId,
          remote: collection.remote,
          hiddenFromPublishing: collection.hiddenFromPublishing,
          variableCount: collection.variableIds.length,
        });
      }
    }
    if (collectionInfos.length > 0) supplement.variableCollections = collectionInfos;

    warnings.push(
      "boundVariablesByNode groups bindings by node id and field name; the root boundVariables map uses '<nodeId>' for scalar fields and '<nodeId>:<field>' for grouped fields.",
    );
  } else if (variableIds.size > 0) {
    warnings.push("Variables and variable bindings were excluded by the job's extraction flags.");
  }

  // Styled text segments, component metadata and prototype reactions.
  const styledTextSegments: TextSegmentInfo[] = [];
  const reactions: PrototypeReaction[] = [];
  const advancedActionTypes = new Set<string>();
  let textSegmentsTruncated = false;
  let reactionsTruncated = false;
  let nodeHyperlink = false;

  for (const node of nodes) {
    if (node.type === "TEXT") {
      const scanned = textSegmentsOf(node);
      if (scanned.error !== undefined) {
        addUnsupported(
          `Styled text segments could not be read for text node ${node.id}: ${scanned.error}`,
        );
      }
      if (scanned.hasNodeHyperlink) nodeHyperlink = true;
      for (const segment of scanned.segments) {
        if (styledTextSegments.length >= MAX_TEXT_SEGMENTS) {
          textSegmentsTruncated = true;
          break;
        }
        styledTextSegments.push(segment);
      }
    }

    if (includePrototype && page !== null && node.type !== "PAGE") {
      const scanned = toPrototypeReactions(node, page);
      for (const type of scanned.advancedActionTypes) advancedActionTypes.add(type);
      for (const reaction of scanned.reactions) {
        if (reactions.length >= MAX_SUPPLEMENT_REACTIONS) {
          reactionsTruncated = true;
          break;
        }
        reactions.push(reaction);
      }
    }

    if (node.type === "COMPONENT" || node.type === "COMPONENT_SET") {
      const properties = componentPropertyMap(node);
      if (properties !== undefined && supplement.componentProperties === undefined) {
        supplement.componentProperties = properties;
      }
    }
  }

  if (styledTextSegments.length > 0) supplement.styledTextSegments = styledTextSegments;
  if (textSegmentsTruncated) {
    addUnsupported(
      `Styled text segments were truncated at ${MAX_TEXT_SEGMENTS} entries; later text nodes are summarised only by their node data.`,
    );
  }
  if (nodeHyperlink) {
    addUnsupported("Text hyperlinks pointing to a node are encoded as 'node:<nodeId>'.");
  }

  if (includePrototype) {
    if (reactions.length > 0) supplement.reactions = reactions;
    if (reactionsTruncated) {
      addUnsupported(`Prototype reactions were truncated at ${MAX_SUPPLEMENT_REACTIONS} entries.`);
    }
    if (advancedActionTypes.size > 0) {
      addUnsupported(
        `Prototype action types ${[...advancedActionTypes].sort().join(", ")} are reported by type only; their parameters are not representable in PrototypeAction v1.`,
      );
    }
    if (page !== null) {
      const flowPoints =
        (page.flowStartingPoints as ReadonlyArray<{ nodeId: string; name: string }> | undefined) ??
        [];
      if (flowPoints.length > 0) {
        supplement.prototypeFlows = flowPoints.map((flow) => ({
          id: `${page.id}/${flow.nodeId}`,
          name: flow.name,
          startingNodeId: flow.nodeId,
          pageId: page.id,
        }));
      }
    }
  }

  if (root.type !== "PAGE") {
    const variants = variantPropertyMap(root);
    if (variants !== undefined) supplement.variantProperties = variants;

    const mainComponent = await mainComponentRef(root);
    if (mainComponent !== undefined) supplement.mainComponent = mainComponent;
  }

  if (warnings.length > 0) supplement.warnings = warnings;
  const unsupportedList = [...unsupported.keys()];
  supplement.unsupported = unsupportedList;

  return { supplement, unsupported: unsupportedList };
}
