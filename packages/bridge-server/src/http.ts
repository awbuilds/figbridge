import { ZodError, type ZodType } from "zod";
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from "fastify";
import {
  BridgeError,
  isBridgeError,
  toBridgeErrorPayload,
  type ApiSuccess,
  type BridgeErrorPayload,
} from "@figbridge/shared";
import { bearerToken, verifyTokenHash } from "./auth.js";
import type { BridgeContext } from "./context.js";
import type { SessionRecord } from "./state.js";

declare module "fastify" {
  interface FastifyRequest {
    figbridgeSession?: SessionRecord;
    figbridgeCli?: boolean;
  }
}

const PLUGIN_PREFIX = "/v1/plugin/";
const FIGMA_ORIGIN_HOSTS = new Set(["www.figma.com", "figma.com"]);
const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export const PLUGIN_ALLOWED_HEADERS = [
  "Authorization",
  "Content-Type",
  "X-FigBridge-Artifact-Name",
  "X-FigBridge-Artifact-Kind",
  "X-FigBridge-Artifact-Mime",
].join(", ");

export function ok<T>(data: T, meta?: Record<string, unknown>): ApiSuccess<T> {
  return meta === undefined ? { ok: true, data } : { ok: true, data, meta };
}

export function parseInput<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw result.error;
  return result.data;
}

export function requestIdOf(request: FastifyRequest): string {
  return String(request.id);
}

export function requireCliToken(context: BridgeContext): preHandlerHookHandler {
  return async (request: FastifyRequest): Promise<void> => {
    const token = bearerToken(request.headers.authorization);
    if (token === null) {
      throw new BridgeError(
        "UNAUTHORIZED",
        "Missing bearer token. Read it from the CLI token file.",
      );
    }
    if (!verifyTokenHash(token, context.cliTokenHash)) {
      throw new BridgeError("UNAUTHORIZED", "The CLI token is not valid.");
    }
    request.figbridgeCli = true;
  };
}

export function requireSessionToken(context: BridgeContext): preHandlerHookHandler {
  return async (request: FastifyRequest): Promise<void> => {
    const token = bearerToken(request.headers.authorization);
    if (token === null) {
      throw new BridgeError("UNAUTHORIZED", "Missing plugin session token.");
    }
    const session = await context.registry.authenticateSession(token);
    request.figbridgeSession = session;
    await context.registry.touch(session);
  };
}

export function sessionOf(request: FastifyRequest): SessionRecord {
  const session = request.figbridgeSession;
  if (session === undefined) {
    throw new BridgeError("INTERNAL", "Plugin session missing after authentication.");
  }
  return session;
}

/** Loopback-only Host validation, applied to every route. */
export function isAllowedHostHeader(value: string | undefined): boolean {
  if (typeof value !== "string" || value.trim() === "") return false;
  const header = value.trim().toLowerCase();
  let hostname: string;
  if (header.startsWith("[")) {
    const end = header.indexOf("]");
    if (end === -1) return false;
    hostname = header.slice(0, end + 1);
  } else if (header.includes(":") && header.split(":").length === 2) {
    hostname = header.slice(0, header.indexOf(":"));
  } else {
    hostname = header;
  }
  return ALLOWED_HOSTS.has(hostname);
}

/** Figma plugin iframes send `null`, `https://www.figma.com` or no origin at all. */
export function isAllowedPluginOrigin(value: string | undefined): boolean {
  if (value === undefined) return true;
  const origin = value.trim();
  if (origin === "" || origin === "null") return true;
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && FIGMA_ORIGIN_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isPluginPath(url: string): boolean {
  return url.startsWith(PLUGIN_PREFIX);
}

export function applyPluginCors(reply: FastifyReply): void {
  reply
    .header("Access-Control-Allow-Origin", "*")
    .header("Access-Control-Allow-Headers", PLUGIN_ALLOWED_HEADERS)
    .header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    .header("Access-Control-Max-Age", "600")
    .header("Vary", "Origin");
}

export function registerGuards(app: FastifyInstance): void {
  app.addHook("onRequest", async (request, reply) => {
    if (!isAllowedHostHeader(request.headers.host)) {
      throw new BridgeError("FORBIDDEN", "Requests must target a loopback host.", {
        details: { allowedHosts: ["127.0.0.1", "localhost", "::1"] },
      });
    }

    if (!isPluginPath(request.url)) return;

    if (!isAllowedPluginOrigin(request.headers.origin)) {
      throw new BridgeError("FORBIDDEN", "Unexpected browser origin for a plugin route.", {
        details: { origin: request.headers.origin ?? null },
      });
    }
    applyPluginCors(reply);

    if (request.method === "OPTIONS") {
      await reply.code(204).send();
    }
  });
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    const requestId = requestIdOf(request);
    const { status, payload } = toHttpError(error, requestId);
    if (status >= 500) {
      request.log.error({ err: error, requestId }, "Request failed");
    } else if (status !== 404) {
      request.log.warn({ code: payload.code, requestId, status }, "Request rejected");
    }
    reply.code(status).type("application/json").send({ ok: false, error: payload });
  });

  app.setNotFoundHandler((request, reply) => {
    reply
      .code(404)
      .type("application/json")
      .send({
        ok: false,
        error: {
          code: "NOT_FOUND",
          message: "No such route.",
          details: { method: request.method, url: request.url },
          requestId: requestIdOf(request),
          retryable: false,
        },
      });
  });
}

function toHttpError(
  error: unknown,
  requestId: string,
): { status: number; payload: BridgeErrorPayload } {
  if (isBridgeError(error)) {
    return {
      status: error.httpStatus,
      payload: toBridgeErrorPayload(error, requestId),
    };
  }

  if (error instanceof ZodError) {
    return { status: 400, payload: toBridgeErrorPayload(error, requestId) };
  }

  const fastifyError = error as { statusCode?: number; code?: string; message?: string };
  const statusCode = typeof fastifyError.statusCode === "number" ? fastifyError.statusCode : 500;

  if (statusCode === 413 || fastifyError.code === "FST_ERR_CTP_BODY_TOO_LARGE") {
    return {
      status: 413,
      payload: {
        code: "BODY_TOO_LARGE",
        message: "The request body is larger than this route allows.",
        requestId,
        retryable: false,
      },
    };
  }
  if (statusCode === 429) {
    return {
      status: 429,
      payload: {
        code: "RATE_LIMITED",
        message: "Too many requests. Retry shortly.",
        requestId,
        retryable: true,
      },
    };
  }
  if (statusCode === 415 || fastifyError.code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") {
    return {
      status: 400,
      payload: {
        code: "VALIDATION_FAILED",
        message: "Unsupported request content type.",
        details: { code: fastifyError.code ?? null },
        requestId,
        retryable: false,
      },
    };
  }
  if (statusCode === 401) {
    return {
      status: 401,
      payload: {
        code: "UNAUTHORIZED",
        message: "Missing or invalid credentials.",
        requestId,
        retryable: false,
      },
    };
  }
  if (statusCode === 403) {
    return {
      status: 403,
      payload: {
        code: "FORBIDDEN",
        message: "The request was rejected by a security guard.",
        requestId,
        retryable: false,
      },
    };
  }
  if (statusCode >= 400 && statusCode < 500) {
    return {
      status: statusCode,
      payload: {
        code: "BAD_REQUEST",
        message: fastifyError.message ?? "The request could not be processed.",
        requestId,
        retryable: false,
      },
    };
  }

  return {
    status: 500,
    payload: {
      code: "INTERNAL",
      message: "Unexpected server error.",
      requestId,
      retryable: false,
    },
  };
}
