import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { BridgeError, PairingCodeCreateSchema, SessionIdSchema } from "@figbridge/shared";
import type { BridgeContext } from "../context.js";
import { parseInput, requestIdOf, requireCliToken } from "../http.js";
import { successWithMeta } from "./common.js";

const SessionParamsSchema = z.object({ id: SessionIdSchema }).strict();

function rateLimitConfig(context: BridgeContext, max: number): Record<string, unknown> {
  if (!context.config.rateLimit.enabled) return {};
  return {
    config: { rateLimit: { max, timeWindow: context.config.rateLimit.timeWindowMs } },
  };
}

export function registerSessionRoutes(app: FastifyInstance, context: BridgeContext): void {
  const cliAuth = requireCliToken(context);

  app.post(
    "/v1/pairing-codes",
    {
      preHandler: cliAuth,
      ...rateLimitConfig(context, context.config.rateLimit.pairingCreateMax),
    },
    async (request) => {
      const body = parseInput(PairingCodeCreateSchema, request.body ?? {});
      const created = await context.pairing.create(body.label);
      return successWithMeta(context, requestIdOf(request), {
        code: created.code,
        expiresAt: created.expiresAt,
      });
    },
  );

  app.get("/v1/sessions", { preHandler: cliAuth }, async (request) => {
    return successWithMeta(context, requestIdOf(request), context.registry.list());
  });

  app.delete("/v1/sessions/:id", { preHandler: cliAuth }, async (request) => {
    const params = parseInput(SessionParamsSchema, request.params);
    const revoked = await context.registry.revokeSession(params.id);
    if (!revoked) {
      throw new BridgeError("NOT_FOUND", "Unknown session id.", {
        details: { sessionId: params.id },
      });
    }
    return successWithMeta(context, requestIdOf(request), {
      sessionId: params.id,
      revoked: true,
    });
  });

  app.get("/v1/devices", { preHandler: cliAuth }, async (request) => {
    return successWithMeta(context, requestIdOf(request), context.registry.listDevices());
  });

  app.delete("/v1/devices", { preHandler: cliAuth }, async (request) => {
    const revoked = await context.registry.revokeAll();
    return successWithMeta(context, requestIdOf(request), revoked);
  });
}
