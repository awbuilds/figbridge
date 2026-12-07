import {
  BridgeError,
  CreateExportRequestSchema,
  ERROR_CODES,
  USER_AGENT,
  type CacheStatus,
  type ComponentsPayload,
  type CreateExportRequest,
  type DocumentInventory,
  type ErrorCode,
  type ExportSession,
  type FigmaDocumentInfo,
  type PageRef,
  type PageScreensPayload,
  type PrototypePayload,
  type ServerStatus,
  type SessionInfo,
  type SelectionPayload,
  type StylesPayload,
  type VariablesPayload,
  type NodeSummary,
  type NodeChildrenPayload,
} from "@figbridge/shared";
import { CliBridgeError } from "../errors.js";
import { streamResponseToFile, type DownloadResult } from "./download.js";
import {
  isRecord,
  normalizeCacheStatus,
  normalizeComponents,
  normalizeDocument,
  normalizeExportSession,
  normalizeHealth,
  normalizeInventory,
  normalizeNode,
  normalizeNodeChildren,
  normalizeNodeDesign,
  normalizePageScreens,
  normalizePages,
  normalizePairingCode,
  normalizePrototype,
  normalizeSearch,
  normalizeSelection,
  normalizeServerStatus,
  normalizeSessions,
  normalizeStyles,
  normalizeVariables,
  normalizeDevices,
  type DeviceInfo,
  type HealthInfo,
  type NodeDesignResult,
  type PairingCodeInfo,
  type SearchMatch,
} from "./shapes.js";

type QueryValue = string | number | boolean | undefined;

export interface ApiClientConfig {
  baseUrl: string;
  token?: string;
  timeoutMs?: number;
  sessionId?: string;
  userAgent?: string;
}

interface RequestOptions {
  method?: "GET" | "POST" | "DELETE" | "PUT";
  query?: Record<string, QueryValue>;
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  requiresAuth?: boolean;
}

interface JsonResult<T> {
  data: T;
  meta?: Record<string, unknown>;
}

const ERROR_CODE_SET: ReadonlySet<string> = new Set(ERROR_CODES);

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && ERROR_CODE_SET.has(value);
}

function payloadToError(payload: unknown, fallbackMessage: string, status: number): CliBridgeError {
  if (isRecord(payload)) {
    const nested = isRecord(payload.error) ? payload.error : payload;
    const code = isErrorCode(nested.code) ? nested.code : undefined;
    const message =
      typeof nested.message === "string" && nested.message.length > 0
        ? nested.message
        : fallbackMessage;
    if (code !== undefined) {
      return new CliBridgeError(code, message, {
        details: isRecord(nested.details) ? nested.details : undefined,
        ...(typeof nested.requestId === "string" ? { requestId: nested.requestId } : {}),
        ...(typeof nested.retryable === "boolean" ? { retryable: nested.retryable } : {}),
      });
    }
  }
  const code: ErrorCode =
    status === 401
      ? "UNAUTHORIZED"
      : status === 403
        ? "FORBIDDEN"
        : status === 404
          ? "NOT_FOUND"
          : status === 413
            ? "BODY_TOO_LARGE"
            : status === 429
              ? "RATE_LIMITED"
              : status === 503
                ? "SERVER_UNAVAILABLE"
                : "INTERNAL";
  return new CliBridgeError(code, fallbackMessage, { details: { status } });
}

function buildQuery(url: URL, query: Record<string, QueryValue> | undefined): URL {
  if (query === undefined) return url;
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    url.searchParams.set(key, typeof value === "boolean" ? (value ? "1" : "0") : String(value));
  }
  return url;
}

export class ApiClient {
  readonly baseUrl: string;
  private readonly token?: string;
  private readonly timeoutMs: number;
  private readonly sessionId?: string;
  private readonly userAgent: string;

  constructor(config: ApiClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    if (config.token !== undefined) this.token = config.token;
    this.timeoutMs = config.timeoutMs ?? 30_000;
    if (config.sessionId !== undefined) this.sessionId = config.sessionId;
    this.userAgent = config.userAgent ?? USER_AGENT;
  }

  private requireToken(): string {
    if (this.token === undefined || this.token.length === 0) {
      throw new CliBridgeError(
        "UNAUTHORIZED",
        "No CLI token found. Start the bridge once to create ~/.figbridge/state/cli-token.",
      );
    }
    return this.token;
  }

