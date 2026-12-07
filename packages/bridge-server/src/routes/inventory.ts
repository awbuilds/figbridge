import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DocumentIdSchema, SessionIdSchema } from "@figbridge/shared";
import type { BridgeContext } from "../context.js";
import { parseInput, requestIdOf, requireCliToken } from "../http.js";
import { resolveCachedDocument, successWithMeta } from "./common.js";

const InventoryQuerySchema = z
  .object({
    session: SessionIdSchema.optional(),
    documentId: DocumentIdSchema.optional(),
  })
  .strict();

const SearchQuerySchema = InventoryQuerySchema.extend({
  q: z.string().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(200).optional(),
}).strict();

const RefreshQuerySchema = z.object({ session: SessionIdSchema.optional() }).strict();

const RefreshRequestSchema = z
  .object({
    pageIds: z.array(z.string().min(1).max(128)).max(500).optional(),
    session: SessionIdSchema.optional(),
  })
  .strict();

export function registerInventoryRoutes(app: FastifyInstance, context: BridgeContext): void {
  const cliAuth = requireCliToken(context);

  app.get("/v1/inventory", { preHandler: cliAuth }, async (request) => {
    const query = parseInput(InventoryQuerySchema, request.query);
    const documentId = await resolveDocumentId(context, query);
    const inventory = await context.inventory.read(documentId);
    return successWithMeta(context, requestIdOf(request), inventory, undefined, {
      documentId,
      source: "cache",
      cached: true,
    });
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

  app.post("/v1/inventory/refresh", { preHandler: cliAuth, ...writeConfig }, async (request) => {
    const body = parseInput(RefreshRequestSchema, request.body ?? {});
    const query = parseInput(RefreshQuerySchema, request.query);
    const session = context.registry.resolve(body.session ?? query.session);
    const inventory = await context.inventory.refresh(session, body.pageIds);
    return successWithMeta(context, requestIdOf(request), inventory, session, {
      source: "live",
      cached: false,
    });
  });

  app.get("/v1/search", { preHandler: cliAuth }, async (request) => {
    const query = parseInput(SearchQuerySchema, request.query);
    const documentId = await resolveDocumentId(context, query);
    const inventory = await context.inventory.read(documentId);
    const result = context.inventory.search(inventory, query.q, query.limit ?? 50);
    return successWithMeta(context, requestIdOf(request), result, undefined, {
      documentId,
      source: "cache",
      cached: true,
    });
  });
}

function resolveDocumentId(
  context: BridgeContext,
  query: { session?: string; documentId?: string },
): Promise<string> {
  if (query.documentId !== undefined) return Promise.resolve(query.documentId);
  return resolveCachedDocument(context, query.session);
}
