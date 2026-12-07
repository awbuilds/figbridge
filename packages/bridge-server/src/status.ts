import { PRODUCT_NAME, PROTOCOL_VERSION, VERSION, type ServerStatus } from "@figbridge/shared";
import type { BridgeContext } from "./context.js";

export async function buildStatus(context: BridgeContext): Promise<ServerStatus> {
  const pairing = context.pairing.available();
  return {
    name: PRODUCT_NAME,
    version: VERSION,
    protocolVersion: PROTOCOL_VERSION,
    port: context.getPort(),
    uptimeSeconds: Math.floor((Date.now() - context.startedAt) / 1000),
    sessions: context.registry.list(),
    cache: await context.cache.status(),
    pairing: {
      available: pairing !== undefined,
      ...(pairing === undefined ? {} : { expiresAt: pairing.expiresAt }),
    },
    limits: {
      pollTimeoutMs: context.config.timings.pollTimeoutMs,
      jobTimeoutMs: context.config.timings.jobTimeoutMs,
      maxArtifactBytes: context.config.limits.maxArtifactBytes,
      maxQueueSize: context.config.limits.maxQueueSize,
    },
  };
}
