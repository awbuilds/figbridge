/** Bounded breadth-first traversal of a node subtree. */

import { MAX_SUBTREE_SCAN_NODES } from "../constants";

export interface SubtreeScan {
  nodes: SceneNode[];
  truncated: boolean;
}

function hasSceneChildren(node: SceneNode | PageNode): node is (SceneNode | PageNode) & {
  children: ReadonlyArray<SceneNode>;
} {
  return "children" in node;
}

export function collectSceneSubtree(
  root: SceneNode | PageNode,
  cap = MAX_SUBTREE_SCAN_NODES,
): SubtreeScan {
  const nodes: SceneNode[] = [];
  const queue: Array<SceneNode | PageNode> = [root];
  let truncated = false;

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    if (current.type !== "PAGE") nodes.push(current);
    if (!hasSceneChildren(current)) continue;
    for (const child of current.children) {
      if (nodes.length + queue.length >= cap) {
        truncated = true;
        break;
      }
      queue.push(child);
    }
    if (truncated) break;
  }

  return { nodes, truncated };
}

export function pageOfNode(node: SceneNode): PageNode | null {
  let current: BaseNode | null = node.parent;
  let depth = 0;
  while (current !== null && depth < 128) {
    if (current.type === "PAGE") return current;
    current = current.parent;
    depth += 1;
  }
  return null;
}
