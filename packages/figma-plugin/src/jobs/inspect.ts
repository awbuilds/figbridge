import { BridgeError } from "@figbridge/shared";
import type {
  Job,
  NodeChildrenPayload,
  NodePayload,
  PageRef,
  PageScreensPayload,
  SelectionPayload,
} from "@figbridge/shared";
import { DEFAULT_CHILD_DEPTH, MAX_CHILD_DEPTH, MAX_CHILD_NODES } from "../constants";
import { buildDocumentInfo, readPages } from "../extract/document";
import { summarizeNode } from "../extract/node-summary";
import { collectPageComponents, findPageById, scanPageScreens } from "../extract/screens";
import { collectPrototype } from "../extract/prototype";
import type { JobContext, JobOutcome } from "./types";
import { loadForRead, resolveNode } from "./nodes";

function pageRefFor(context: JobContext, pageId: string): PageRef {
  const pages = readPages(context.env);
  const ref = pages.find((page) => page.id === pageId);
  if (ref === undefined) {
    throw new BridgeError("NODE_NOT_FOUND", `Page ${pageId} was not found in this document.`, {
      details: { pageId },
    });
  }
  return ref;
}

export function runDocumentInfo(context: JobContext): JobOutcome {
  return { payload: buildDocumentInfo(context.env), artifacts: [] };
}

export function runPagesList(context: JobContext): JobOutcome {
  return { payload: readPages(context.env), artifacts: [] };
}

export async function runPageScreens(
  job: Extract<Job, { type: "page.screens" }>,
  context: JobContext,
): Promise<JobOutcome> {
  const page = findPageById(context.env, job.pageId);
  const scan = await scanPageScreens(page);
  const components = job.includeComponents === false ? [] : await collectPageComponents(page);
  const prototype = await collectPrototype(context.env, job.pageId);

  const payload: PageScreensPayload = {
    page: pageRefFor(context, job.pageId),
    screens: scan.screens,
    sections: scan.sections,
    components,
    prototype: prototype.prototype,
  };
  return { payload, artifacts: [] };
}

export function runSelectionGet(context: JobContext): JobOutcome {
  const page = context.env.currentPage;
  const payload: SelectionPayload = {
    pageId: page.id,
    pageName: page.name,
    nodes: page.selection.map((node) => summarizeNode(node)),
  };
  return { payload, artifacts: [] };
}

export async function runNodeGet(
  job: Extract<Job, { type: "node.get" }>,
  context: JobContext,
): Promise<JobOutcome> {
  const node = await resolveNode(context.env, job.nodeId);
  await loadForRead(node);
  const payload: NodePayload = {
    node: summarizeNode(node, { withDescendantCount: true }),
  };
  return { payload, artifacts: [] };
}

export async function runNodeChildren(
  job: Extract<Job, { type: "node.children" }>,
  context: JobContext,
): Promise<JobOutcome> {
  const node = await resolveNode(context.env, job.nodeId);
  await loadForRead(node);

  if (node.type === "DOCUMENT") {
    throw new BridgeError("UNSUPPORTED_NODE", "The document root has no child list.", {
      details: { nodeId: job.nodeId },
    });
  }

  const depth = Math.min(MAX_CHILD_DEPTH, Math.max(1, job.depth ?? DEFAULT_CHILD_DEPTH));
  const nodes: NodeChildrenPayload["nodes"] = [];

  if ("children" in node) {
    const queue: Array<{ node: SceneNode; level: number }> = node.children.map((child) => ({
      node: child,
      level: 1,
    }));

    while (queue.length > 0 && nodes.length < MAX_CHILD_NODES) {
      const entry = queue.shift();
      if (entry === undefined) break;
      nodes.push(summarizeNode(entry.node));
      if (entry.level >= depth) continue;
      if (!("children" in entry.node)) continue;
      for (const child of entry.node.children) {
        if (nodes.length + queue.length >= MAX_CHILD_NODES) break;
        queue.push({ node: child, level: entry.level + 1 });
      }
    }
  }

  const payload: NodeChildrenPayload = { nodes, depth };
  return { payload, artifacts: [] };
}
