import type { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  ArtifactKindSchema,
  ArtifactIdSchema,
  BridgeError,
  ConnectRequestSchema,
  HeartbeatRequestSchema,
  JobIdSchema,
  JobResultMessageSchema,
  PairRequestSchema,
  PROTOCOL_VERSION,
  VERSION,
  type ConnectResponse,
  type HeartbeatResponse,
  type PairResponse,
  type ServerLimits,
} from "@figbridge/shared";
import { sanitizeFilename } from "@figbridge/shared/node";
import { receiveArtifactStream } from "../artifacts.js";
import type { BridgeContext } from "../context.js";
import { nowIso } from "@figbridge/shared/node";
import { parseInput, requireSessionToken, sessionOf } from "../http.js";

const PairParams = z.object({}).strict();
const JobParamsSchema = z.object({ jobId: JobIdSchema }).strict();
const UploadParamsSchema = z.object({ jobId: JobIdSchema, artifactId: ArtifactIdSchema }).strict();
const PollQuerySchema = z.object({ waitMs: z.coerce.number().int().min(0).optional() }).strict();

const UploadHeadersSchema = z
  .object({
    name: z.string().min(1).max(255),
    kind: ArtifactKindSchema,
    mime: z
      .string()
      .min(3)
      .max(128)
      .regex(/^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/),
  })
  .strict();

function mimeAllowedForKind(kind: string, mime: string): boolean {
  const normalized = mime.toLowerCase();
  switch (kind) {
    case "design":
    case "supplement":
      return normalized === "application/json";
    case "png":
      return normalized === "image/png";
    case "jpg":
      return normalized === "image/jpeg";
    case "svg":
      return normalized === "image/svg+xml";
    case "pdf":
      return normalized === "application/pdf";
    case "image":
    case "asset":
      return normalized.startsWith("image/") || normalized === "application/octet-stream";
    default:
      return normalized === "application/octet-stream";
  }
}

function limitsOf(context: BridgeContext): ServerLimits {
  return {
    pollTimeoutMs: context.config.timings.pollTimeoutMs,
    jobTimeoutMs: context.config.timings.jobTimeoutMs,
    maxArtifactBytes: context.config.limits.maxArtifactBytes,
    maxQueueSize: context.config.limits.maxQueueSize,
  };
}

