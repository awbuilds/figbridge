import {
  BridgeError,
  DEFAULT_JOB_TIMEOUT_MS,
  DEFAULT_POLL_TIMEOUT_MS,
  DEFAULT_SERVER_HOST,
  DEFAULT_SERVER_PORT,
  EXPORT_ITEM_TIMEOUT_MS,
  HEARTBEAT_TIMEOUT_MS,
  MAX_ARTIFACT_BYTES,
  MAX_BODY_BYTES,
  MAX_JSON_PAYLOAD_BYTES,
  MAX_PLUGIN_ARTIFACTS_PER_JOB,
  MAX_POLL_TIMEOUT_MS,
  MAX_QUEUE_SIZE,
  MAX_RESULT_BODY_BYTES,
  PAIRING_CODE_TTL_MS,
  MIN_POLL_TIMEOUT_MS,
  SESSION_RETENTION_MS,
} from "@figbridge/shared";
import { resolveFigbridgeHome } from "@figbridge/shared/node";

/** Hosts the bridge is allowed to bind and to answer to. */
export const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "::1"] as const;

export interface BridgeTimings {
  /** Advertised default poll timeout handed to the plugin. */
  pollTimeoutMs: number;
  /** Lower clamp for a plugin long-poll request. */
  minPollTimeoutMs: number;
  /** Upper clamp for a plugin long-poll request. */
  maxPollTimeoutMs: number;
  /** Default deadline for one-off jobs. */
  jobTimeoutMs: number;
  /** Deadline used for jobs created by a batch export item. */
  exportItemTimeoutMs: number;
  /** A session is online while it has polled within this window. */
  heartbeatTimeoutMs: number;
  /** A session is stale while it has polled within this window. */
  staleSessionMs: number;
  /** Revoked session records are pruned after this window. */
  sessionRetentionMs: number;
  /** Lifetime of a single-use pairing code. */
  pairingTtlMs: number;
}

export interface BridgeLimits {
  maxQueueSize: number;
  maxArtifactBytes: number;
  maxResultBytes: number;
  maxJsonBodyBytes: number;
  maxArtifactsPerJob: number;
}

export interface RateLimitSettings {
  enabled: boolean;
  timeWindowMs: number;
  cliReadMax: number;
  cliWriteMax: number;
  pairingCreateMax: number;
  pluginPairMax: number;
  pluginConnectMax: number;
  pluginPollMax: number;
  pluginUploadMax: number;
}

export interface BridgeServerOptions {
  host?: string;
  port?: number;
  home?: string;
  pretty?: boolean;
  logLevel?: string;
  /** Set to false to disable logging entirely (used by tests). */
  logs?: boolean;
  timings?: Partial<BridgeTimings>;
  limits?: Partial<BridgeLimits>;
  rateLimit?: Partial<RateLimitSettings>;
  /** Called after POST /v1/shutdown has answered. Defaults to closing the app. */
  onShutdownRequested?: () => void;
}

export interface ResolvedConfig {
  host: string;
  port: number;
  home: string;
  pretty: boolean;
  logLevel: string;
  logs: boolean;
  timings: BridgeTimings;
  limits: BridgeLimits;
  rateLimit: RateLimitSettings;
  onShutdownRequested?: () => void;
}

const DEFAULT_TIMINGS: BridgeTimings = {
  pollTimeoutMs: DEFAULT_POLL_TIMEOUT_MS,
  minPollTimeoutMs: MIN_POLL_TIMEOUT_MS,
  maxPollTimeoutMs: MAX_POLL_TIMEOUT_MS,
  jobTimeoutMs: DEFAULT_JOB_TIMEOUT_MS,
  exportItemTimeoutMs: EXPORT_ITEM_TIMEOUT_MS,
  heartbeatTimeoutMs: HEARTBEAT_TIMEOUT_MS,
  staleSessionMs: 5 * 60 * 1000,
  sessionRetentionMs: SESSION_RETENTION_MS,
  pairingTtlMs: 10 * 60 * 1000,
};

const DEFAULT_LIMITS: BridgeLimits = {
  maxQueueSize: MAX_QUEUE_SIZE,
  maxArtifactBytes: MAX_ARTIFACT_BYTES,
  maxResultBytes: MAX_RESULT_BODY_BYTES,
  maxJsonBodyBytes: MAX_BODY_BYTES,
  maxArtifactsPerJob: MAX_PLUGIN_ARTIFACTS_PER_JOB,
};

const DEFAULT_RATE_LIMITS: RateLimitSettings = {
  enabled: true,
  timeWindowMs: 60_000,
  cliReadMax: 12_000,
  cliWriteMax: 120,
  pairingCreateMax: 30,
  pluginPairMax: 60,
  pluginConnectMax: 60,
  pluginPollMax: 6_000,
  pluginUploadMax: 60_000,
};

export function isLoopbackHost(host: string): boolean {
  const normalized = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return (LOOPBACK_HOSTS as readonly string[]).includes(normalized);
}

