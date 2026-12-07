import type {
  ArtifactKind,
  BridgeErrorPayload,
  ConnectResponse,
  Job,
  JobResultMessage,
  PairResponse,
  PluginDocumentDescriptor,
} from "@figbridge/shared";
import { sampleDocument } from "./fixtures.js";

export interface UploadInput {
  artifactId: string;
  name: string;
  kind: ArtifactKind;
  mime: string;
  body: Uint8Array;
  contentType?: string;
}

export interface PluginJobContext {
  job: Job;
  upload(input: UploadInput): Promise<{ status: number; body: string }>;
  submit(message: JobResultMessage): Promise<{ status: number; body: string }>;
}

export interface PluginOutcome {
  status?: "ok" | "error" | "cancelled";
  payload?: unknown;
  error?: BridgeErrorPayload;
  artifacts?: UploadInput[];
}

export type PluginJobHandler = (context: PluginJobContext) => Promise<PluginOutcome | void>;

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function pollJobs(
  baseUrl: string,
  token: string,
  waitMs: number,
  signal?: AbortSignal,
): Promise<Job | null> {
  const response = await fetch(`${baseUrl}/v1/plugin/jobs?waitMs=${Math.round(waitMs)}`, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (response.status === 204) return null;
  if (!response.ok) {
    throw new Error(`poll failed: ${response.status} ${await response.text()}`);
  }
  return (await response.json()) as Job;
}

export async function uploadArtifact(
  baseUrl: string,
  token: string,
  jobId: string,
  input: UploadInput,
): Promise<{ status: number; body: string }> {
  const response = await fetch(`${baseUrl}/v1/plugin/jobs/${jobId}/artifacts/${input.artifactId}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": input.contentType ?? "application/octet-stream",
      "x-figbridge-artifact-name": input.name,
      "x-figbridge-artifact-kind": input.kind,
      "x-figbridge-artifact-mime": input.mime,
    },
    body: new Uint8Array(input.body),
  });
  return { status: response.status, body: await response.text() };
}

export async function submitResult(
  baseUrl: string,
  token: string,
  message: JobResultMessage,
): Promise<{ status: number; body: string }> {
  const response = await fetch(`${baseUrl}/v1/plugin/jobs/${message.jobId}/result`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(message),
  });
  return { status: response.status, body: await response.text() };
}

/**
 * A plugin that never polls on its own: tests receive jobs and drive uploads and
 * results explicitly, which is what the artifact and queue edge cases need.
 */
export class ManualPlugin {
  constructor(
    readonly baseUrl: string,
    readonly deviceId: string,
    readonly deviceToken: string,
    readonly sessionId: string,
    readonly sessionToken: string,
    readonly documentId: string,
  ) {}

  static async pair(options: PairOptions): Promise<ManualPlugin> {
    const document = options.document ?? sampleDocument();
    const response = await fetch(`${options.baseUrl}/v1/plugin/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: options.code,
        protocolVersion: 1,
        pluginVersion: "0.0.1",
        deviceName: options.deviceName ?? "Manual Plugin",
        document,
      }),
    });
    if (!response.ok) {
      throw new Error(`pair failed: ${response.status} ${await response.text()}`);
    }
    const body = (await response.json()) as PairResponse;
    return new ManualPlugin(
      options.baseUrl,
      body.deviceId,
      body.deviceToken,
      body.session.sessionId,
      body.session.sessionToken,
      document.localId,
    );
  }

  poll(waitMs = 1_000): Promise<Job | null> {
    return pollJobs(this.baseUrl, this.sessionToken, waitMs);
  }

  upload(jobId: string, input: UploadInput): Promise<{ status: number; body: string }> {
    return uploadArtifact(this.baseUrl, this.sessionToken, jobId, input);
  }

  result(message: JobResultMessage): Promise<{ status: number; body: string }> {
    return submitResult(this.baseUrl, this.sessionToken, message);
  }
}

export interface PairOptions {
  code: string;
  document?: PluginDocumentDescriptor;
  deviceName?: string;
  baseUrl: string;
}

/**
 * A fake plugin that behaves like the real one: one long-poll at a time, a
 * handler per job type, artifact uploads before the result message.
 */
export class FakePlugin {
  readonly handled: Job[] = [];
  readonly errors: unknown[] = [];
  private readonly handlers = new Map<string, PluginJobHandler>();
  private running = false;
  private abort: AbortController | null = null;
  private loopPromise: Promise<void> | null = null;

