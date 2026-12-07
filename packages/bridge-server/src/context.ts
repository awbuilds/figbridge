import type { FastifyBaseLogger } from "fastify";
import type { FigbridgePaths } from "@figbridge/shared/node";
import type { ArtifactCache } from "./cache.js";
import type { ResolvedConfig } from "./config.js";
import type { ExportManager } from "./exports.js";
import type { InventoryService } from "./inventory.js";
import type { JobRunnerContext } from "./jobs.js";
import type { PairingRegistry } from "./pairing.js";
import type { JobQueue } from "./queue.js";
import type { SessionRegistry } from "./sessions.js";

/** Everything a route module needs, assembled once per server. */
export interface BridgeContext {
  config: ResolvedConfig;
  paths: FigbridgePaths;
  registry: SessionRegistry;
  pairing: PairingRegistry;
  queue: JobQueue;
  cache: ArtifactCache;
  exports: ExportManager;
  inventory: InventoryService;
  runner: JobRunnerContext;
  cliTokenHash: string;
  startedAt: number;
  getPort(): number;
  requestShutdown(): void;
  log: FastifyBaseLogger;
}
