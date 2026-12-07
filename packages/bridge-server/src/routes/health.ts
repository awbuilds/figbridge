import type { FastifyInstance } from "fastify";
import { PRODUCT_NAME, PROTOCOL_VERSION, VERSION } from "@figbridge/shared";
import type { BridgeContext } from "../context.js";
import { ok, requestIdOf, requireCliToken } from "../http.js";
import { buildStatus } from "../status.js";
import { successWithMeta } from "./common.js";

export function registerHealthRoutes(app: FastifyInstance, context: BridgeContext): void {
  app.get("/health", async (request) => {
    return ok(
      {
        name: PRODUCT_NAME,
        version: VERSION,
        protocolVersion: PROTOCOL_VERSION,
        uptimeSeconds: Math.floor((Date.now() - context.startedAt) / 1000),
      },
      { requestId: requestIdOf(request) },
    );
  });

  const cliAuth = requireCliToken(context);

  app.get("/v1/status", { preHandler: cliAuth }, async (request) => {
    const status = await buildStatus(context);
    return successWithMeta(context, requestIdOf(request), status, undefined, {
      queue: context.queue.stats(),
    });
  });

  app.post("/v1/shutdown", { preHandler: cliAuth }, async (request, reply) => {
    reply.code(200);
    setImmediate(() => {
      context.requestShutdown();
    });
    return successWithMeta(context, requestIdOf(request), { shuttingDown: true });
  });
}
