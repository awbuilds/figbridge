import fs from "node:fs/promises";
import {
  BridgeError,
  FIGBRIDGE_TOKEN_ENV,
  type BridgeErrorPayload,
  type CliMeta,
} from "@figbridge/shared";
import {
  getFigbridgePaths,
  resolveFigbridgeHome,
  type FigbridgePaths,
} from "@figbridge/shared/node";
import { ApiClient } from "./client/api.js";
import { normalizeServerUrl } from "./client/url.js";
import { CliBridgeError, describeUnknown, errorHint, errorPayload } from "./errors.js";
import { exitCodeForError, type ExitCode } from "./exit-codes.js";
import type { CliIo } from "./io.js";
import { Output } from "./output/index.js";
import { formatBytesHuman } from "./output/human.js";
import { bulletList } from "./output/human.js";
import { readRuntimeInfoSync } from "./util/runtime.js";

export interface GlobalOptions {
  json: boolean;
  quiet: boolean;
  server: string;
  session?: string;
  timeout: number;
  offline: boolean;
  force: boolean;
  color: boolean;
  verbose: boolean;
}

export interface RawGlobalOptions {
  json?: boolean;
  quiet?: boolean;
  server?: string;
  session?: string;
  timeout?: number | string;
  offline?: boolean;
  force?: boolean;
  color?: boolean;
  verbose?: boolean;
}

export class CliContext {
  readonly options: GlobalOptions;
  readonly home: string;
  readonly paths: FigbridgePaths;
  readonly out: Output;
  readonly meta: CliMeta = {};
  private readonly startedAt = Date.now();
  private apiClient: ApiClient | undefined;
  private tokenValue: string | undefined;
  private tokenLoaded = false;

  constructor(
    readonly io: CliIo,
    raw: RawGlobalOptions,
  ) {
    const home = resolveFigbridgeHome(io.env);
    const paths = getFigbridgePaths(home);
    const configuredServer = raw.server ?? io.env.FIGBRIDGE_SERVER_URL;
    const runtime =
      configuredServer === undefined || configuredServer.trim() === ""
        ? readRuntimeInfoSync(paths)
        : undefined;
    const server = normalizeServerUrl(
      configuredServer ?? (runtime === undefined ? undefined : `http://127.0.0.1:${runtime.port}`),
    );
    const timeout = typeof raw.timeout === "string" ? Number(raw.timeout) : (raw.timeout ?? 30_000);
    if (!Number.isFinite(timeout) || timeout <= 0) {
      throw new BridgeError(
        "VALIDATION_FAILED",
        "--timeout must be a positive number of milliseconds.",
      );
    }
    const json = raw.json === true;
    const color =
      raw.color !== false &&
      !json &&
      io.stdoutIsTTY &&
      io.env.NO_COLOR === undefined &&
      io.env.TERM !== "dumb";
    this.options = {
      json,
      quiet: raw.quiet === true,
      server,
      ...(raw.session === undefined ? {} : { session: raw.session }),
      timeout,
      offline: raw.offline === true,
      force: raw.force === true,
      color,
      verbose: raw.verbose === true,
    };
    this.home = home;
    this.paths = paths;
    this.out = new Output(io, { json, quiet: this.options.quiet, color });
    this.meta.server = server;
    if (this.options.session !== undefined) this.meta.sessionId = this.options.session;
  }

  get json(): boolean {
    return this.options.json;
  }

