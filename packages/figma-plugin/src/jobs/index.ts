import { BridgeError, toBridgeErrorPayload } from "@figbridge/shared";
import type { Job, JobResultMessage } from "@figbridge/shared";
import { collectComponents } from "../extract/components";
import { collectPrototype } from "../extract/prototype";
import { collectStyles } from "../extract/styles";
import { collectVariables } from "../extract/variables";
import { runNodeAssets } from "./assets";
import { runNodeDesign } from "./design";
import { runNodeExport } from "./export";
import {
  runDocumentInfo,
  runNodeChildren,
  runNodeGet,
  runPageScreens,
  runPagesList,
  runSelectionGet,
} from "./inspect";
import { JobArtifacts, type JobContext, type JobOutcome } from "./types";

export async function runJob(job: Job, context: JobContext): Promise<JobOutcome> {
  const artifacts = new JobArtifacts(context);

  switch (job.type) {
    case "document.info":
      return runDocumentInfo(context);
    case "pages.list":
      return runPagesList(context);
    case "page.screens":
      return runPageScreens(job, context);
    case "selection.get":
      return runSelectionGet(context);
    case "node.get":
      return runNodeGet(job, context);
    case "node.children":
      return runNodeChildren(job, context);
    case "node.design":
      return runNodeDesign(job, context, artifacts);
    case "node.export":
      return runNodeExport(job, context, artifacts);
    case "node.assets":
      return runNodeAssets(job, context, artifacts);
    case "variables.list":
      return { payload: await collectVariables(context.env), artifacts: [] };
    case "styles.list":
      return { payload: await collectStyles(context.env), artifacts: [] };
    case "components.list":
      return { payload: await collectComponents(context.env, job.pageId), artifacts: [] };
    case "prototype.list":
      return { payload: await collectPrototype(context.env, job.pageId), artifacts: [] };
    default:
      break;
  }

  const type = (job as { type: string }).type;
  throw new BridgeError("BAD_REQUEST", `Job type "${type}" is not supported by this plugin.`, {
    details: { jobType: type },
  });
}

export function errorResult(jobId: string, error: unknown): JobResultMessage {
  return {
    jobId,
    status: "error",
    error: toBridgeErrorPayload(error),
  };
}

export function cancelledResult(jobId: string): JobResultMessage {
  return { jobId, status: "cancelled" };
}
