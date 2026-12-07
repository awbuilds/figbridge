import type { FastifyServerOptions } from "fastify";
import type { TransportTargetOptions } from "pino";

export interface LoggerSettings {
  enabled: boolean;
  level: string;
  pretty: boolean;
  file: string;
}

/**
 * Secrets that must never reach the log file. Fastify's default serializers
 * already omit request bodies, so header redaction covers the token surface.
 */
export const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers['set-cookie']",
  "res.headers['set-cookie']",
];

/**
 * Builds the Fastify/pino logger option. Logs always go to the configured file;
 * stdout is added as a second destination. `pino-pretty` is only used when the
 * caller explicitly asks for it, so pretty printing is never required at runtime.
 */
export function buildLoggerOptions(settings: LoggerSettings): FastifyServerOptions["logger"] {
  if (!settings.enabled) return false;

  const targets: TransportTargetOptions[] = [
    {
      target: "pino/file",
      level: settings.level,
      options: { destination: settings.file, mkdir: true, sync: false },
    },
  ];

  if (settings.pretty) {
    targets.push({
      target: "pino-pretty",
      level: settings.level,
      options: {
        destination: 1,
        colorize: false,
        translateTime: "SYS:standard",
        ignore: "pid,hostname",
        singleLine: false,
      },
    });
  } else {
    targets.push({ target: "pino/file", level: settings.level, options: { destination: 1 } });
  }

  return {
    level: settings.level,
    redact: { paths: REDACT_PATHS, censor: "[redacted]" },
    transport: { targets },
  };
}