  async token(): Promise<string | undefined> {
    if (this.tokenLoaded) return this.tokenValue;
    this.tokenLoaded = true;
    const fromEnv = this.io.env[FIGBRIDGE_TOKEN_ENV]?.trim();
    if (fromEnv !== undefined && fromEnv.length > 0) {
      this.tokenValue = fromEnv;
      return this.tokenValue;
    }
    let stat: Awaited<ReturnType<typeof fs.stat>> | undefined;
    try {
      stat = await fs.stat(this.paths.cliToken);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return undefined;
      throw new BridgeError("INTERNAL", "Failed to read the CLI token file.", {
        details: { target: this.paths.cliToken },
        cause: error,
      });
    }
    if ((stat.mode & 0o077) !== 0) {
      this.out.warn(
        `${this.paths.cliToken} is readable by other users. Run: chmod 600 "${this.paths.cliToken}"`,
      );
    }
    try {
      const raw = await fs.readFile(this.paths.cliToken, "utf8");
      const token = raw.trim();
      if (token.length === 0) return undefined;
      this.tokenValue = token;
      return token;
    } catch (error) {
      throw new BridgeError("INTERNAL", "Failed to read the CLI token file.", {
        details: { target: this.paths.cliToken },
        cause: error,
      });
    }
  }

  async requireToken(): Promise<string> {
    const token = await this.token();
    if (token === undefined) {
      throw new CliBridgeError(
        "UNAUTHORIZED",
        "No CLI token found. Start the bridge once with `figbridge start` (or set FIGBRIDGE_TOKEN).",
      );
    }
    return token;
  }

  async api(): Promise<ApiClient> {
    if (this.apiClient !== undefined) return this.apiClient;
    const token = await this.requireToken();
    this.apiClient = new ApiClient({
      baseUrl: this.options.server,
      token,
      timeoutMs: this.options.timeout,
      ...(this.options.session === undefined ? {} : { sessionId: this.options.session }),
    });
    return this.apiClient;
  }

  healthClient(): ApiClient {
    return new ApiClient({ baseUrl: this.options.server, timeoutMs: 1_500 });
  }

  setSource(source: "live" | "cache"): void {
    this.meta.source = source;
    this.meta.cached = source === "cache";
  }

  debug(message: string): void {
    if (!this.options.verbose || this.options.quiet) return;
    this.out.progress(`[debug] ${message}`);
  }

  buildMeta(): CliMeta {
    const meta: CliMeta = { ...this.meta, durationMs: Date.now() - this.startedAt };
    meta.server = this.options.server;
    return meta;
  }

  emitSuccess<T>(data: T): void {
    this.out.emitSuccess(data, this.buildMeta());
  }

  /** Writes the failure (JSON or human) and returns the matching exit code. */
  reportError(error: unknown): ExitCode {
    const payload = errorPayload(error);
    const meta = this.buildMeta();
    if (this.options.json) {
      this.out.emitFailure(payload, meta);
    } else {
      const label = this.out.colors.red("error");
      this.out.error(`${label} ${payload.code}: ${payload.message}`);
      this.writeErrorDetails(payload);
    }
    const hint = errorHint(payload.code);
    if (hint !== undefined) this.out.error(this.out.colors.dim(`hint: ${hint}`));
    const suggestions = payload.details?.suggestions;
    if (Array.isArray(suggestions) && suggestions.length > 0) {
      this.out.error(
        bulletList(suggestions.filter((entry): entry is string => typeof entry === "string")),
      );
    }
    if (payload.requestId !== undefined) {
      this.out.error(this.out.colors.dim(`request: ${payload.requestId}`));
    }
    if (this.options.verbose && !(error instanceof BridgeError)) {
      this.out.error(this.out.colors.dim(describeUnknown(error)));
    }
    return exitCodeForError(error);
  }

  private writeErrorDetails(payload: BridgeErrorPayload): void {
    const issues = payload.details?.issues;
    if (Array.isArray(issues)) {
      for (const issue of issues) {
        if (typeof issue === "object" && issue !== null) {
          const record = issue as Record<string, unknown>;
          const path = typeof record.path === "string" ? record.path : "";
          const message = typeof record.message === "string" ? record.message : "invalid";
          this.out.error(`  ${path.length > 0 ? `${path}: ` : ""}${message}`);
        }
      }
    }
  }

  formatBytes(bytes: number): string {
    return formatBytesHuman(bytes);
  }
}
