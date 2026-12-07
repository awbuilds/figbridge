import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  ArtifactIdSchema,
  CreateExportRequestSchema,
  EXPORT_ID_PATTERN,
  SessionIdSchema,
} from "@figbridge/shared";
import type { BridgeContext } from "../context.js";
import { parseInput, requestIdOf, requireCliToken } from "../http.js";
import { resolveSession, sendArtifactFile, successWithMeta } from "./common.js";

const ExportParamsSchema = z.object({ id: z.string().regex(EXPORT_ID_PATTERN) }).strict();
const CreateExportQuerySchema = z.object({ session: SessionIdSchema.optional() }).strict();
const ExportArtifactParamsSchema = z
  .object({ id: z.string().regex(EXPORT_ID_PATTERN), artifactId: ArtifactIdSchema })
  .strict();

export function registerExportRoutes(app: FastifyInstance, context: BridgeContext): void {
  const cliAuth = requireCliToken(context);

  const createConfig = context.config.rateLimit.enabled
    ? {
        config: {
          rateLimit: {
            max: context.config.rateLimit.cliWriteMax,
            timeWindow: context.config.rateLimit.timeWindowMs,
          },
        },
      }
    : {};

  app.post("/v1/exports", { preHandler: cliAuth, ...createConfig }, async (request) => {
    const body = parseInput(CreateExportRequestSchema, request.body ?? {});
    const query = parseInput(CreateExportQuerySchema, request.query);
    const session = resolveSession(context, body.sessionId ?? query.session);
    const created = await context.exports.create(body, session);
    return successWithMeta(context, requestIdOf(request), created, session);
  });

  app.get("/v1/exports/:id", { preHandler: cliAuth }, async (request) => {
    const params = parseInput(ExportParamsSchema, request.params);
    const session = await context.exports.get(params.id);
    return successWithMeta(context, requestIdOf(request), session);
  });

  app.post("/v1/exports/:id/cancel", { preHandler: cliAuth }, async (request) => {
    const params = parseInput(ExportParamsSchema, request.params);
    const session = await context.exports.cancel(params.id);
    return successWithMeta(context, requestIdOf(request), session);
  });

  app.get(
    "/v1/exports/:id/artifacts/:artifactId",
    { preHandler: cliAuth },
    async (request, reply) => {
      const params = parseInput(ExportArtifactParamsSchema, request.params);
      const download = await context.exports.artifact(params.id, params.artifactId);
      return sendArtifactFile(reply, download.artifact, download.info.name, "cache");
    },
  );
}