  constructor(
    readonly baseUrl: string,
    readonly deviceId: string,
    readonly deviceToken: string,
    readonly sessionId: string,
    readonly sessionToken: string,
    readonly documentId: string,
  ) {}

  static async pair(options: PairOptions): Promise<FakePlugin> {
    const document = options.document ?? sampleDocument();
    const response = await fetch(`${options.baseUrl}/v1/plugin/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: options.code,
        protocolVersion: 1,
        pluginVersion: "0.0.1",
        deviceName: options.deviceName ?? "Fake Plugin",
        document,
      }),
    });
    if (!response.ok) {
      throw new Error(`pair failed: ${response.status} ${await response.text()}`);
    }
    const body = (await response.json()) as PairResponse;
    return new FakePlugin(
      options.baseUrl,
      body.deviceId,
      body.deviceToken,
      body.session.sessionId,
      body.session.sessionToken,
      document.localId,
    );
  }

  static async connect(
    baseUrl: string,
    deviceToken: string,
    document: PluginDocumentDescriptor = sampleDocument(),
  ): Promise<FakePlugin> {
    const response = await fetch(`${baseUrl}/v1/plugin/connect`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceToken, protocolVersion: 1, pluginVersion: "0.0.1", document }),
    });
    if (!response.ok) {
      throw new Error(`connect failed: ${response.status} ${await response.text()}`);
    }
    const body = (await response.json()) as ConnectResponse;
    return new FakePlugin(
      baseUrl,
      "",
      deviceToken,
      body.session.sessionId,
      body.session.sessionToken,
      document.localId,
    );
  }

  on(type: Job["type"], handler: PluginJobHandler): this {
    this.handlers.set(type, handler);
    return this;
  }

  start(waitMs = 500): void {
    if (this.running) return;
    this.running = true;
    this.abort = new AbortController();
    this.loopPromise = this.loop(waitMs);
  }

  async stop(): Promise<void> {
    this.running = false;
    this.abort?.abort();
    await this.loopPromise?.catch(() => undefined);
    this.loopPromise = null;
  }

  async waitFor<T>(check: () => T | undefined | null, timeoutMs = 5_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = check();
      if (value !== undefined && value !== null) return value;
      if (Date.now() >= deadline) throw new Error("waitFor timed out");
      await delay(10);
    }
  }

  private async loop(waitMs: number): Promise<void> {
    while (this.running) {
      let job: Job | null;
      try {
        job = await pollJobs(this.baseUrl, this.sessionToken, waitMs, this.abort?.signal);
      } catch (error) {
        if (!this.running) return;
        this.errors.push(error);
        await delay(25);
        continue;
      }
      if (job === null) continue;
      await this.handle(job);
    }
  }

  private async handle(job: Job): Promise<void> {
    this.handled.push(job);
    const context: PluginJobContext = {
      job,
      upload: (input) => uploadArtifact(this.baseUrl, this.sessionToken, job.id, input),
      submit: (message) => submitResult(this.baseUrl, this.sessionToken, message),
    };
    const handler = this.handlers.get(job.type);
    if (handler === undefined) {
      await context.submit({
        jobId: job.id,
        status: "error",
        error: { code: "UNSUPPORTED_NODE", message: `No fake handler for ${job.type}` },
      });
      return;
    }

    try {
      const outcome = (await handler(context)) ?? { status: "ok" as const };
      const status = outcome.status ?? "ok";
      if (status === "error") {
        await context.submit({
          jobId: job.id,
          status: "error",
          error: outcome.error ?? { code: "INTERNAL", message: "Fake handler reported an error." },
        });
        return;
      }
      if (status === "cancelled") {
        await context.submit({ jobId: job.id, status: "cancelled" });
        return;
      }

      const artifacts = outcome.artifacts ?? [];
      for (const artifact of artifacts) {
        const uploaded = await context.upload(artifact);
        if (uploaded.status !== 200) {
          throw new Error(
            `artifact ${artifact.artifactId} upload failed: ${uploaded.status} ${uploaded.body}`,
          );
        }
      }
      await context.submit({
        jobId: job.id,
        status: "ok",
        payload: outcome.payload,
        artifacts: artifacts.map((artifact) => ({
          id: artifact.artifactId,
          name: artifact.name,
          kind: artifact.kind,
          mime: artifact.mime,
          size: artifact.body.byteLength,
        })),
      });
    } catch (error) {
      this.errors.push(error);
      await context
        .submit({
          jobId: job.id,
          status: "error",
          error: { code: "INTERNAL", message: "Fake plugin handler failed." },
        })
        .catch(() => undefined);
    }
  }
}
