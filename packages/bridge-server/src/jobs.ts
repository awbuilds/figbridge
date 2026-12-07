import { BridgeError } from "@figbridge/shared";
import type { BridgeErrorPayload, Job, JobParams } from "@figbridge/shared";
import type { JobQueue, QueuedArtifact } from "./queue.js";
import type { SessionRecord } from "./state.js";
import type { SessionRegistry } from "./sessions.js";

export interface JobRunnerContext {
  queue: JobQueue;
  registry: SessionRegistry;
  defaultTimeoutMs: number;
}

export interface JobExecution {
  job: Job;
  payload: unknown;
  artifacts: QueuedArtifact[];
}

export interface RunJobOptions {
  session: SessionRecord;
  params: JobParams;
  timeoutMs?: number;
  /** Permit queueing even when the session is stale/offline (cached workflows). */
  allowOffline?: boolean;
  /** Called as soon as the job is queued, so callers can cancel it. */
  onQueued?: (job: Job) => void;
}

export function bridgeErrorFromPayload(payload: BridgeErrorPayload): BridgeError {
  return new BridgeError(payload.code, payload.message, {
    ...(payload.details === undefined ? {} : { details: payload.details }),
    ...(payload.retryable === undefined ? {} : { retryable: payload.retryable }),
  });
}

/**
 * Queues one job for a document session and resolves with the plugin's result.
 * Every failure mode is a typed BridgeError, so callers can rely on HTTP status
 * mapping from the shared error table.
 */
export async function runJob(
  context: JobRunnerContext,
  options: RunJobOptions,
): Promise<JobExecution> {
  const { session } = options;
  if (options.allowOffline !== true && !context.registry.isOnline(session)) {
    throw new BridgeError("PLUGIN_OFFLINE", "The Figma plugin is not connected for that session.", {
      details: { sessionId: session.id, documentId: session.documentId },
    });
  }

  const handle = context.queue.enqueue({
    sessionId: session.id,
    documentId: session.documentId,
    params: options.params,
    timeoutMs: options.timeoutMs ?? context.defaultTimeoutMs,
  });
  options.onQueued?.(handle.job);
  const outcome = await handle.outcome;

  if (outcome.status === "error") {
    throw bridgeErrorFromPayload(outcome.error);
  }
  if (outcome.status === "cancelled") {
    throw new BridgeError("JOB_CANCELLED", "The job was cancelled before it finished.", {
      details: { reason: outcome.reason, jobId: outcome.job.id },
    });
  }
  return { job: outcome.job, payload: outcome.payload, artifacts: outcome.artifacts };
}
