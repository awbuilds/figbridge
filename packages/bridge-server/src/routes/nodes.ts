import fs from "node:fs/promises";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import {
  BridgeError,
  MAX_JPG_QUALITY,
  MAX_PNG_SCALE,
  MIN_JPG_QUALITY,
  MIN_PNG_SCALE,
  NodeIdSchema,
  SessionIdSchema,
  type ExportOptions,
  type RasterFormat,
} from "@figbridge/shared";
import { nowIso, sanitizeFilename } from "@figbridge/shared/node";
import type { BridgeContext } from "../context.js";
import { parseInput, requestIdOf, requireCliToken } from "../http.js";
import { runJob } from "../jobs.js";
import { designParams, designSettingsKey, exportParams, formatSettingsKey } from "../settings.js";
import {
  BoolQuerySchema,
  expectObject,
  resolveCachedDocument,
  resolveSession,
  sendArtifactFile,
  successWithMeta,
} from "./common.js";

const NodeParamsSchema = z.object({ id: NodeIdSchema }).strict();

const DesignQuerySchema = z
  .object({
    session: SessionIdSchema.optional(),
    includeSupplement: BoolQuerySchema.optional(),
    includeStyles: BoolQuerySchema.optional(),
    includeVariables: BoolQuerySchema.optional(),
    includePrototype: BoolQuerySchema.optional(),
  })
  .strict();

const EXPORT_BASE = {
  session: SessionIdSchema.optional(),
  cached: BoolQuerySchema.optional(),
} as const;

const PngQuerySchema = z
  .object({
    ...EXPORT_BASE,
    scale: z.coerce.number().finite().min(MIN_PNG_SCALE).max(MAX_PNG_SCALE).optional(),
  })
  .strict();

const JpgQuerySchema = z
  .object({
    ...EXPORT_BASE,
    scale: z.coerce.number().finite().min(MIN_PNG_SCALE).max(MAX_PNG_SCALE).optional(),
    quality: z.coerce.number().int().min(MIN_JPG_QUALITY).max(MAX_JPG_QUALITY).optional(),
  })
  .strict();

const SvgQuerySchema = z
  .object({
    ...EXPORT_BASE,
    outlineText: BoolQuerySchema.optional(),
  })
  .strict();

const PdfQuerySchema = z.object({ ...EXPORT_BASE }).strict();

const RASTER_META: Record<RasterFormat, { ext: string; mime: string }> = {
  png: { ext: "png", mime: "image/png" },
  jpg: { ext: "jpg", mime: "image/jpeg" },
  svg: { ext: "svg", mime: "image/svg+xml" },
  pdf: { ext: "pdf", mime: "application/pdf" },
};

export function registerNodeRoutes(app: FastifyInstance, context: BridgeContext): void {
  const cliAuth = requireCliToken(context);

  app.get("/v1/nodes/:id/design", { preHandler: cliAuth }, async (request) => {
    const params = parseInput(NodeParamsSchema, request.params);
    const query = parseInput(DesignQuerySchema, request.query);
    const session = resolveSession(context, query.session);
    const options: ExportOptions = {
      includeSupplement: query.includeSupplement ?? true,
      ...(query.includeStyles === undefined ? {} : { includeStyles: query.includeStyles }),
      ...(query.includeVariables === undefined ? {} : { includeVariables: query.includeVariables }),
      ...(query.includePrototype === undefined ? {} : { includePrototype: query.includePrototype }),
    };

    const execution = await runJob(context.runner, {
      session,
      params: designParams(params.id, options),
    });
    const payload = expectObject(execution.payload, "node.design");
    const designArtifact = execution.artifacts.find((artifact) => artifact.id === "design");
    if (designArtifact === undefined) {
      throw new BridgeError("EXPORT_FAILED", "The plugin did not upload a design artifact.", {
        details: { nodeId: params.id },
      });
    }
    const supplementArtifact = execution.artifacts.find((artifact) => artifact.id === "supplement");

    await context.cache.recordEntries(session.documentId, [
      {
        id: "design",
        nodeId: params.id,
        format: "json",
        settingsKey: designSettingsKey(options),
        fingerprint: designArtifact.sha256,
        artifactSha256: designArtifact.sha256,
        createdAt: nowIso(),
      },
      ...(supplementArtifact === undefined
        ? []
        : [
            {
              id: "supplement",
              nodeId: params.id,
              format: "supplement",
              settingsKey: designSettingsKey(options),
              fingerprint: designArtifact.sha256,
              artifactSha256: supplementArtifact.sha256,
              createdAt: nowIso(),
            },
          ]),
    ]);

    const design = await readJsonArtifact(context, session.documentId, designArtifact.sha256);
    const supplement =
      supplementArtifact === undefined
        ? null
        : await readJsonArtifact(context, session.documentId, supplementArtifact.sha256);

    return successWithMeta(
      context,
      requestIdOf(request),
      {
        design,
        supplement,
        summary: payload.summary ?? null,
        unsupported: payload.unsupported ?? [],
        fingerprint: designArtifact.sha256,
      },
      session,
      { jobId: execution.job.id, source: "live", cached: false },
    );
  });

  registerBinaryRoute(app, context, cliAuth, "png", PngQuerySchema, (query) =>
    query.scale === undefined ? {} : { pngScale: query.scale },
  );
  registerBinaryRoute(app, context, cliAuth, "jpg", JpgQuerySchema, (query) => ({
    ...(query.scale === undefined ? {} : { pngScale: query.scale }),
    ...(query.quality === undefined ? {} : { jpgQuality: query.quality }),
  }));
  registerBinaryRoute(app, context, cliAuth, "svg", SvgQuerySchema, (query) => ({
    svgOutlineText: query.outlineText ?? false,
  }));
  registerBinaryRoute(app, context, cliAuth, "pdf", PdfQuerySchema, () => ({}));
}