function assertProtocolVersion(received: number): void {
  if (received !== PROTOCOL_VERSION) {
    throw new BridgeError("PROTOCOL_MISMATCH", "The plugin protocol version is not supported.", {
      details: { supportedVersion: PROTOCOL_VERSION, receivedVersion: received },
    });
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value[0];
  return undefined;
}

function rateLimitConfig(context: BridgeContext, max: number): Record<string, unknown> {
  if (!context.config.rateLimit.enabled) return {};
  return {
    config: {
      rateLimit: { max, timeWindow: context.config.rateLimit.timeWindowMs },
    },
  };
}

export function registerPluginRoutes(app: FastifyInstance, context: BridgeContext): void {
  const sessionAuth = requireSessionToken(context);

  app.post(
    "/v1/plugin/pair",
    rateLimitConfig(context, context.config.rateLimit.pluginPairMax),
    async (request, reply) => {
      parseInput(PairParams, request.params);
      const body = parseInput(PairRequestSchema, request.body ?? {});
      assertProtocolVersion(body.protocolVersion);

      await context.pairing.consume(body.code);
      const { device, token: deviceToken } = await context.registry.createDevice({
        ...(body.deviceName === undefined ? {} : { name: body.deviceName }),
        pluginVersion: body.pluginVersion,
      });
      const { session, token: sessionToken } = await context.registry.createSession({
        deviceId: device.id,
        document: body.document,
        pluginVersion: body.pluginVersion,
        ...(body.deviceName === undefined ? {} : { clientName: body.deviceName }),
      });

      const response: PairResponse = {
        protocolVersion: PROTOCOL_VERSION,
        serverVersion: VERSION,
        deviceId: device.id,
        deviceToken,
        session: { sessionId: session.id, sessionToken },
        limits: limitsOf(context),
      };
      return reply.header("Cache-Control", "no-store").code(200).send(response);
    },
  );

  app.post(
    "/v1/plugin/connect",
    rateLimitConfig(context, context.config.rateLimit.pluginConnectMax),
    async (request, reply) => {
      const body = parseInput(ConnectRequestSchema, request.body ?? {});
      assertProtocolVersion(body.protocolVersion);

      const device = await context.registry.authenticateDevice(body.deviceToken);
      const { session, token: sessionToken } = await context.registry.createSession({
        deviceId: device.id,
        document: body.document,
        pluginVersion: body.pluginVersion,
        clientName: device.name,
      });

      const response: ConnectResponse = {
        protocolVersion: PROTOCOL_VERSION,
        serverVersion: VERSION,
        session: { sessionId: session.id, sessionToken },
        limits: limitsOf(context),
      };
      return reply.header("Cache-Control", "no-store").code(200).send(response);
    },
  );

  app.post("/v1/plugin/disconnect", { preHandler: sessionAuth }, async (request) => {
    const session = sessionOf(request);
    await context.registry.revokeSession(session.id);
    return { ok: true, sessionId: session.id };
  });

  app.post("/v1/plugin/heartbeat", { preHandler: sessionAuth }, async (request) => {
    const body = parseInput(HeartbeatRequestSchema, request.body ?? {});
    const session = sessionOf(request);
    if (body.sessionId !== session.id) {
      throw new BridgeError("BAD_REQUEST", "The heartbeat session id does not match the token.", {
        details: { sessionId: body.sessionId },
      });
    }
    await context.registry.touch(session);
    const response: HeartbeatResponse = { ok: true, serverTime: nowIso() };
    return response;
  });

  app.get(
    "/v1/plugin/jobs",
    { preHandler: sessionAuth, config: { rateLimit: false } },
    async (request, reply) => {
      const query = parseInput(PollQuerySchema, request.query);
      const session = sessionOf(request);
      const waitMs = Math.max(
        context.config.timings.minPollTimeoutMs,
        Math.min(
          query.waitMs ?? context.config.timings.pollTimeoutMs,
          context.config.timings.maxPollTimeoutMs,
        ),
      );
      const job = await context.queue.takeJob(session.id, waitMs);
      if (job === null) return reply.code(204).send();
      return job;
    },
  );

  app.post<{ Params: { jobId: string; artifactId: string }; Body: Readable }>(
    "/v1/plugin/jobs/:jobId/artifacts/:artifactId",
    {
      preHandler: sessionAuth,
      bodyLimit: context.config.limits.maxArtifactBytes,
      ...rateLimitConfig(context, context.config.rateLimit.pluginUploadMax),
    },
    async (request, reply) => {
      const body = request.body;
      try {
        const params = parseInput(UploadParamsSchema, request.params);
        const session = sessionOf(request);
        const headers = parseInput(UploadHeadersSchema, {
          name: headerValue(request.headers["x-figbridge-artifact-name"]),
          kind: headerValue(request.headers["x-figbridge-artifact-kind"]),
          mime: headerValue(request.headers["x-figbridge-artifact-mime"]),
        });

        if (!mimeAllowedForKind(headers.kind, headers.mime)) {
          throw new BridgeError("VALIDATION_FAILED", "Artifact kind and MIME type do not match.", {
            details: { kind: headers.kind, mime: headers.mime },
          });
        }

        const contentType = headerValue(request.headers["content-type"])
          ?.split(";")[0]
          ?.trim()
          .toLowerCase();
        const accepted =
          contentType === "application/octet-stream" ||
          contentType === "application/pdf" ||
          (contentType?.startsWith("image/") ?? false);
        if (!accepted) {
          throw new BridgeError(
            "VALIDATION_FAILED",
            "Artifacts must be uploaded as application/octet-stream or an image type.",
            { details: { contentType: contentType ?? null } },
          );
        }

        context.queue.beginArtifact(session.id, params.jobId, params.artifactId);

        const name = sanitizeFilename(headers.name, { fallback: "artifact", maxLength: 120 });
        const tempPath = await context.cache.createTempPath(session.documentId);
        const received = await receiveArtifactStream(
          body,
          tempPath,
          context.config.limits.maxArtifactBytes,
        );
        await context.cache.commitArtifact({
          documentId: session.documentId,
          documentName: session.documentName,
          tempPath: received.tempPath,
          sha256: received.sha256,
          size: received.size,
          mime: headers.mime,
          kind: headers.kind,
          name,
        });
        try {
          context.queue.attachArtifact(session.id, params.jobId, {
            id: params.artifactId,
            name,
            kind: headers.kind,
            mime: headers.mime,
            size: received.size,
            sha256: received.sha256,
          });
        } catch (error) {
          request.log.warn(
            { jobId: params.jobId, artifactId: params.artifactId },
            "Artifact arrived after its job stopped running",
          );
          throw error;
        }

        return reply.code(200).send({
          ok: true,
          jobId: params.jobId,
          artifactId: params.artifactId,
          sha256: received.sha256,
          size: received.size,
        });
      } catch (error) {
        drain(request, body);
        throw error;
      }
    },
  );

  app.post<{ Params: { jobId: string } }>(
    "/v1/plugin/jobs/:jobId/result",
    {
      preHandler: sessionAuth,
      bodyLimit: context.config.limits.maxResultBytes,
      ...rateLimitConfig(context, context.config.rateLimit.pluginUploadMax),
    },
    async (request) => {
      const params = parseInput(JobParamsSchema, request.params);
      const message = parseInput(JobResultMessageSchema, request.body ?? {});
      if (message.jobId !== params.jobId) {
        throw new BridgeError("BAD_REQUEST", "The result job id does not match the route.", {
          details: { jobId: message.jobId },
        });
      }
      const session = sessionOf(request);
      const ack = context.queue.submitResult(session.id, message);
      return { ok: true, jobId: ack.jobId, status: ack.status };
    },
  );
}

function drain(request: { raw: { resume: () => void } }, body: unknown): void {
  if (body !== null && typeof body === "object" && typeof (body as Readable).read === "function") {
    (body as Readable).resume();
    return;
  }
  request.raw.resume();
}
