import { BridgeError } from "@figbridge/shared";
import type { DesignPayload, Job } from "@figbridge/shared";
import { buildNodeSupplement, type SupplementDeps } from "../extract/supplement";
import { summarizeNode } from "../extract/node-summary";
import { slugFileName } from "../util/names";
import { utf8Encode } from "../util/utf8";
import { assertExportableNode } from "../export/capabilities";
import { loadForRead, resolveNode } from "./nodes";
import type { JobArtifacts, JobContext, JobOutcome } from "./types";

export function supplementDeps(context: JobContext): SupplementDeps {
  return {
    getStyleByIdAsync: (id: string) => context.env.getStyleByIdAsync(id),
    getVariableByIdAsync: (id: string) => context.env.variables.getVariableByIdAsync(id),
    getLocalVariableCollectionsAsync: () =>
      context.env.variables.getLocalVariableCollectionsAsync(),
  };
}

export async function runNodeDesign(
  job: Extract<Job, { type: "node.design" }>,
  context: JobContext,
  artifacts: JobArtifacts,
): Promise<JobOutcome> {
  const node = await resolveNode(context.env, job.nodeId);
  await loadForRead(node);
  assertExportableNode(node, "json");

  const summary = summarizeNode(node, { withDescendantCount: true });
  const baseName = slugFileName(node.name, "node");

  let design: object;
  try {
    design = await node.exportAsync({ format: "JSON_REST_V1" });
  } catch (error) {
    throw new BridgeError(
      "EXPORT_FAILED",
      `Figma could not export design JSON for node "${node.name}" (${node.id}).`,
      {
        details: { nodeId: node.id, nodeType: node.type, format: "json" },
        cause: error,
      },
    );
  }

  const designJson = JSON.stringify(design);
  if (typeof designJson !== "string") {
    throw new BridgeError("EXPORT_FAILED", "Figma returned an empty design export.", {
      details: { nodeId: node.id, format: "json" },
    });
  }

  await artifacts.add({
    id: "design",
    name: `${baseName}.design.json`,
    kind: "design",
    mime: "application/json",
    bytes: utf8Encode(designJson),
  });

  let unsupported: string[];
  if (job.includeSupplement === false) {
    unsupported = ["The NodeSupplement was not requested for this job."];
  } else {
    const built = await buildNodeSupplement(node, supplementDeps(context), {
      includeStyles: job.includeStyles,
      includeVariables: job.includeVariables,
      includePrototype: job.includePrototype,
    });
    const supplementJson = JSON.stringify(built.supplement);
    await artifacts.add({
      id: "supplement",
      name: `${baseName}.supplement.json`,
      kind: "supplement",
      mime: "application/json",
      bytes: utf8Encode(supplementJson),
    });
    unsupported = built.unsupported;
  }

  const payload: DesignPayload = { summary, unsupported };
  return { payload, artifacts: artifacts.list() };
}