/**
 * One-off binary export. `?cached=1` is cache-only: a miss is `CACHE_MISS`, never
 * a silent live export. Without it, the request always creates a plugin job.
 */
function registerBinaryRoute<Q extends z.ZodType>(
  app: FastifyInstance,
  context: BridgeContext,
  cliAuth: preHandlerHookHandler,
  format: RasterFormat,
  querySchema: Q,
  optionsOf: (query: z.output<Q>) => ExportOptions,
): void {
  app.get(`/v1/nodes/:id/${format}`, { preHandler: cliAuth }, async (request, reply) => {
    const params = parseInput(NodeParamsSchema, request.params);
    const query = parseInput(querySchema, request.query);
    const access = query as { session?: string; cached?: boolean };
    const options = optionsOf(query as z.output<Q>);
    const key = formatSettingsKey(format, options);
    const meta = RASTER_META[format];
    const filename = `${sanitizeFilename(params.id.replace(/[:;]/g, "-"), {
      fallback: "node",
      maxLength: 60,
    })}.${meta.ext}`;

    if (access.cached === true) {
      const documentId = await resolveCachedDocument(context, access.session);
      const hit = await context.cache.findArtifact(documentId, {
        nodeId: params.id,
        format,
        settingsKey: key,
      });
      if (hit === null) {
        throw new BridgeError(
          "CACHE_MISS",
          "No cached export matches this node and those settings.",
          { details: { nodeId: params.id, format, documentId, settingsKey: key } },
        );
      }
      const stored = await context.cache.readArtifact(documentId, hit.artifact.sha256);
      return sendArtifactFile(reply, stored, filename, "cache");
    }

    const session = resolveSession(context, access.session);
    const execution = await runJob(context.runner, {
      session,
      params: exportParams(params.id, format, options),
    });
    const artifact =
      execution.artifacts.find((candidate) => candidate.id === "export") ?? execution.artifacts[0];
    if (artifact === undefined) {
      throw new BridgeError("EXPORT_FAILED", "The plugin did not upload an export artifact.", {
        details: { nodeId: params.id, format },
      });
    }
    await context.cache.recordEntries(session.documentId, [
      {
        id: format,
        nodeId: params.id,
        format,
        settingsKey: key,
        artifactSha256: artifact.sha256,
        createdAt: nowIso(),
      },
    ]);
    const stored = await context.cache.readArtifact(session.documentId, artifact.sha256);
    return sendArtifactFile(reply, stored, filename, "live");
  });
}

async function readJsonArtifact(
  context: BridgeContext,
  documentId: string,
  sha256: string,
): Promise<unknown> {
  const stored = await context.cache.readArtifact(documentId, sha256);
  let raw: string;
  try {
    raw = await fs.readFile(stored.path, "utf8");
  } catch (error) {
    throw new BridgeError("CACHE_MISS", "The cached design artifact could not be read.", {
      details: { sha256 },
      cause: error,
    });
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    throw new BridgeError("CACHE_CORRUPT", "The cached design artifact is not valid JSON.", {
      details: { sha256 },
      cause: error,
    });
  }
}
