/**
 * Connection state machine for the plugin.
 *
 * Responsibilities: pairing, authenticated connect, long polling with bounded
 * backoff, session refresh, heartbeats, job execution and UI state. The session
 * token lives in this object only and is never persisted or logged.
 */

import { BridgeError, PROTOCOL_VERSION, VERSION, toBridgeErrorPayload } from "@figbridge/shared";
import type { Job, JobResultMessage, ServerLimits } from "@figbridge/shared";
import { normalizeServerUrl } from "../util/url";
import { buildDocumentDescriptor } from "../extract/document";
import { cancelledResult, errorResult, runJob } from "../jobs";
import type { JobContext } from "../jobs/types";
import { BridgeApi } from "../http/client";
import { createAbortHandle, isCancelledError, type AbortHandle } from "../http/fetch";
import {
  CONNECTION_STATUSES,
  UiStateSchema,
  parseUiMessage,
  type ActiveJob,
  type ConnectionStatus,
  type LastRequest,
  type UiState,
} from "../protocol/ui";
import { sleep } from "../util/sleep";
import { computeBackoffDelay } from "../util/backoff";
import { logError } from "../log";
import {
  CONNECT_REQUEST_TIMEOUT_MS,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_STALE_AFTER_MS,
  MAX_SELECTION_NAMES,
  POLL_WAIT_MS,
} from "../constants";
import type { PluginEnv } from "../env";
import type { StoredDevice } from "../protocol/schemas";
import type { DeviceStore } from "../session/storage";

interface LiveSession {
  sessionId: string;
  sessionToken: string;
  limits: ServerLimits;
  serverVersion: string;
  serverProtocolVersion: number;
}

export interface BridgeControllerOptions {
  env: PluginEnv;
  store: DeviceStore;
  apiFactory: (serverUrl: string) => BridgeApi;
  onState: (state: UiState) => void;
  onDiagnostics?: (text: string) => void;
  now?: () => Date;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
  defaultServerUrl?: string;
}

const PAIR_HINT = "Run `figbridge connect` in a terminal, then enter the pairing code shown there.";
const START_HINT =
  "Start the local bridge with `figbridge start`, then create a pairing code with `figbridge connect`.";

function isKnownStatus(value: string): value is ConnectionStatus {
  return (CONNECTION_STATUSES as readonly string[]).includes(value);
}

function isBridgeCode(error: unknown, codes: readonly string[]): boolean {
  return error instanceof BridgeError && codes.includes(error.code);
}

function describeJob(job: Job): string {
  switch (job.type) {
    case "document.info":
      return "Read document info";
    case "pages.list":
      return "List pages";
    case "page.screens":
      return `Scan page ${job.pageId}`;
    case "selection.get":
      return "Read selection";
    case "node.get":
      return `Read node ${job.nodeId}`;
    case "node.children":
      return `Read children of ${job.nodeId}`;
    case "node.design":
      return `Extract design ${job.nodeId}`;
    case "node.export":
      return `Export ${job.format.toUpperCase()} ${job.nodeId}`;
    case "node.assets":
      return `Collect ${job.strategy} assets ${job.nodeId}`;
    case "variables.list":
      return "List variables";
    case "styles.list":
      return "List styles";
    case "components.list":
      return job.pageId === undefined ? "List components" : `List components on ${job.pageId}`;
    case "prototype.list":
      return job.pageId === undefined ? "List prototype flows" : `List prototype on ${job.pageId}`;
    default:
      return "Job";
  }
}

export class BridgeController {
  private readonly env: PluginEnv;
  private readonly store: DeviceStore;
  private readonly apiFactory: (serverUrl: string) => BridgeApi;
  private readonly onState: (state: UiState) => void;
  private readonly onDiagnostics?: (text: string) => void;
  private readonly now: () => Date;
  private readonly random: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly defaultServerUrl: string;

  private serverUrl: string;
  private device: StoredDevice | undefined;
  private session: LiveSession | undefined;

  private status: ConnectionStatus = "starting";
  private hint: string | undefined;
  private errorMessage: string | undefined;
  private protocolMessage: string | undefined;

  private progress = { completed: 0, failed: 0, cancelled: 0 };
  private lastRequest: LastRequest | undefined;
  private activeJob: ActiveJob | undefined;

