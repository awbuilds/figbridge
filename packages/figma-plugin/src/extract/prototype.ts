import { BridgeError } from "@figbridge/shared";
import type {
  PrototypeAction,
  PrototypeFlow,
  PrototypeInfo,
  PrototypePayload,
  PrototypeReaction,
} from "@figbridge/shared";
import type { PluginEnv } from "../env";
import { MAX_PROTOTYPE_REACTIONS } from "../constants";
import { findPageById } from "./screens";
import { toJsonValue } from "../util/json";

const ADVANCED_ACTION_TYPES = new Set([
  "SET_VARIABLE",
  "SET_VARIABLE_MODE",
  "CONDITIONAL",
  "UPDATE_MEDIA_RUNTIME",
]);

export function toPrototypeAction(action: Action): PrototypeAction {
  const type: string = action.type;
  const result: PrototypeAction = { type };

  if (action.type === "NODE") {
    if (action.destinationId !== null) result.destinationId = action.destinationId;
    result.navigation = String(action.navigation);
    if (action.transition !== null) {
      const transition = toJsonValue(action.transition);
      if (transition !== null && typeof transition === "object" && !Array.isArray(transition)) {
        result.transition = transition as Record<string, unknown>;
      }
    }
    return result;
  }

  if (action.type === "URL") {
    result.url = action.url;
    return result;
  }

  return result;
}

function reactionsOf(node: SceneNode): Reaction[] {
  if (!("reactions" in node)) return [];
  const reactions = node.reactions;
  return Array.isArray(reactions) ? reactions : [];
}

export function toPrototypeReactions(
  node: SceneNode,
  page: PageNode,
): { reactions: PrototypeReaction[]; advancedActionTypes: string[] } {
  const result: PrototypeReaction[] = [];
  const advanced = new Set<string>();

  for (const reaction of reactionsOf(node)) {
    const triggerValue = reaction.trigger === null ? {} : toJsonValue(reaction.trigger);
    const trigger: Record<string, unknown> =
      triggerValue !== null && typeof triggerValue === "object" && !Array.isArray(triggerValue)
        ? (triggerValue as Record<string, unknown>)
        : {};

    const rawActions: Action[] = reaction.actions ?? (reaction.action ? [reaction.action] : []);
    const actions = rawActions.map((action) => {
      if (ADVANCED_ACTION_TYPES.has(action.type)) advanced.add(action.type);
      return toPrototypeAction(action);
    });

    result.push({
      nodeId: node.id,
      nodeName: node.name,
      pageId: page.id,
      trigger,
      actions,
    });
  }

  return { reactions: result, advancedActionTypes: [...advanced] };
}

interface PagePrototypeScan {
  flows: PrototypeFlow[];
  reactions: PrototypeReaction[];
  advancedActionTypes: string[];
  truncated: boolean;
}

async function scanPagePrototype(page: PageNode, remaining: number): Promise<PagePrototypeScan> {
  await page.loadAsync();

  const flows: PrototypeFlow[] = [];
  const flowPoints =
    (page.flowStartingPoints as ReadonlyArray<{ nodeId: string; name: string }> | undefined) ?? [];
  for (const flow of flowPoints) {
    flows.push({
      id: `${page.id}/${flow.nodeId}`,
      name: flow.name,
      startingNodeId: flow.nodeId,
      pageId: page.id,
    });
  }

  const reactions: PrototypeReaction[] = [];
  const advanced = new Set<string>();
  let truncated = false;

  const nodes = page.findAll((node) => reactionsOf(node).length > 0);
  for (const node of nodes) {
    if (reactions.length >= remaining) {
      truncated = true;
      break;
    }
    const scanned = toPrototypeReactions(node, page);
    for (const type of scanned.advancedActionTypes) advanced.add(type);
    for (const reaction of scanned.reactions) {
      if (reactions.length >= remaining) {
        truncated = true;
        break;
      }
      reactions.push(reaction);
    }
  }

  return { flows, reactions, advancedActionTypes: [...advanced], truncated };
}

function readPages(env: PluginEnv, pageId: string | undefined): PageNode[] {
  if (pageId === undefined) return [...env.root.children];
  return [findPageById(env, pageId)];
}

export async function collectPrototype(env: PluginEnv, pageId?: string): Promise<PrototypePayload> {
  const pages = readPages(env, pageId);
  if (pages.length === 0) {
    throw new BridgeError("NODE_NOT_FOUND", "This document has no pages.", { details: { pageId } });
  }

  const flows: PrototypeFlow[] = [];
  const reactions: PrototypeReaction[] = [];
  const advanced = new Set<string>();
  const unsupported: string[] = [];
  let truncated = false;

  for (const page of pages) {
    const remaining = MAX_PROTOTYPE_REACTIONS - reactions.length;
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    const scan = await scanPagePrototype(page, remaining);
    flows.push(...scan.flows);
    reactions.push(...scan.reactions);
    for (const type of scan.advancedActionTypes) advanced.add(type);
    truncated = truncated || scan.truncated;
  }

  if (truncated) {
    unsupported.push(
      `Reactions were truncated at ${MAX_PROTOTYPE_REACTIONS} entries; the page scan limit was reached.`,
    );
  }
  if (advanced.size > 0) {
    unsupported.push(
      `Prototype action types ${[...advanced].sort().join(", ")} are reported by type only; their parameters are not representable in PrototypeAction v1.`,
    );
  }
  unsupported.push(
    "Prototype trigger payloads are exported as raw Plugin API objects; Figma does not expose a semantic trigger schema.",
  );

  const prototype: PrototypeInfo = {
    flows,
    reactions,
    unsupported: [...unsupported],
  };

  return { prototype, unsupported: [...unsupported] };
}
