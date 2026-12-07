import { createReadStream } from "node:fs";
import { z } from "zod";
import type { FastifyReply } from "fastify";
import { BridgeError, isBridgeError } from "@figbridge/shared";
import type { StoredArtifact } from "../cache.js";
import type { BridgeContext } from "../context.js";
import { ok } from "../http.js";
import type { SessionRecord } from "../state.js";

export const BoolQuerySchema = z
  .enum(["0", "1", "true", "false"])
  .transform((value) => value === "1" || value === "true");

export function resolveSession(context: BridgeContext, sessionId?: string): SessionRecord {
  return context.registry.resolve(sessionId);
}

/**
 * Picks the document for a cache-only route. An explicit or sole known session
 * is used even when offline; with no session at all, a single cached document
 * is accepted so an offline client works before the plugin ever connects.
 */
export async function resolveCachedDocument(
  context: BridgeContext,
  sessionId?: string,
): Promise<string> {
  try {
    return context.registry.resolveKnown(sessionId).documentId;
  } catch (error) {
    if (sessionId === undefined && isBridgeError(error) && error.code === "PLUGIN_OFFLINE") {
      const documents = await context.cache.listDocumentIds();
      const [only] = documents;
      if (documents.length === 1 && only !== undefined) return only;
      if (documents.length > 1) {
        throw new BridgeError("BAD_REQUEST", "Several documents are cached; pass ?session=.", {
          details: { availableDocuments: documents },
        });
      }
    }
    throw error;
  }
}

export function metaFor(
  context: BridgeContext,
  session: SessionRecord | undefined,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    server: `http://${context.config.host}:${context.getPort()}`,
    ...(session === undefined ? {} : { sessionId: session.id, documentId: session.documentId }),
    ...extra,
  };
}

export function successWithMeta<T>(
  context: BridgeContext,
  requestId: string,
  data: T,
  session?: SessionRecord,
  extra: Record<string, unknown> = {},
) {
  return ok(data, { ...metaFor(context, session, extra), requestId });
}

export function expectObject(payload: unknown, what: string): Record<string, unknown> {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new BridgeError("INTERNAL", `The plugin returned an invalid ${what} payload.`);
  }
  return payload as Record<string, unknown>;
}

function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii.length > 0 ? ascii : "artifact"}"`;
}

export function sendArtifactFile(
  reply: FastifyReply,
  artifact: StoredArtifact,
  filename: string,
  source: "cache" | "live",
): FastifyReply {
  return reply
    .header("Content-Type", artifact.mime)
    .header("Content-Length", String(artifact.size))
    .header("Content-Disposition", contentDisposition(filename))
    .header("X-FigBridge-Sha256", artifact.sha256)
    .header("X-FigBridge-Source", source)
    .header("X-FigBridge-Artifact-Kind", artifact.kind)
    .header("X-Content-Type-Options", "nosniff")
    .header("Content-Security-Policy", "default-src 'none'; sandbox")
    .header("Cache-Control", "no-store")
    .send(createReadStream(artifact.path));
}

export { ok };
