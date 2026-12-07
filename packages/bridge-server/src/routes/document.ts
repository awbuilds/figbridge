import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { BridgeError, NodeIdSchema, SessionIdSchema, type JobParams } from "@figbridge/shared";
import type { BridgeContext } from "../context.js";
import { parseInput, requestIdOf, requireCliToken } from "../http.js";
import { runJob } from "../jobs.js";
import type { SessionRecord } from "../state.js";
import { BoolQuerySchema, expectObject, resolveSession, successWithMeta } from "./common.js";

const BaseQuerySchema = z.object({ session: SessionIdSchema.optional() }).strict();
const PageParamsSchema = z.object({ id: z.string().min(1).max(128) }).strict();
const NodeParamsSchema = z.object({ id: NodeIdSchema }).strict();
const ScreensQuerySchema = BaseQuerySchema.extend({
  includeComponents: BoolQuerySchema.optional(),
}).strict();
const ChildrenQuerySchema = BaseQuerySchema.extend({
  depth: z.coerce.number().int().min(1).max(4).optional(),
}).strict();
const ListQuerySchema = BaseQuerySchema.extend({
  pageId: z.string().min(1).max(128).optional(),
}).strict();

export function registerDocumentRoutes(app: FastifyInstance, context: BridgeContext): void {
  const cliAuth = requireCliToken(context);

  app.get("/v1/document", { preHandler: cliAuth }, async (request) => {
    const query = parseInput(BaseQuerySchema, request.query);
    const session = resolveSession(context, query.session);
    const execution = await runJob(context.runner, {
      session,
      params: { type: "document.info" },
    });
    return successWithMeta(context, requestIdOf(request), execution.payload, session, {
      jobId: execution.job.id,
      source: "live",
      cached: false,
    });
  });

  app.get("/v1/pages", { preHandler: cliAuth }, async (request) => {
    const query = parseInput(BaseQuerySchema, request.query);
    const session = resolveSession(context, query.session);
    const execution = await runJob(context.runner, { session, params: { type: "pages.list" } });
    if (!Array.isArray(execution.payload)) {
      throw new BridgeError("INTERNAL", "The plugin returned an invalid pages.list payload.");
    }
    return successWithMeta(context, requestIdOf(request), execution.payload, session, {
      jobId: execution.job.id,
      source: "live",
      cached: false,
    });
  });

  app.get("/v1/pages/:id/screens", { preHandler: cliAuth }, async (request) => {
    const params = parseInput(PageParamsSchema, request.params);
    const query = parseInput(ScreensQuerySchema, request.query);
    const session = resolveSession(context, query.session);
    const payload = await runOneOff(
      context,
      session,
      {
        type: "page.screens",
        pageId: params.id,
        ...(query.includeComponents === undefined
          ? {}
          : { includeComponents: query.includeComponents }),
      },
      requestIdOf(request),
    );
    return payload;
  });

  app.get("/v1/selection", { preHandler: cliAuth }, async (request) => {
    const query = parseInput(BaseQuerySchema, request.query);
    const session = resolveSession(context, query.session);
    const payload = await runOneOff(
      context,
      session,
      { type: "selection.get" },
      requestIdOf(request),
    );
    return payload;
  });

  app.get("/v1/nodes/:id", { preHandler: cliAuth }, async (request) => {
    const params = parseInput(NodeParamsSchema, request.params);
    const query = parseInput(BaseQuerySchema, request.query);
    const session = resolveSession(context, query.session);
    const payload = await runOneOff(
      context,
      session,
      { type: "node.get", nodeId: params.id },
      requestIdOf(request),
    );
    return payload;
  });

  app.get("/v1/nodes/:id/children", { preHandler: cliAuth }, async (request) => {
    const params = parseInput(NodeParamsSchema, request.params);
    const query = parseInput(ChildrenQuerySchema, request.query);
    const session = resolveSession(context, query.session);
    const payload = await runOneOff(
      context,
      session,
      {
        type: "node.children",
        nodeId: params.id,
        ...(query.depth === undefined ? {} : { depth: query.depth }),
      },
      requestIdOf(request),
    );
    return payload;
  });

  app.get("/v1/variables", { preHandler: cliAuth }, async (request) => {
    const query = parseInput(BaseQuerySchema, request.query);
    const session = resolveSession(context, query.session);
    return runOneOff(context, session, { type: "variables.list" }, requestIdOf(request));
  });

  app.get("/v1/styles", { preHandler: cliAuth }, async (request) => {
    const query = parseInput(BaseQuerySchema, request.query);
    const session = resolveSession(context, query.session);
    return runOneOff(context, session, { type: "styles.list" }, requestIdOf(request));
  });

  app.get("/v1/components", { preHandler: cliAuth }, async (request) => {
    const query = parseInput(ListQuerySchema, request.query);
    const session = resolveSession(context, query.session);
    return runOneOff(
      context,
      session,
      { type: "components.list", ...(query.pageId === undefined ? {} : { pageId: query.pageId }) },
      requestIdOf(request),
    );
  });

  app.get("/v1/prototype", { preHandler: cliAuth }, async (request) => {
    const query = parseInput(ListQuerySchema, request.query);
    const session = resolveSession(context, query.session);
    return runOneOff(
      context,
      session,
      { type: "prototype.list", ...(query.pageId === undefined ? {} : { pageId: query.pageId }) },
      requestIdOf(request),
    );
  });

  async function runOneOff(
    bridgeContext: BridgeContext,
    session: SessionRecord,
    params: JobParams,
    requestId: string,
  ) {
    const execution = await runJob(bridgeContext.runner, { session, params });
    if (params.type === "node.get") {
      expectObject(execution.payload, params.type);
    }
    return successWithMeta(bridgeContext, requestId, execution.payload, session, {
      jobId: execution.job.id,
      source: "live",
      cached: false,
    });
  }
}