export function assertLoopbackHost(host: string): string {
  const normalized = host.trim().toLowerCase();
  if (!isLoopbackHost(normalized)) {
    throw new BridgeError(
      "FORBIDDEN",
      "Refusing to bind " + host + ": FigBridge is loopback-only.",
      { details: { host, allowedHosts: [...LOOPBACK_HOSTS] } },
    );
  }
  return normalized.replace(/^\[|\]$/g, "");
}

export function parsePort(value: unknown, source: string): number {
  const port = typeof value === "number" ? value : Number.parseInt(String(value), 10);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new BridgeError("BAD_REQUEST", "Invalid port from " + source + ".", {
      details: { value: String(value) },
    });
  }
  return port;
}

function assertFiniteRange(name: string, value: number, min: number, max: number): number {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new BridgeError("BAD_REQUEST", "Invalid " + name + " setting.", {
      details: { name, value, min, max },
    });
  }
  return value;
}

function mergeTimings(overrides: Partial<BridgeTimings> | undefined): BridgeTimings {
  const merged: BridgeTimings = { ...DEFAULT_TIMINGS, ...overrides };
  assertFiniteRange("pollTimeoutMs", merged.pollTimeoutMs, 50, merged.maxPollTimeoutMs);
  assertFiniteRange("minPollTimeoutMs", merged.minPollTimeoutMs, 10, 60_000);
  assertFiniteRange("maxPollTimeoutMs", merged.maxPollTimeoutMs, merged.minPollTimeoutMs, 120_000);
  assertFiniteRange("jobTimeoutMs", merged.jobTimeoutMs, 100, 120_000);
  assertFiniteRange("exportItemTimeoutMs", merged.exportItemTimeoutMs, 100, 120_000);
  assertFiniteRange("heartbeatTimeoutMs", merged.heartbeatTimeoutMs, 100, 600_000);
  assertFiniteRange("staleSessionMs", merged.staleSessionMs, 100, 3_600_000);
  if (merged.staleSessionMs <= merged.heartbeatTimeoutMs) {
    throw new BridgeError("BAD_REQUEST", "staleSessionMs must exceed heartbeatTimeoutMs.");
  }
  assertFiniteRange("pairingTtlMs", merged.pairingTtlMs, 50, 24 * 60 * 60 * 1000);
  if (merged.pairingTtlMs > PAIRING_CODE_TTL_MS) {
    throw new BridgeError("BAD_REQUEST", "pairingTtlMs must not exceed the protocol TTL.");
  }
  return merged;
}

function mergeLimits(overrides: Partial<BridgeLimits> | undefined): BridgeLimits {
  const merged: BridgeLimits = { ...DEFAULT_LIMITS, ...overrides };
  assertFiniteRange("maxQueueSize", merged.maxQueueSize, 1, 10_000);
  assertFiniteRange("maxArtifactBytes", merged.maxArtifactBytes, 1, MAX_ARTIFACT_BYTES);
  assertFiniteRange("maxResultBytes", merged.maxResultBytes, 1, MAX_RESULT_BODY_BYTES);
  assertFiniteRange("maxJsonBodyBytes", merged.maxJsonBodyBytes, 1, MAX_JSON_PAYLOAD_BYTES);
  assertFiniteRange(
    "maxArtifactsPerJob",
    merged.maxArtifactsPerJob,
    1,
    MAX_PLUGIN_ARTIFACTS_PER_JOB,
  );
  return merged;
}

function mergeRateLimits(overrides: Partial<RateLimitSettings> | undefined): RateLimitSettings {
  const merged: RateLimitSettings = { ...DEFAULT_RATE_LIMITS, ...overrides };
  for (const key of [
    "cliReadMax",
    "cliWriteMax",
    "pairingCreateMax",
    "pluginPairMax",
    "pluginConnectMax",
    "pluginPollMax",
    "pluginUploadMax",
  ] as const) {
    assertFiniteRange(key, merged[key], 1, 1_000_000);
  }
  assertFiniteRange("timeWindowMs", merged.timeWindowMs, 1_000, 3_600_000);
  return merged;
}

function envFlag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export function resolveConfig(
  options: BridgeServerOptions = {},
  env: NodeJS.ProcessEnv = process.env,
): ResolvedConfig {
  const host = assertLoopbackHost(options.host ?? env.FIGBRIDGE_HOST ?? DEFAULT_SERVER_HOST);
  const port = parsePort(
    options.port ?? env.FIGBRIDGE_PORT ?? DEFAULT_SERVER_PORT,
    "server options",
  );
  const home = options.home ?? resolveFigbridgeHome(env);
  if (!home.trim()) {
    throw new BridgeError("BAD_REQUEST", "FIGBRIDGE_HOME resolved to an empty path.");
  }
  return {
    host,
    port,
    home,
    pretty: options.pretty ?? envFlag(env.FIGBRIDGE_LOG_PRETTY ?? env.FIGBRIDGE_PRETTY, false),
    logLevel: options.logLevel ?? env.FIGBRIDGE_LOG_LEVEL ?? "info",
    logs: options.logs ?? true,
    timings: mergeTimings(options.timings),
    limits: mergeLimits(options.limits),
    rateLimit: mergeRateLimits(options.rateLimit),
    ...(options.onShutdownRequested === undefined
      ? {}
      : { onShutdownRequested: options.onShutdownRequested }),
  };
}
