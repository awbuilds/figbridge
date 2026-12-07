import { randomBytes } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import { BridgeError, MAX_JOB_TIMEOUT_MS } from "@figbridge/shared";
import type {
  ArtifactKind,
  BridgeErrorPayload,
  Job,
  JobParams,
  JobResultMessage,
} from "@figbridge/shared";

export interface QueuedArtifact {
  id: string;
  name: string;
  kind: ArtifactKind;
  mime: string;
  size: number;
  sha256: string;
}

export type JobOutcomeBody =
  | { status: "ok"; payload: unknown; artifacts: QueuedArtifact[] }
  | { status: "error"; error: BridgeErrorPayload }
  | { status: "cancelled"; reason: string };

export type JobOutcome = { job: Job } & JobOutcomeBody;

export interface EnqueueOptions {
  sessionId: string;
  documentId: string;
  params: JobParams;
  timeoutMs: number;
}

export interface QueuedJobHandle {
  job: Job;
  outcome: Promise<JobOutcome>;
}

export interface QueueOptions {
  maxQueueSize: number;
  maxArtifactsPerJob: number;
  log: FastifyBaseLogger;
}

export interface QueueStats {
  queued: number;
  inFlight: number;
  sessions: number;
}

type TombstoneReason = "timeout" | "cancelled" | "completed";

interface Tombstone {
  reason: TombstoneReason;
  at: number;
}

interface JobRecord {
  job: Job;
  assigned: boolean;
  settled: boolean;
  artifacts: Map<string, QueuedArtifact>;
  resolve: (outcome: JobOutcome) => void;
  promise: Promise<JobOutcome>;
}

const MAX_TOMBSTONES = 512;
const MIN_JOB_TIMEOUT_MS = 100;
const SWEEP_INTERVAL_MS = 250;

/**
 * Bounded, session-scoped job queue with long-poll wakeups, hard deadlines and
 * exactly-once delivery. One job may be in flight per session at a time.
 */
export class JobQueue {
  private readonly records = new Map<string, JobRecord>();
  private readonly pending = new Map<string, JobRecord[]>();
  private readonly inFlight = new Map<string, JobRecord>();
  private readonly waiters = new Map<string, Set<() => void>>();
  private readonly tombstones = new Map<string, Tombstone>();
  private readonly sweeper: NodeJS.Timeout;
  private closed = false;

  constructor(private readonly options: QueueOptions) {
    // A fixed interval keeps every timer duration a constant; job deadlines are
    // checked against their stored timestamps instead of one user-sized timer.
    this.sweeper = setInterval(() => this.sweepExpired(), SWEEP_INTERVAL_MS);
    this.sweeper.unref();
  }

  get size(): number {
    return this.records.size;
  }

  enqueue(options: EnqueueOptions): QueuedJobHandle {
    if (this.closed) {
      throw new BridgeError("SERVER_UNAVAILABLE", "The bridge is shutting down.");
    }
    if (this.records.size >= this.options.maxQueueSize) {
      throw new BridgeError("QUEUE_FULL", "The job queue is full. Retry shortly.", {
        details: { maxQueueSize: this.options.maxQueueSize },
      });
    }

    const now = Date.now();
    const timeoutMs = Math.max(
      MIN_JOB_TIMEOUT_MS,
      Math.min(Math.round(options.timeoutMs), MAX_JOB_TIMEOUT_MS),
    );
    const job = {
      id: `job_${randomBytes(8).toString("hex")}`,
      sessionId: options.sessionId,
      documentId: options.documentId,
      createdAt: new Date(now).toISOString(),
      deadlineAt: new Date(now + timeoutMs).toISOString(),
      attempt: 0,
      ...options.params,
    } as Job;

    let resolveOutcome: (outcome: JobOutcome) => void = () => undefined;
    const promise = new Promise<JobOutcome>((resolve) => {
      resolveOutcome = resolve;
    });

    const record: JobRecord = {
      job,
      assigned: false,
      settled: false,
      artifacts: new Map(),
      resolve: resolveOutcome,
      promise,
    };

    this.records.set(job.id, record);
    const list = this.pending.get(job.sessionId) ?? [];
    list.push(record);
    this.pending.set(job.sessionId, list);
    this.notify(job.sessionId);
    return { job: { ...job }, outcome: promise };
  }

