import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import type { Server as HttpServer } from "node:http";
import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import { BridgeError, PROTOCOL_VERSION, VERSION, type ServerStatus } from "@figbridge/shared";
import {
  ensureFigbridgeLayout,
  getFigbridgePaths,
  type FigbridgePaths,
} from "@figbridge/shared/node";
import { ArtifactCache } from "./cache.js";
import type { BridgeServerOptions, ResolvedConfig } from "./config.js";
import { resolveConfig } from "./config.js";
import type { BridgeContext } from "./context.js";
import { ExportManager } from "./exports.js";
import { registerErrorHandler, registerGuards } from "./http.js";
import { InventoryService } from "./inventory.js";
import { listenIpv6Loopback } from "./ipv6-loopback.js";
import { hashToken, loadOrCreateCliToken } from "./auth.js";
import type { JobRunnerContext } from "./jobs.js";
import { buildLoggerOptions } from "./logger.js";
import { PairingRegistry } from "./pairing.js";
import { JobQueue } from "./queue.js";
import { SessionRegistry } from "./sessions.js";
import { StateStore } from "./state.js";
import { buildStatus } from "./status.js";
import { registerCacheRoutes } from "./routes/cache.js";
import { registerDocumentRoutes } from "./routes/document.js";
import { registerExportRoutes } from "./routes/exports.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerInventoryRoutes } from "./routes/inventory.js";
import { registerNodeRoutes } from "./routes/nodes.js";
import { registerPluginRoutes } from "./routes/plugin.js";
import { registerSessionRoutes } from "./routes/sessions.js";

export type { BridgeServerOptions, ResolvedConfig } from "./config.js";
export type { BridgeContext } from "./context.js";
export type { SessionRecord, DeviceRecord, PairingRecord } from "./state.js";
export type { SessionInfo } from "@figbridge/shared";

export interface RuntimeInfo {
  pid: number;
  port: number;
  host: string;
  url: string;
  version: string;
  protocolVersion: number;
  startedAt: string;
}

export interface ListenResult {
  host: string;
  port: number;
  url: string;
}

export interface BridgeApp {
  app: FastifyInstance;
  config: ResolvedConfig;
  paths: FigbridgePaths;
  cliTokenPath: string;
  cache: ArtifactCache;
  registry: SessionRegistry;
  pairing: PairingRegistry;
  queue: JobQueue;
  exports: ExportManager;
  inventory: InventoryService;
  listen(): Promise<ListenResult>;
  close(): Promise<void>;
  isListening(): boolean;
  getPort(): number;
  getStatus(): Promise<ServerStatus>;
  getRuntimeInfo(): RuntimeInfo;
  readCliToken(): Promise<string>;
}

const RAW_CONTENT_TYPE_PATTERNS = [
  "application/octet-stream",
  "application/pdf",
  /^image\/[a-z0-9.+-]+$/i,
];

/**
 * Builds the bridge without binding a port. Call `listen()` to start serving.
 * Every dependency (store, cache, queue, exports) is constructed here so tests
 * can start a complete server on an ephemeral port with one call.
 */
