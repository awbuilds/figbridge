import type { FastifyInstance } from "fastify";
import { CacheClearRequestSchema } from "@figbridge/shared";
import type { BridgeContext } from "../context.js";
import { parseInput, requestIdOf, requireCliToken } from "../http.js";
import { successWithMeta } from "./common.js";

export function registerCacheRoutes(app: FastifyInstance, context: BridgeContext): void {
  const cliAuth = requireCliToken(context);

  app.get("/v1/cache/status", { preHandler: cliAuth }, async (request) => {
    return successWithMeta(context, requestIdOf(request), await context.cache.status());
  });

  const writeConfig = context.config.rateLimit.enabled
    ? {
        config: {
          rateLimit: {
            max: context.config.rateLimit.cliWriteMax,
            timeWindow: context.config.rateLimit.timeWindowMs,
          },
        },
      }
    : {};

  app.post("/v1/cache/clear", { preHandler: cliAuth, ...writeConfig }, async (request) => {
    const body = parseInput(CacheClearRequestSchema, request.body ?? {});
    const cleared = await context.cache.clear(body);
    return successWithMeta(context, requestIdOf(request), cleared);
  });
}