  /**
   * Long-poll. Returns the next job for the session, or null when the wait
   * expires. The 204 is decided by the caller.
   */
  async takeJob(sessionId: string, waitMs: number): Promise<Job | null> {
    const deadline = Date.now() + Math.max(0, Math.round(waitMs));
    for (;;) {
      if (!this.inFlight.has(sessionId)) {
        const next = this.shiftPending(sessionId);
        if (next !== null) return this.assign(next);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) return null;
      const signalled = await this.wait(sessionId, remaining);
      if (!signalled) return null;
    }
  }

  beginArtifact(sessionId: string, jobId: string, artifactId: string): void {
    const record = this.requireRunning(sessionId, jobId);
    if (record.artifacts.has(artifactId)) {
      throw new BridgeError("BAD_REQUEST", "That artifact id was already uploaded for this job.", {
        details: { jobId, artifactId },
      });
    }
    if (record.artifacts.size >= this.options.maxArtifactsPerJob) {
      throw new BridgeError(
        "BAD_REQUEST",
        "This job already has the maximum number of artifacts.",
        {
          details: { jobId, maxArtifacts: this.options.maxArtifactsPerJob },
        },
      );
    }
  }

  attachArtifact(sessionId: string, jobId: string, artifact: QueuedArtifact): void {
    const record = this.requireRunning(sessionId, jobId);
    if (record.artifacts.has(artifact.id)) {
      throw new BridgeError("BAD_REQUEST", "That artifact id was already uploaded for this job.", {
        details: { jobId, artifactId: artifact.id },
      });
    }
    record.artifacts.set(artifact.id, artifact);
  }

  submitResult(sessionId: string, message: JobResultMessage): { jobId: string; status: string } {
    const record = this.requireRunning(sessionId, message.jobId);

    if (message.status === "ok") {
      const declared = message.artifacts ?? [];
      const seen = new Set<string>();
      const artifacts: QueuedArtifact[] = [];
      for (const declaration of declared) {
        if (seen.has(declaration.id)) {
          throw new BridgeError("BAD_REQUEST", "A result declared the same artifact id twice.", {
            details: { artifactId: declaration.id },
          });
        }
        seen.add(declaration.id);
        const uploaded = record.artifacts.get(declaration.id);
        if (uploaded === undefined) {
          throw new BridgeError(
            "BAD_REQUEST",
            "The result declared an artifact that was never uploaded.",
            { details: { artifactId: declaration.id } },
          );
        }
        if (uploaded.size !== declaration.size) {
          throw new BridgeError(
            "BAD_REQUEST",
            "The declared artifact size does not match the upload.",
            {
              details: {
                artifactId: declaration.id,
                uploaded: uploaded.size,
                declared: declaration.size,
              },
            },
          );
        }
        if (declaration.sha256 !== undefined && declaration.sha256 !== uploaded.sha256) {
          throw new BridgeError(
            "BAD_REQUEST",
            "The declared artifact digest does not match the upload.",
            {
              details: { artifactId: declaration.id },
            },
          );
        }
        artifacts.push(uploaded);
      }
      this.settle(record, { status: "ok", payload: message.payload, artifacts });
      return { jobId: message.jobId, status: message.status };
    }

    if (message.status === "error") {
      if (message.error === undefined) {
        throw new BridgeError("BAD_REQUEST", "An error result must include a BridgeErrorPayload.", {
          details: { jobId: message.jobId },
        });
      }
      this.settle(record, { status: "error", error: message.error });
      return { jobId: message.jobId, status: message.status };
    }

    this.settle(record, { status: "cancelled", reason: "plugin" });
    return { jobId: message.jobId, status: message.status };
  }

  cancel(jobId: string, reason: string): boolean {
    const record = this.records.get(jobId);
    if (record === undefined || record.settled) return false;
    this.settle(record, { status: "cancelled", reason });
    return true;
  }