export async function createBridgeServer(options: BridgeServerOptions = {}): Promise<BridgeApp> {
  const config = resolveConfig(options);
  await ensureFigbridgeLayout(config.home);
  const paths = getFigbridgePaths(config.home);
  const startedAt = new Date();

  const app = Fastify({
    logger: buildLoggerOptions({
      enabled: config.logs,
      level: config.logLevel,
      pretty: config.pretty,
      file: paths.logFile,
    }),
    bodyLimit: config.limits.maxJsonBodyBytes,
    requestIdHeader: false,
    trustProxy: false,
    forceCloseConnections: true,
    genReqId: () => `req_${randomBytes(8).toString("hex")}`,
  });

  for (const pattern of RAW_CONTENT_TYPE_PATTERNS) {
    app.addContentTypeParser(pattern, (_request, payload, done) => {
      // Hand the raw stream to the route; the route streams it to disk with a
      // hard byte cap instead of buffering it in memory.
      done(null, payload);
    });
  }

  registerGuards(app);
  registerErrorHandler(app);

  if (config.rateLimit.enabled) {
    await app.register(rateLimit, {
      // Applies to every route; sensitive and high-volume routes override it
      // with their own per-route config.
      global: true,
      max: config.rateLimit.cliReadMax,
      timeWindow: config.rateLimit.timeWindowMs,
      errorResponseBuilder: (_request, rateLimitContext) =>
        new BridgeError("RATE_LIMITED", "Too many requests. Retry shortly.", {
          details: { max: rateLimitContext.max, after: rateLimitContext.after },
        }),
    });
  }

  const cliToken = await loadOrCreateCliToken(paths.cliToken);
  const stateStore = new StateStore(paths, app.log);
  const [devices, sessions, pairingRecords] = await Promise.all([
    stateStore.loadDevices(),
    stateStore.loadSessions(),
    stateStore.loadPairing(),
  ]);

  const registry = new SessionRegistry(stateStore, config.timings, app.log, sessions, devices);
  const pairing = new PairingRegistry(
    stateStore,
    app.log,
    pairingRecords,
    config.timings.pairingTtlMs,
  );
  const cache = new ArtifactCache(config.home, app.log);
  const queue = new JobQueue({
    maxQueueSize: config.limits.maxQueueSize,
    maxArtifactsPerJob: config.limits.maxArtifactsPerJob,
    log: app.log,
  });
  const runner: JobRunnerContext = {
    queue,
    registry,
    defaultTimeoutMs: config.timings.jobTimeoutMs,
  };
  const exportManager = new ExportManager({
    cache,
    runner,
    log: app.log,
    exportItemTimeoutMs: config.timings.exportItemTimeoutMs,
  });
  const inventory = new InventoryService(cache, runner, app.log);
  await exportManager.restore();

  let boundPort = config.port;
  let listening = false;
  let closePromise: Promise<void> | null = null;
  let ipv6Server: HttpServer | null = null;

  const close = async (): Promise<void> => {
    if (closePromise !== null) return closePromise;
    closePromise = (async () => {
      if (ipv6Server !== null) {
        ipv6Server.closeAllConnections();
        await new Promise<void>((resolve) => {
          ipv6Server?.close(() => resolve());
        });
        ipv6Server = null;
      }
      await exportManager.close().catch((error: unknown) => {
        app.log.warn(
          { error: error instanceof Error ? error.message : "unknown" },
          "Could not stop export sessions cleanly",
        );
      });
      await queue.close().catch(() => undefined);
      await cache.flush().catch((error: unknown) => {
        app.log.warn(
          { error: error instanceof Error ? error.message : "unknown" },
          "Could not flush the cache index",
        );
      });
      await app.close();
      listening = false;
    })();
    return closePromise;
  };

  const context: BridgeContext = {
    config,
    paths,
    registry,
    pairing,
    queue,
    cache,
    exports: exportManager,
    inventory,
    runner,
    cliTokenHash: hashToken(cliToken.token),
    startedAt: startedAt.getTime(),
    getPort: () => boundPort,
    requestShutdown: () => {
      if (options.onShutdownRequested !== undefined) {
        options.onShutdownRequested();
        return;
      }
      void close();
    },
    log: app.log,
  };

  registerHealthRoutes(app, context);
  registerSessionRoutes(app, context);
  registerDocumentRoutes(app, context);
  registerNodeRoutes(app, context);
  registerExportRoutes(app, context);
  registerCacheRoutes(app, context);
  registerInventoryRoutes(app, context);
  registerPluginRoutes(app, context);

  const listen = async (): Promise<ListenResult> => {
    try {
      await app.listen({ host: config.host, port: config.port });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EADDRINUSE") {
        throw new BridgeError("PORT_IN_USE", `Port ${config.port} is already in use.`, {
          details: { port: config.port, host: config.host },
          cause: error,
        });
      }
      if (code === "EACCES" || code === "EPERM") {
        throw new BridgeError("SERVER_UNAVAILABLE", "The port could not be bound.", {
          details: { port: config.port, host: config.host },
          cause: error,
        });
      }
      throw error;
    }
    const address = app.server.address();
    if (address !== null && typeof address === "object") boundPort = address.port;
    if (config.host === "127.0.0.1" && boundPort > 0) {
      ipv6Server = await listenIpv6Loopback(boundPort, app.log);
    }
    listening = true;
    const url = `http://${config.host}:${boundPort}`;
    app.log.info({ url, home: config.home }, "FigBridge server listening");
    return { host: config.host, port: boundPort, url };
  };

  const getRuntimeInfo = (): RuntimeInfo => ({
    pid: process.pid,
    port: boundPort,
    host: config.host,
    url: `http://${config.host}:${boundPort}`,
    version: VERSION,
    protocolVersion: PROTOCOL_VERSION,
    startedAt: startedAt.toISOString(),
  });

  return {
    app,
    config,
    paths,
    cliTokenPath: cliToken.path,
    cache,
    registry,
    pairing,
    queue,
    exports: exportManager,
    inventory,
    listen,
    close,
    isListening: () => listening,
    getPort: () => boundPort,
    getStatus: () => buildStatus(context),
    getRuntimeInfo,
    readCliToken: async () => (await fs.readFile(cliToken.path, "utf8")).trim(),
  };
}
