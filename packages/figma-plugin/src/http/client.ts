/**
 * Authenticated HTTP client for the local bridge. Every request is loopback
 * only, time bounded, and validated against the frozen v1 contract.
 */

import { BridgeError, PROTOCOL_VERSION } from "@figbridge/shared";
import type {
  BridgeErrorPayload,
  ConnectRequest,
  ConnectResponse,
  Job,
  JobResultMessage,
  PairRequest,
  PairResponse,
} from "@figbridge/shared";
import {
  CONNECT_REQUEST_TIMEOUT_MS,
  HEARTBEAT_REQUEST_TIMEOUT_MS,
  POLL_REQUEST_TIMEOUT_MS,
  POLL_WAIT_MS,
  RESULT_REQUEST_TIMEOUT_MS,
  UPLOAD_REQUEST_TIMEOUT_MS,
} from "../constants";
import {
  ConnectResponseSchema,
  ErrorEnvelopeSchema,
  HeartbeatResponseSchema,
  JobSchema,
  PairResponseSchema,
} from "../protocol/schemas";
import { withTimeout } from "../util/timeout";
import { normalizeServerUrl } from "../util/url";
import {
  CancelledError,
  createAbortHandle,
  errorMessage,
  isAbortError,
  isCancelledError,
  resolveFetch,
  type RawFetch,
} from "./fetch";

export interface BridgeApiOptions {
  fetchImpl?: RawFetch;
}

export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ArtifactUpload {
  id: string;
  name: string;
  kind: string;
  mime: string;
  bytes: Uint8Array;
}

interface RawResponse {
  status: number;
  body: unknown;
}

const ARTIFACT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/;

function clampWait(waitMs: number): number {
  return Math.min(30_000, Math.max(1_000, Math.round(waitMs)));
}

function assertProtocolVersion(protocolVersion: number, serverVersion: string): void {
  if (protocolVersion === PROTOCOL_VERSION) return;
  throw new BridgeError(
    "PROTOCOL_MISMATCH",
    `This plugin speaks FigBridge protocol ${PROTOCOL_VERSION}, but the server speaks protocol ${protocolVersion}. Update FigBridge so both sides match.`,
    {
      details: {
        pluginProtocolVersion: PROTOCOL_VERSION,
        serverProtocolVersion: protocolVersion,
        serverVersion,
      },
      retryable: false,
    },
  );
}

function toBridgeError(payload: BridgeErrorPayload): BridgeError {
  const details: Record<string, unknown> = { ...(payload.details ?? {}) };
  if (payload.requestId !== undefined) details.requestId = payload.requestId;
  return new BridgeError(payload.code, payload.message, {
    details,
    retryable: payload.retryable ?? false,
  });
}

function statusToError(status: number, statusText: string): BridgeError {
  if (status === 401 || status === 403) {
    return new BridgeError("UNAUTHORIZED", "The FigBridge server rejected this session.", {
      retryable: false,
      details: { status },
    });
  }
  if (status === 404) {
    return new BridgeError("NOT_FOUND", "The FigBridge endpoint was not found.", {
      retryable: false,
      details: { status },
    });
  }
  if (status === 429) {
    return new BridgeError("RATE_LIMITED", "The FigBridge server is rate limiting requests.", {
      retryable: true,
      details: { status },
    });
  }
  if (status >= 500) {
    return new BridgeError(
      "SERVER_UNAVAILABLE",
      "The FigBridge server failed to process the request.",
      {
        retryable: true,
        details: { status },
      },
    );
  }
  return new BridgeError(
    "BAD_REQUEST",
    `Unexpected response from the FigBridge server (${status} ${statusText}).`,
    {
      retryable: false,
      details: { status },
    },
  );
}

export class BridgeApi {
  readonly serverUrl: string;
  private readonly fetchImpl: RawFetch;

  constructor(serverUrl: string, options: BridgeApiOptions = {}) {
    this.serverUrl = normalizeServerUrl(serverUrl);
    this.fetchImpl = options.fetchImpl ?? resolveFetch();
  }

  private url(path: string): string {
    return `${this.serverUrl}${path}`;
  }

  private async request(
    label: string,
    path: string,
    init: { method: "GET" | "POST"; headers?: Record<string, string>; body?: string | Uint8Array },
    options: RequestOptions,
  ): Promise<RawResponse> {
    const abort = createAbortHandle();
    const externalSignal = options.signal;
    let rejectAborted: ((reason?: unknown) => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      rejectAborted = reject;
    });
    const abortNow = (): void => {
      abort.abort();
      rejectAborted?.(new CancelledError());
    };
    const onExternalAbort = (): void => abortNow();

    if (externalSignal !== undefined) {
      if (externalSignal.aborted) throw new CancelledError();
      externalSignal.addEventListener("abort", onExternalAbort);
    }

    const timeoutMs =
      options.timeoutMs ??
      (label === "poll"
        ? POLL_REQUEST_TIMEOUT_MS
        : label === "upload"
          ? UPLOAD_REQUEST_TIMEOUT_MS
          : RESULT_REQUEST_TIMEOUT_MS);

    const operation = (async (): Promise<RawResponse> => {
      // Figma's plugin sandbox fetch validates RequestInit strictly and does not
      // accept `signal`. Timeouts/cancellation are enforced around the promise
      // instead; a late response is ignored by the race below.
      const response = await this.fetchImpl(this.url(path), {
        method: init.method,
        headers: init.headers,
        body: init.body,
      });
      const text = await response.text();
      return { status: response.status, body: text };
    })();