  stats(): QueueStats {
    let queued = 0;
    for (const list of this.pending.values()) queued += list.length;
    return { queued, inFlight: this.inFlight.size, sessions: this.pending.size };
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.sweeper);
    for (const record of [...this.records.values()]) {
      this.settle(record, { status: "cancelled", reason: "shutdown" });
    }
    this.records.clear();
    this.pending.clear();
    this.inFlight.clear();
    for (const listeners of this.waiters.values()) {
      for (const listener of listeners) listener();
    }
    this.waiters.clear();
    this.tombstones.clear();
  }

  private shiftPending(sessionId: string): JobRecord | null {
    const list = this.pending.get(sessionId);
    if (list === undefined) return null;
    for (;;) {
      const candidate = list.shift();
      if (candidate === undefined) {
        this.pending.delete(sessionId);
        return null;
      }
      if (candidate.settled) continue;
      if (Date.now() >= Date.parse(candidate.job.deadlineAt)) {
        this.expire(candidate.job.id);
        continue;
      }
      if (list.length === 0) this.pending.delete(sessionId);
      return candidate;
    }
  }

  private assign(record: JobRecord): Job {
    record.assigned = true;
    record.job.attempt += 1;
    this.inFlight.set(record.job.sessionId, record);
    this.notify(record.job.sessionId);
    return { ...record.job };
  }

  private settle(record: JobRecord, outcome: JobOutcomeBody): void {
    if (record.settled) return;
    record.settled = true;
    this.records.delete(record.job.id);
    const sessionId = record.job.sessionId;
    if (this.inFlight.get(sessionId) === record) this.inFlight.delete(sessionId);
    const reason: TombstoneReason =
      outcome.status === "cancelled"
        ? "cancelled"
        : outcome.status === "error" && outcome.error.code === "JOB_TIMEOUT"
          ? "timeout"
          : "completed";
    this.rememberTombstone(record.job.id, reason);
    record.resolve({ job: { ...record.job }, ...outcome } as JobOutcome);
    this.notify(sessionId);
  }

  private rememberTombstone(jobId: string, reason: TombstoneReason): void {
    this.tombstones.set(jobId, { reason, at: Date.now() });
    if (this.tombstones.size > MAX_TOMBSTONES) {
      const oldest = this.tombstones.keys().next().value;
      if (oldest !== undefined) this.tombstones.delete(oldest);
    }
  }

  private sweepExpired(): void {
    if (this.closed) return;
    const now = Date.now();
    for (const record of [...this.records.values()]) {
      if (!record.settled && now >= Date.parse(record.job.deadlineAt)) {
        this.expire(record.job.id);
      }
    }
  }

  private expire(jobId: string): void {
    const record = this.records.get(jobId);
    if (record === undefined || record.settled) return;
    const error: BridgeErrorPayload = {
      code: "JOB_TIMEOUT",
      message: "The Figma plugin did not answer before the job deadline.",
      details: { jobId, type: record.job.type, deadlineAt: record.job.deadlineAt },
      retryable: true,
    };
    this.options.log.warn({ jobId, type: record.job.type }, "Job deadline exceeded");
    this.settle(record, { status: "error", error });
  }

  private requireRunning(sessionId: string, jobId: string): JobRecord {
    const record = this.records.get(jobId);
    if (record === undefined) {
      const tombstone = this.tombstones.get(jobId);
      if (tombstone?.reason === "timeout") {
        throw new BridgeError("JOB_TIMEOUT", "That job already exceeded its deadline.", {
          details: { jobId },
        });
      }
      if (tombstone?.reason === "cancelled") {
        throw new BridgeError("JOB_CANCELLED", "That job was cancelled.", { details: { jobId } });
      }
      throw new BridgeError("NOT_FOUND", "Unknown or finished job.", { details: { jobId } });
    }
    if (record.job.sessionId !== sessionId) {
      // Do not confirm that another session owns this job.
      throw new BridgeError("NOT_FOUND", "Unknown or finished job.", { details: { jobId } });
    }
    if (!record.assigned || record.settled) {
      throw new BridgeError("BAD_REQUEST", "That job is not running.", { details: { jobId } });
    }
    if (Date.now() >= Date.parse(record.job.deadlineAt)) {
      this.expire(jobId);
      throw new BridgeError("JOB_TIMEOUT", "That job already exceeded its deadline.", {
        details: { jobId },
      });
    }
    return record;
  }

  private notify(sessionId: string): void {
    const listeners = this.waiters.get(sessionId);
    if (listeners === undefined) return;
    this.waiters.delete(sessionId);
    for (const listener of [...listeners]) listener();
    listeners.clear();
  }

  private wait(sessionId: string, timeoutMs: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let bucket = this.waiters.get(sessionId);
      if (bucket === undefined) {
        bucket = new Set();
        this.waiters.set(sessionId, bucket);
      }
      const listeners = bucket;
      let settled = false;
      const finish = (value: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        listeners.delete(listener);
        if (listeners.size === 0 && this.waiters.get(sessionId) === listeners) {
          this.waiters.delete(sessionId);
        }
        resolve(value);
      };
      const listener = (): void => finish(true);
      const timer = setTimeout(() => finish(false), timeoutMs);
      timer.unref();
      listeners.add(listener);
    });
  }
}
