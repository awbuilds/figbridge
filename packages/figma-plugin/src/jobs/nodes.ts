import { BridgeError } from "@figbridge/shared";
import type { PluginEnv } from "../env";

/** Resolve a node without loading the whole document unless the node is not reachable yet. */
export async function resolveNode(env: PluginEnv, nodeId: string): Promise<BaseNode> {
  const direct = await env.getNodeByIdAsync(nodeId);
  if (direct !== null) return direct;

  await env.loadAllPagesAsync();
  const retry = await env.getNodeByIdAsync(nodeId);
  if (retry !== null) return retry;

  throw new BridgeError("NODE_NOT_FOUND", `Node ${nodeId} was not found in this document.`, {
    details: { nodeId },
  });
}

/** Page contents require `loadAsync` under `documentAccess: "dynamic-page"`. */
export async function loadForRead(node: BaseNode): Promise<void> {
  if (node.type === "PAGE") await node.loadAsync();
}