    let result: RawResponse;
    try {
      result = await withTimeout(Promise.race([operation, aborted]), timeoutMs, abortNow, label);
    } catch (error) {
      if (isCancelledError(error)) throw error;
      if (externalSignal?.aborted === true || isAbortError(error)) {
        throw new CancelledError();
      }
      if (error instanceof BridgeError) throw error;
      throw new BridgeError(
        "SERVER_UNAVAILABLE",
        `Cannot reach the FigBridge server at ${this.serverUrl}. Start it with \`figbridge start\`.`,
        {
          retryable: true,
          details: { stage: label, reason: errorMessage(error) },
          cause: error,
        },
      );
    } finally {
      if (externalSignal !== undefined) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }

    if (result.status === 204) return result;

    const text = typeof result.body === "string" ? result.body : "";
    if (result.status >= 200 && result.status < 300) {
      if (text.trim().length === 0) return { status: result.status, body: null };
      try {
        return { status: result.status, body: JSON.parse(text) as unknown };
      } catch (error) {
        throw new BridgeError("INTERNAL", "The FigBridge server returned invalid JSON.", {
          retryable: true,
          details: { stage: label, status: result.status },
          cause: error,
        });
      }
    }

    let envelope: unknown;
    try {
      envelope = text.length > 0 ? (JSON.parse(text) as unknown) : null;
    } catch {
      envelope = null;
    }
    const parsed = ErrorEnvelopeSchema.safeParse(envelope);
    if (parsed.success) throw toBridgeError(parsed.data.error);
    throw statusToError(result.status, "response");
  }

  async pair(request: PairRequest, options: RequestOptions = {}): Promise<PairResponse> {
    const response = await this.request(
      "pair",
      "/v1/plugin/pair",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      },
      { ...options, timeoutMs: options.timeoutMs ?? CONNECT_REQUEST_TIMEOUT_MS },
    );
    const parsed = PairResponseSchema.safeParse(response.body);
    if (!parsed.success) {
      throw new BridgeError(
        "VALIDATION_FAILED",
        "The FigBridge server returned an invalid pair response.",
        {
          retryable: false,
          details: { stage: "pair" },
        },
      );
    }
    assertProtocolVersion(parsed.data.protocolVersion, parsed.data.serverVersion);
    return parsed.data;
  }

  async connect(request: ConnectRequest, options: RequestOptions = {}): Promise<ConnectResponse> {
    const response = await this.request(
      "connect",
      "/v1/plugin/connect",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      },
      { ...options, timeoutMs: options.timeoutMs ?? CONNECT_REQUEST_TIMEOUT_MS },
    );
    const parsed = ConnectResponseSchema.safeParse(response.body);
    if (!parsed.success) {
      throw new BridgeError(
        "VALIDATION_FAILED",
        "The FigBridge server returned an invalid connect response.",
        {
          retryable: false,
          details: { stage: "connect" },
        },
      );
    }
    assertProtocolVersion(parsed.data.protocolVersion, parsed.data.serverVersion);
    return parsed.data;
  }

  async pollJobs(
    sessionToken: string,
    waitMs = POLL_WAIT_MS,
    options: RequestOptions = {},
  ): Promise<Job | null> {
    const response = await this.request(
      "poll",
      `/v1/plugin/jobs?waitMs=${clampWait(waitMs)}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${sessionToken}` },
      },
      options,
    );
    if (response.status === 204 || response.body === null) return null;
    if (response.status !== 200) {
      throw new BridgeError("INTERNAL", "Unexpected poll response from the FigBridge server.", {
        retryable: true,
        details: { status: response.status },
      });
    }
    const parsed = JobSchema.safeParse(response.body);
    if (!parsed.success) {
      throw new BridgeError(
        "VALIDATION_FAILED",
        "The FigBridge server sent a job that is not valid protocol v1.",
        {
          retryable: false,
          details: { stage: "poll" },
        },
      );
    }
    return parsed.data;
  }

  async heartbeat(
    sessionToken: string,
    sessionId: string,
    options: RequestOptions = {},
  ): Promise<void> {
    const response = await this.request(
      "heartbeat",
      "/v1/plugin/heartbeat",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({ sessionId }),
      },
      { ...options, timeoutMs: options.timeoutMs ?? HEARTBEAT_REQUEST_TIMEOUT_MS },
    );
    const parsed = HeartbeatResponseSchema.safeParse(response.body);
    if (!parsed.success) {
      throw new BridgeError(
        "VALIDATION_FAILED",
        "The FigBridge server returned an invalid heartbeat response.",
        {
          retryable: false,
          details: { stage: "heartbeat" },
        },
      );
    }
  }

  async uploadArtifact(
    sessionToken: string,
    jobId: string,
    artifact: ArtifactUpload,
    options: RequestOptions = {},
  ): Promise<void> {
    if (!ARTIFACT_ID_PATTERN.test(artifact.id)) {
      throw new BridgeError("BAD_REQUEST", "Generated artifact id is not valid.", {
        details: { artifactId: artifact.id },
      });
    }
    await this.request(
      "upload",
      `/v1/plugin/jobs/${jobId}/artifacts/${artifact.id}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-FigBridge-Artifact-Name": artifact.name,
          "X-FigBridge-Artifact-Kind": artifact.kind,
          "X-FigBridge-Artifact-Mime": artifact.mime,
          Authorization: `Bearer ${sessionToken}`,
        },
        body: artifact.bytes,
      },
      { ...options, timeoutMs: options.timeoutMs ?? UPLOAD_REQUEST_TIMEOUT_MS },
    );
  }

  async postResult(
    sessionToken: string,
    result: JobResultMessage,
    options: RequestOptions = {},
  ): Promise<void> {
    await this.request(
      "result",
      `/v1/plugin/jobs/${result.jobId}/result`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify(result),
      },
      { ...options, timeoutMs: options.timeoutMs ?? RESULT_REQUEST_TIMEOUT_MS },
    );
  }
}