  private async fetchResponse(pathname: string, options: RequestOptions): Promise<Response> {
    const method = options.method ?? "GET";
    const url = new URL(`${this.baseUrl}${pathname}`);
    const query: Record<string, QueryValue> = { ...(options.query ?? {}) };
    if (this.sessionId !== undefined && query.session === undefined) {
      query.session = this.sessionId;
    }
    buildQuery(url, query);
    const headers: Record<string, string> = {
      accept: "application/json, application/octet-stream;q=0.9",
      "user-agent": this.userAgent,
    };
    if (options.requiresAuth !== false) {
      headers.authorization = `Bearer ${this.requireToken()}`;
    }
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
    }

    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = (): void => controller.abort();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const idempotent = method === "GET" || method === "DELETE";
      for (let attempt = 0; ; attempt += 1) {
        const response = await fetch(url, {
          method,
          headers,
          ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
          signal: controller.signal,
          redirect: "error",
        });
        if (response.status !== 429 || !idempotent || attempt >= 4) return response;
        const retryAfter = Number(response.headers.get("retry-after"));
        const delayMs =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1_000, 15_000)
            : Math.min(1_000 * 2 ** attempt, 8_000);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    } catch (error) {
      if (options.signal?.aborted === true) {
        throw new CliBridgeError("JOB_CANCELLED", "Request cancelled.");
      }
      if (timedOut) {
        throw new CliBridgeError(
          "JOB_TIMEOUT",
          `The FigBridge server did not respond within ${timeoutMs} ms.`,
          { details: { server: this.baseUrl, timeoutMs } },
        );
      }
      const cause = error instanceof Error ? error.message : String(error);
      throw new CliBridgeError(
        "SERVER_UNAVAILABLE",
        `Cannot reach the FigBridge server at ${this.baseUrl}.`,
        { details: { server: this.baseUrl }, cause },
      );
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    }
  }

  private async requestJson<T>(
    pathname: string,
    options: RequestOptions = {},
  ): Promise<JsonResult<T>> {
    const response = await this.fetchResponse(pathname, options);
    const raw = await response.text();
    let parsed: unknown;
    if (raw.trim().length > 0) {
      try {
        parsed = JSON.parse(raw) as unknown;
      } catch {
        if (!response.ok) {
          throw payloadToError(
            undefined,
            `Server returned HTTP ${response.status}.`,
            response.status,
          );
        }
        throw new CliBridgeError("INTERNAL", "The FigBridge server returned a non-JSON response.", {
          details: { path: pathname, status: response.status },
        });
      }
    }

    if (!response.ok) {
      throw payloadToError(
        parsed,
        `Server returned HTTP ${response.status} for ${options.method ?? "GET"} ${pathname}.`,
        response.status,
      );
    }
    if (isRecord(parsed) && parsed.ok === false) {
      throw payloadToError(parsed, `Request to ${pathname} failed.`, response.status);
    }
    if (isRecord(parsed) && parsed.ok === true) {
      return {
        data: parsed.data as T,
        ...(isRecord(parsed.meta) ? { meta: parsed.meta } : {}),
      };
    }
    return { data: parsed as T };
  }

  private async requestData<T>(pathname: string, options: RequestOptions = {}): Promise<T> {
    return (await this.requestJson<T>(pathname, options)).data;
  }

  private async fetchBinary(
    pathname: string,
    target: string,
    options: RequestOptions & { expectedSha256?: string; maxBytes?: number } = {},
  ): Promise<DownloadResult> {
    const response = await this.fetchResponse(pathname, {
      ...options,
      query: { ...(options.query ?? {}) },
    });
    if (!response.ok) {
      const raw = await response.text();
      let parsed: unknown;
      try {
        parsed = raw.trim().length > 0 ? (JSON.parse(raw) as unknown) : undefined;
      } catch {
        parsed = undefined;
      }
      throw payloadToError(
        parsed,
        `Server returned HTTP ${response.status} for ${pathname}.`,
        response.status,
      );
    }
    return streamResponseToFile(response, target, {
      ...(options.expectedSha256 === undefined ? {} : { expectedSha256: options.expectedSha256 }),
      ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
      mode: 0o644,
    });
  }

  async health(options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<HealthInfo> {
    const result = await this.requestJson<unknown>("/health", {
      requiresAuth: false,
      timeoutMs: options.timeoutMs ?? 1_500,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    return normalizeHealth(result.data);
  }

  async status(): Promise<ServerStatus> {
    return normalizeServerStatus(await this.requestData<unknown>("/v1/status"));
  }

  async shutdown(): Promise<void> {
    await this.requestJson<unknown>("/v1/shutdown", { method: "POST" });
  }

  async createPairingCode(label?: string): Promise<PairingCodeInfo> {
    const data = await this.requestData<unknown>("/v1/pairing-codes", {
      method: "POST",
      body: label === undefined ? {} : { label },
    });
    return normalizePairingCode(data);
  }

  async listSessions(): Promise<SessionInfo[]> {
    return normalizeSessions(await this.requestData<unknown>("/v1/sessions"));
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.requestJson<unknown>(`/v1/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    });
  }

  async listDevices(): Promise<DeviceInfo[]> {
    return normalizeDevices(await this.requestData<unknown>("/v1/devices"));
  }

  async revokeAllDevices(): Promise<unknown> {
    return this.requestData<unknown>("/v1/devices", { method: "DELETE" });
  }

  async getDocument(): Promise<FigmaDocumentInfo> {
    return normalizeDocument(await this.requestData<unknown>("/v1/document"));
  }

  async getPages(): Promise<PageRef[]> {
    return normalizePages(await this.requestData<unknown>("/v1/pages"));
  }

  async getPageScreens(pageId: string): Promise<PageScreensPayload> {
    return normalizePageScreens(
      await this.requestData<unknown>(`/v1/pages/${encodeURIComponent(pageId)}/screens`),
    );
  }

  async getSelection(): Promise<SelectionPayload> {
    return normalizeSelection(await this.requestData<unknown>("/v1/selection"));
  }

  async getNode(nodeId: string): Promise<NodeSummary> {
    return normalizeNode(
      await this.requestData<unknown>(`/v1/nodes/${encodeURIComponent(nodeId)}`),
    );
  }

  async getNodeChildren(nodeId: string, depth?: number): Promise<NodeChildrenPayload> {
    return normalizeNodeChildren(
      await this.requestData<unknown>(`/v1/nodes/${encodeURIComponent(nodeId)}/children`, {
        query: { depth },
      }),
    );
  }

  async getNodeDesign(nodeId: string): Promise<NodeDesignResult> {
    return normalizeNodeDesign(
      await this.requestData<unknown>(`/v1/nodes/${encodeURIComponent(nodeId)}/design`),
    );
  }

  async downloadNodeBinary(
    nodeId: string,
    format: "png" | "svg" | "jpg" | "pdf",
    target: string,
    options: {
      scale?: number;
      quality?: number;
      outlineText?: boolean;
      session?: string;
      expectedSha256?: string;
      signal?: AbortSignal;
    } = {},
  ): Promise<DownloadResult> {
    const query: Record<string, QueryValue> = {};
    if (format === "png" || format === "jpg") {
      if (options.scale !== undefined) query.scale = options.scale;
    }
    if (format === "jpg" && options.quality !== undefined) query.quality = options.quality;
    if (format === "svg" && options.outlineText === true) query.outlineText = 1;
    if (options.session !== undefined) query.session = options.session;
    return this.fetchBinary(`/v1/nodes/${encodeURIComponent(nodeId)}/${format}`, target, {
      query,
      ...(options.expectedSha256 === undefined ? {} : { expectedSha256: options.expectedSha256 }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  }

  async getVariables(): Promise<VariablesPayload> {
    return normalizeVariables(await this.requestData<unknown>("/v1/variables"));
  }

  async getStyles(): Promise<StylesPayload> {
    return normalizeStyles(await this.requestData<unknown>("/v1/styles"));
  }

  async getComponents(pageId?: string): Promise<ComponentsPayload> {
    return normalizeComponents(
      await this.requestData<unknown>("/v1/components", { query: { pageId } }),
    );
  }

  async getPrototype(pageId?: string): Promise<PrototypePayload> {
    return normalizePrototype(
      await this.requestData<unknown>("/v1/prototype", { query: { pageId } }),
    );
  }

  async getInventory(): Promise<DocumentInventory> {
    return normalizeInventory(await this.requestData<unknown>("/v1/inventory"));
  }

  async refreshInventory(pageIds?: string[]): Promise<DocumentInventory> {
    return normalizeInventory(
      await this.requestData<unknown>("/v1/inventory/refresh", {
        method: "POST",
        body: pageIds === undefined ? {} : { pageIds },
        timeoutMs: Math.max(this.timeoutMs, 120_000),
      }),
    );
  }

  async search(query: string, limit?: number): Promise<SearchMatch[]> {
    return normalizeSearch(
      await this.requestData<unknown>("/v1/search", { query: { q: query, limit } }),
    );
  }

  async createExport(request: CreateExportRequest): Promise<ExportSession> {
    const parsed = CreateExportRequestSchema.safeParse(request);
    if (!parsed.success) {
      throw new BridgeError("VALIDATION_FAILED", "The export request is invalid.", {
        details: {
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
      });
    }
    return normalizeExportSession(
      await this.requestData<unknown>("/v1/exports", { method: "POST", body: parsed.data }),
    );
  }

  async getExport(exportId: string): Promise<ExportSession> {
    return normalizeExportSession(
      await this.requestData<unknown>(`/v1/exports/${encodeURIComponent(exportId)}`),
    );
  }

  async cancelExport(exportId: string): Promise<ExportSession> {
    return normalizeExportSession(
      await this.requestData<unknown>(`/v1/exports/${encodeURIComponent(exportId)}/cancel`, {
        method: "POST",
      }),
    );
  }

  async downloadExportArtifact(
    exportId: string,
    artifactId: string,
    target: string,
    expectedSha256?: string,
    signal?: AbortSignal,
  ): Promise<DownloadResult> {
    return this.fetchBinary(
      `/v1/exports/${encodeURIComponent(exportId)}/artifacts/${encodeURIComponent(artifactId)}`,
      target,
      {
        ...(expectedSha256 === undefined ? {} : { expectedSha256 }),
        ...(signal === undefined ? {} : { signal }),
      },
    );
  }

  async getCacheStatus(): Promise<CacheStatus> {
    return normalizeCacheStatus(await this.requestData<unknown>("/v1/cache/status"));
  }

  async clearCache(body: {
    documentId?: string;
    all?: boolean;
    olderThanDays?: number;
  }): Promise<unknown> {
    return this.requestData<unknown>("/v1/cache/clear", { method: "POST", body });
  }
}