  private loopId = 0;
  private loopAbort: AbortHandle | undefined;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private heartbeatInFlight = false;
  private lastPollSuccessAt = 0;
  private reconnectAttempt = 0;
  private stopped = false;
  private fatalStop = false;

  private jobAbort: AbortHandle | undefined;
  private cancelRequested = false;

  private emitTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: BridgeControllerOptions) {
    this.env = options.env;
    this.store = options.store;
    this.apiFactory = options.apiFactory;
    this.onState = options.onState;
    this.onDiagnostics = options.onDiagnostics;
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
    this.sleep = options.sleep ?? sleep;
    this.defaultServerUrl = options.defaultServerUrl ?? "http://localhost:3846";
    this.serverUrl = this.defaultServerUrl;
  }

  // ---------------------------------------------------------------- lifecycle

  async start(): Promise<void> {
    this.publish();
    const stored = await this.store.read();
    if (stored === undefined) {
      this.device = undefined;
      this.serverUrl = this.defaultServerUrl;
      this.setStatus("pairing_required", PAIR_HINT);
      this.publish();
      return;
    }
    let storedUrl: string;
    try {
      storedUrl = normalizeServerUrl(stored.serverUrl);
    } catch (error) {
      await this.store.clear();
      this.device = undefined;
      this.serverUrl = this.defaultServerUrl;
      this.recordError(error);
      this.setStatus(
        "pairing_required",
        "The saved server address was not a loopback URL. Pair again.",
      );
      this.publish();
      return;
    }

    this.device = { ...stored, serverUrl: storedUrl };
    this.serverUrl = storedUrl;
    this.beginLoop();
  }

  stop(): void {
    this.stopped = true;
    this.jobAbort?.abort();
    this.stopLoop();
    if (this.emitTimer !== undefined) {
      clearTimeout(this.emitTimer);
      this.emitTimer = undefined;
    }
  }

  // -------------------------------------------------------------- UI actions

  async handleUiMessage(raw: unknown): Promise<void> {
    const message = parseUiMessage(raw);
    if (message === null) {
      logError("ui message", "Rejected a malformed message from the plugin UI.");
      return;
    }

    try {
      switch (message.type) {
        case "pair":
          await this.pair(message.serverUrl, message.code, message.deviceName);
          break;
        case "connect":
        case "retry":
          this.retry();
          break;
        case "disconnect":
          await this.disconnect("disconnect");
          break;
        case "forget":
          await this.disconnect("forget");
          break;
        case "cancel":
          this.cancelCurrentJob();
          break;
        case "copyDiagnostics":
          this.onDiagnostics?.(this.buildDiagnostics());
          break;
        default:
          break;
      }
    } catch (error) {
      logError("ui action", error);
      this.recordError(error);
      this.publish();
    }
  }

  async pair(serverUrlInput: string, code: string, deviceName?: string): Promise<void> {
    let serverUrl: string;
    try {
      serverUrl = normalizeServerUrl(serverUrlInput);
    } catch (error) {
      this.recordError(error);
      this.setStatus("pairing_required", "Enter a loopback URL such as http://localhost:3846.");
      this.publish();
      return;
    }

    this.stopLoop();
    this.session = undefined;
    this.fatalStop = false;
    this.serverUrl = serverUrl;
    this.errorMessage = undefined;
    this.protocolMessage = undefined;
    this.setStatus("connecting", "Pairing with the local bridge…");
    this.publish();

    try {
      const api = this.apiFactory(serverUrl);
      const descriptor = buildDocumentDescriptor(this.env);
      const response = await api.pair(
        {
          code: code.trim(),
          protocolVersion: PROTOCOL_VERSION,
          pluginVersion: VERSION,
          deviceName: deviceName ?? "Figma Desktop",
          document: descriptor,
        },
        { timeoutMs: CONNECT_REQUEST_TIMEOUT_MS },
      );

      this.session = {
        sessionId: response.session.sessionId,
        sessionToken: response.session.sessionToken,
        limits: response.limits,
        serverVersion: response.serverVersion,
        serverProtocolVersion: response.protocolVersion,
      };
      this.device = {
        serverUrl,
        deviceToken: response.deviceToken,
        deviceId: response.deviceId,
        pairedAt: this.now().toISOString(),
        pluginVersion: VERSION,
      };
      await this.store.write(this.device);

      this.setStatus("online");
      this.hint = undefined;
      this.errorMessage = undefined;
      this.reconnectAttempt = 0;
      this.lastPollSuccessAt = Date.now();
      this.publish();
      this.beginLoop();
    } catch (error) {
      if (isBridgeCode(error, ["PROTOCOL_MISMATCH"])) {
        this.protocolMessage = error instanceof Error ? error.message : undefined;
        this.setStatus("protocol_mismatch");
        this.recordError(error);
        this.publish();
        return;
      }

      this.recordError(error);
      this.setStatus("pairing_required", this.pairingHintFor(error));
      this.publish();
    }
  }

  async disconnect(kind: "disconnect" | "forget"): Promise<void> {
    this.cancelRequested = true;
    this.jobAbort?.abort();
    this.stopLoop();
    this.session = undefined;
    this.device = undefined;
    this.activeJob = undefined;
    this.protocolMessage = undefined;
    this.errorMessage = undefined;
    await this.store.clear();
    this.setStatus(
      "pairing_required",
      kind === "forget"
        ? "This device was forgotten locally. Run `figbridge connect` to pair again."
        : "Disconnected. Run `figbridge connect` to pair again.",
    );
    this.publish();
  }

  retry(): void {
    this.protocolMessage = undefined;
    this.errorMessage = undefined;
    if (this.device === undefined) {
      this.setStatus("pairing_required", PAIR_HINT);
      this.publish();
      return;
    }
    this.fatalStop = false;
    this.setStatus("connecting", "Connecting to the local bridge…");
    this.publish();
    this.beginLoop();
  }

  cancelCurrentJob(): void {
    const active = this.activeJob;
    if (active === undefined) return;
    this.cancelRequested = true;
    this.jobAbort?.abort();
    this.lastRequest = {
      at: this.now().toISOString(),
      label: `Cancel requested · ${active.label}`,
      ok: false,
      jobType: active.type,
      nodeId: active.nodeId,
      message: "Waiting for the running Figma operation to stop.",
    };
    this.publish();
  }

  /** Called on selectionchange/currentpagechange; cheap state refresh only. */
  handleSurfaceChange(): void {
    this.publish();
  }

  /** Re-send the current UI state (used after the iframe finishes loading). */
  refreshState(): void {
    this.publish();
  }

  // ------------------------------------------------------------------ looping

  private beginLoop(): void {
    if (this.stopped) return;
    this.stopLoop();
    this.loopId += 1;
    const id = this.loopId;
    this.reconnectAttempt = 0;
    this.startHeartbeat();
    void this.runLoop(id).catch((error: unknown) => {
      logError("connection loop", error);
    });
  }

  private stopLoop(): void {
    this.loopId += 1;
    this.loopAbort?.abort();
    this.loopAbort = undefined;
    this.stopHeartbeat();
  }

  private async runLoop(id: number): Promise<void> {
    const loopAbort = createAbortHandle();
    this.loopAbort = loopAbort;
    let attempt = 0;

    while (!this.stopped && !this.fatalStop && this.loopId === id) {
      if (this.session === undefined) {
        const connected = await this.tryConnect(id, loopAbort);
        if (!connected) {
          if (this.stopped || this.fatalStop || this.loopId !== id) return;
          if (this.device === undefined) return;
          attempt += 1;
          this.reconnectAttempt = attempt;
          this.setStatus(attempt === 1 ? "reconnecting" : "server_unreachable", START_HINT);
          this.publish();
          await this.sleep(this.backoffDelay(attempt));
          continue;
        }
        attempt = 0;
        this.reconnectAttempt = 0;
        this.lastPollSuccessAt = Date.now();
      }

      const session = this.session;
      if (session === undefined) continue;

      try {
        const job = await this.apiFactory(this.serverUrl).pollJobs(
          session.sessionToken,
          POLL_WAIT_MS,
          { signal: loopAbort.signal },
        );
        this.lastPollSuccessAt = Date.now();
        if (attempt > 0) {
          attempt = 0;
          this.reconnectAttempt = 0;
          this.hint = undefined;
          this.setStatus("online");
          this.publish();
        }
        if (job !== null) {
          await this.handleJob(job);
        }
      } catch (error) {
        if (this.stopped || this.fatalStop || this.loopId !== id) return;
        if (isCancelledError(error)) continue;

        if (isBridgeCode(error, ["UNAUTHORIZED", "SESSION_REVOKED"])) {
          this.session = undefined;
          this.setStatus(
            "reconnecting",
            "The FigBridge session ended; reconnecting with the saved device…",
          );
          this.publish();
          continue;
        }

        if (isBridgeCode(error, ["PROTOCOL_MISMATCH"])) {
          this.handleProtocolMismatch(error);
          return;
        }

        attempt += 1;
        this.reconnectAttempt = attempt;
        this.recordError(error);
        this.setStatus(attempt === 1 ? "reconnecting" : "server_unreachable", START_HINT);
        this.publish();
        await this.sleep(this.backoffDelay(attempt));
      }
    }
  }

  private async tryConnect(id: number, loopAbort: AbortHandle): Promise<boolean> {
    const device = this.device;
    if (device === undefined) {
      this.setStatus("pairing_required", PAIR_HINT);
      this.publish();
      return false;
    }

    try {
      const serverUrl = normalizeServerUrl(device.serverUrl);
      const descriptor = buildDocumentDescriptor(this.env);
      const response = await this.apiFactory(serverUrl).connect(
        {
          deviceToken: device.deviceToken,
          protocolVersion: PROTOCOL_VERSION,
          pluginVersion: VERSION,
          document: descriptor,
        },
        { signal: loopAbort.signal, timeoutMs: 10_000 },
      );
      if (this.loopId !== id) return false;

      this.serverUrl = serverUrl;
      this.session = {
        sessionId: response.session.sessionId,
        sessionToken: response.session.sessionToken,
        limits: response.limits,
        serverVersion: response.serverVersion,
        serverProtocolVersion: response.protocolVersion,
      };
      this.setStatus("online");
      this.hint = undefined;
      this.errorMessage = undefined;
      this.publish();
      return true;
    } catch (error) {
      if (isCancelledError(error)) return false;
      if (isBridgeCode(error, ["PROTOCOL_MISMATCH"])) {
        this.handleProtocolMismatch(error);
        return false;
      }
      if (isBridgeCode(error, ["DEVICE_REVOKED", "UNAUTHORIZED", "FORBIDDEN"])) {
        await this.revokeDevice(
          "This device is no longer paired. Run `figbridge connect` to pair again.",
        );
        return false;
      }
      this.recordError(error);
      this.setStatus("server_unreachable", START_HINT);
      return false;
    }
  }

  private async revokeDevice(message: string): Promise<void> {
    this.session = undefined;
    this.device = undefined;
    this.fatalStop = true;
    await this.store.clear();
    this.setStatus("revoked", message);
    this.publish();
  }

  private handleProtocolMismatch(error: unknown): void {
    this.protocolMessage =
      error instanceof BridgeError
        ? error.message
        : "This plugin and the local bridge use different protocol versions.";
    this.setStatus("protocol_mismatch");
    this.recordError(error);
    this.fatalStop = true;
    this.publish();
  }

  // ---------------------------------------------------------------- heartbeat

  private startHeartbeat(): void {
    if (this.heartbeatTimer !== undefined) return;
    this.heartbeatTimer = setInterval(() => {
      void this.sendHeartbeatIfStale();
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== undefined) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
  }

  private async sendHeartbeatIfStale(): Promise<void> {
    const session = this.session;
    if (this.stopped || session === undefined || this.heartbeatInFlight) return;
    if (Date.now() - this.lastPollSuccessAt < HEARTBEAT_STALE_AFTER_MS) return;

    this.heartbeatInFlight = true;
    try {
      await this.apiFactory(this.serverUrl).heartbeat(session.sessionToken, session.sessionId, {
        signal: this.loopAbort?.signal,
      });
      this.lastPollSuccessAt = Date.now();
    } catch (error) {
      if (isCancelledError(error)) return;
      if (isBridgeCode(error, ["UNAUTHORIZED", "SESSION_REVOKED"])) {
        this.session = undefined;
        this.setStatus("reconnecting", "The FigBridge session ended; reconnecting…");
      } else {
        this.recordError(error);
      }
      this.publish();
    } finally {
      this.heartbeatInFlight = false;
    }
  }

  // ---------------------------------------------------------------------- jobs

  private async handleJob(job: Job): Promise<void> {
    const session = this.session;
    if (session === undefined) return;

    const jobAbort = createAbortHandle();
    this.jobAbort = jobAbort;
    this.cancelRequested = false;
    const nodeId = "nodeId" in job ? job.nodeId : undefined;
    this.activeJob = {
      jobId: job.id,
      type: job.type,
      nodeId,
      label: describeJob(job),
      startedAt: this.now().toISOString(),
    };
    this.publish();

    const context: JobContext = {
      job,
      env: this.env,
      api: this.apiFactory(this.serverUrl),
      sessionToken: session.sessionToken,
      signal: jobAbort.signal,
      isCancelled: () =>
        this.cancelRequested || this.stopped || (jobAbort.signal?.aborted ?? false),
      maxArtifactBytes: session.limits.maxArtifactBytes,
    };

    try {
      const outcome = await runJob(job, context);
      if (context.isCancelled()) {
        this.progress.cancelled += 1;
        this.lastRequest = {
          at: this.now().toISOString(),
          label: `Cancelled · ${describeJob(job)}`,
          ok: false,
          jobType: job.type,
          nodeId,
          message: "Cancelled by the user; no artifacts were uploaded.",
        };
        await this.postResult(session, cancelledResult(job.id));
      } else {
        const result: JobResultMessage = {
          jobId: job.id,
          status: "ok",
          payload: outcome.payload,
          artifacts: outcome.artifacts,
        };
        const posted = await this.postResult(session, result);
        if (posted) {
          this.progress.completed += 1;
          this.lastRequest = {
            at: this.now().toISOString(),
            label: `Completed · ${describeJob(job)}`,
            ok: true,
            jobType: job.type,
            nodeId,
            message:
              outcome.artifacts.length > 0
                ? `${outcome.artifacts.length} artifact(s) uploaded.`
                : undefined,
          };
        } else {
          this.progress.failed += 1;
          this.lastRequest = {
            at: this.now().toISOString(),
            label: `Result not delivered · ${describeJob(job)}`,
            ok: false,
            jobType: job.type,
            nodeId,
            message: "The job finished but its result could not be delivered to the bridge.",
          };
        }
      }
    } catch (error) {
      if (isCancelledError(error) || context.isCancelled()) {
        this.progress.cancelled += 1;
        this.lastRequest = {
          at: this.now().toISOString(),
          label: `Cancelled · ${describeJob(job)}`,
          ok: false,
          jobType: job.type,
          nodeId,
          message: "Cancelled by the user.",
        };
        await this.postResult(session, cancelledResult(job.id));
      } else {
        const payload = toBridgeErrorPayload(error);
        this.progress.failed += 1;
        this.lastRequest = {
          at: this.now().toISOString(),
          label: `Failed · ${describeJob(job)}`,
          ok: false,
          jobType: job.type,
          nodeId,
          message: `${payload.code}: ${payload.message}`,
        };
        logError(`job ${job.type}`, error);
        await this.postResult(session, errorResult(job.id, error));
      }
    } finally {
      this.activeJob = undefined;
      this.jobAbort = undefined;
      this.cancelRequested = false;
      this.publish();
    }
  }

  private async postResult(session: LiveSession, result: JobResultMessage): Promise<boolean> {
    try {
      await this.apiFactory(this.serverUrl).postResult(session.sessionToken, result);
      return true;
    } catch (error) {
      if (isCancelledError(error)) return false;
      if (isBridgeCode(error, ["UNAUTHORIZED", "SESSION_REVOKED"])) {
        this.session = undefined;
      }
      this.recordError(error);
      this.publish();
      return false;
    }
  }

  // --------------------------------------------------------------------- state

  private setStatus(status: ConnectionStatus, hint?: string): void {
    this.status = isKnownStatus(status) ? status : "error";
    if (hint !== undefined) this.hint = hint;
  }

  private recordError(error: unknown): void {
    if (error instanceof BridgeError) {
      const reason = error.details?.reason;
      this.errorMessage = `${error.code}: ${error.message}${
        typeof reason === "string" && reason.length > 0 ? ` (${reason})` : ""
      }`;
    } else if (error instanceof Error) {
      this.errorMessage = error.message;
    } else {
      this.errorMessage = "Unexpected error.";
    }
    logError("plugin", error);
  }

  private pairingHintFor(error: unknown): string {
    if (isBridgeCode(error, ["PAIRING_CODE_INVALID", "PAIRING_CODE_EXPIRED"])) {
      return "That pairing code was rejected. Create a new code with `figbridge connect` and try again.";
    }
    if (isBridgeCode(error, ["RATE_LIMITED"])) {
      return "Too many pairing attempts. Wait a moment, then create a new code with `figbridge connect`.";
    }
    if (isBridgeCode(error, ["SERVER_UNAVAILABLE", "OFFLINE"])) return START_HINT;
    return PAIR_HINT;
  }

  private backoffDelay(attempt: number): number {
    return computeBackoffDelay(attempt, this.random);
  }

  private publish(): void {
    const state = this.buildState();
    const parsed = UiStateSchema.safeParse(state);
    if (!parsed.success) {
      logError("ui state", "Generated UI state failed validation.");
      return;
    }
    this.onState(parsed.data);
  }

  private buildState(): UiState {
    let documentName = "";
    let pageCount = 0;
    let currentPageId = "";
    let currentPageName = "";
    let selectionNames: string[] = [];
    let selectionCount = 0;

    try {
      const root = this.env.root;
      documentName = root.name;
      pageCount = root.children.length;
      const page = this.env.currentPage;
      currentPageId = page.id;
      currentPageName = page.name;
      const selection = page.selection;
      selectionCount = selection.length;
      selectionNames = selection
        .slice(0, MAX_SELECTION_NAMES)
        .map((node) => (node.name.length > 80 ? `${node.name.slice(0, 80)}…` : node.name));
    } catch (error) {
      logError("document state", error);
    }

    return {
      connectionStatus: this.status,
      serverUrl: this.serverUrl,
      pluginVersion: VERSION,
      protocolVersion: PROTOCOL_VERSION,
      serverVersion: this.session?.serverVersion ?? "",
      ...(this.session === undefined
        ? {}
        : { serverProtocolVersion: this.session.serverProtocolVersion }),
      documentName,
      pageCount,
      currentPageId,
      currentPageName,
      hasDeviceToken: this.device !== undefined,
      selectionCount,
      selectionNames,
      ...(this.lastRequest === undefined ? {} : { lastRequest: this.lastRequest }),
      ...(this.activeJob === undefined ? {} : { activeJob: this.activeJob }),
      progress: { ...this.progress },
      canCancel: this.activeJob !== undefined,
      canPair: this.status !== "online" && this.status !== "connecting",
      reconnectAttempt: this.reconnectAttempt,
      ...(this.hint === undefined ? {} : { hint: this.hint }),
      ...(this.errorMessage === undefined ? {} : { errorMessage: this.errorMessage }),
      ...(this.protocolMessage === undefined ? {} : { protocolMessage: this.protocolMessage }),
    };
  }

  buildDiagnostics(): string {
    const state = this.buildState();
    const lines = [
      `FigBridge plugin ${VERSION} (protocol ${PROTOCOL_VERSION})`,
      `Status: ${state.connectionStatus}`,
      `Server: ${state.serverUrl}`,
      `Server version: ${this.session?.serverVersion ?? "unknown"}`,
      `Paired device: ${state.hasDeviceToken ? "yes" : "no"}`,
      `Session id: ${this.session?.sessionId ?? "none"}`,
      `Document: ${state.documentName || "(unknown)"} · ${state.pageCount} pages`,
      `Current page: ${state.currentPageName || "(unknown)"}`,
      `Selection: ${state.selectionCount} node(s)`,
      `Reconnect attempt: ${state.reconnectAttempt}`,
      `Active job: ${state.activeJob ? `${state.activeJob.type} ${state.activeJob.nodeId ?? ""}` : "none"}`,
      `Counters: completed ${state.progress.completed}, failed ${state.progress.failed}, cancelled ${state.progress.cancelled}`,
    ];
    if (state.errorMessage !== undefined) lines.push(`Last error: ${state.errorMessage}`);
    if (state.protocolMessage !== undefined) lines.push(`Protocol: ${state.protocolMessage}`);
    if (state.hint !== undefined) lines.push(`Hint: ${state.hint}`);
    lines.push("Tokens are never included in diagnostics.");
    return lines.join("\n");
  }
}
