import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PROTOCOL_VERSION } from "@figbridge/shared";
import { directorySize, ensureFigbridgeLayout } from "@figbridge/shared/node";
import type { Command } from "commander";
import { ApiClient } from "../client/api.js";
import { hostForUrl, portForUrl } from "../client/url.js";
import type { CliContext } from "../context.js";
import { formatBytesHuman } from "../output/human.js";
import { isDirectory, pathExists } from "../util/paths.js";
import { contextFor, type CommandDeps } from "./shared.js";

export type DoctorStatus = "pass" | "warn" | "fail";

export interface DoctorCheck {
  id: string;
  label: string;
  status: DoctorStatus;
  message: string;
  fix?: string;
}

const REQUIRED_NODE: [number, number, number] = [22, 23, 4];
const MIN_FREE_BYTES = 200 * 1024 * 1024;

function parseVersion(value: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(value);
  if (match === null) return [0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function versionAtLeast(
  actual: [number, number, number],
  required: [number, number, number],
): boolean {
  for (let index = 0; index < 3; index += 1) {
    const left = actual[index] ?? 0;
    const right = required[index] ?? 0;
    if (left > right) return true;
    if (left < right) return false;
  }
  return true;
}

async function probePort(host: string, port: number): Promise<"open" | "closed"> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const finish = (result: "open" | "closed"): void => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(500, () => finish("closed"));
    socket.once("connect", () => finish("open"));
    socket.once("error", () => finish("closed"));
  });
}

async function findPluginManifest(ctx: CliContext): Promise<string | undefined> {
  const override = ctx.io.env.FIGBRIDGE_PLUGIN_MANIFEST?.trim();
  if (override !== undefined && override.length > 0) {
    const resolved = path.resolve(ctx.io.cwd, override);
    return (await pathExists(resolved)) ? resolved : undefined;
  }
  let current = path.resolve(ctx.io.cwd);
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = path.join(current, "packages", "figma-plugin", "manifest.json");
    if (await pathExists(candidate)) return candidate;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

async function figmaDesktopPresent(): Promise<{ found: boolean; detail: string }> {
  const platform = process.platform;
  const candidates: string[] = [];
  if (platform === "darwin") {
    candidates.push("/Applications/Figma.app", path.join(os.homedir(), "Applications/Figma.app"));
  } else if (platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    const programFiles = process.env.ProgramFiles;
    if (local !== undefined) candidates.push(path.join(local, "Figma", "Figma.exe"));
    if (programFiles !== undefined) {
      candidates.push(path.join(programFiles, "Figma", "Figma.exe"));
    }
  } else {
    return { found: false, detail: `Automatic Figma detection is not supported on ${platform}.` };
  }
  for (const candidate of candidates) {
    if (await pathExists(candidate)) return { found: true, detail: candidate };
  }
  return {
    found: false,
    detail: `Figma Desktop was not found in the usual locations (${candidates.join(", ")}).`,
  };
}

function check(
  id: string,
  label: string,
  status: DoctorStatus,
  message: string,
  fix?: string,
): DoctorCheck {
  return { id, label, status, message, ...(fix === undefined ? {} : { fix }) };
}

export async function runDoctorChecks(ctx: CliContext): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];

  const nodeVersion = parseVersion(process.versions.node);
  checks.push(
    versionAtLeast(nodeVersion, REQUIRED_NODE)
      ? check("node", "Node.js", "pass", `v${process.versions.node} (requires >=22.23.4)`)
      : check(
          "node",
          "Node.js",
          "fail",
          `v${process.versions.node} is too old; FigBridge requires >=22.23.4.`,
          "Install Node 22.23.4 or newer.",
        ),
  );

  const homeExists = await pathExists(ctx.home);
  if (!homeExists) {
    checks.push(
      check(
        "home",
        "FigBridge home",
        "warn",
        `${ctx.home} does not exist yet; it is created by 'figbridge start'.`,
        "Run: figbridge start",
      ),
    );
  } else {
    try {
      const stat = await fs.stat(ctx.home);
      const open = (stat.mode & 0o077) !== 0;
      checks.push(
        open
          ? check(
              "home",
              "FigBridge home",
              "warn",
              `${ctx.home} is readable by other users.`,
              `chmod 700 "${ctx.home}"`,
            )
          : check("home", "FigBridge home", "pass", ctx.home),
      );
    } catch (error) {
      checks.push(
        check(
          "home",
          "FigBridge home",
          "fail",
          `Cannot inspect ${ctx.home}: ${error instanceof Error ? error.message : String(error)}`,
          `Check permissions on ${ctx.home}.`,
        ),
      );
    }
  }

  const tokenExists = await pathExists(ctx.paths.cliToken);
  if (!tokenExists) {
    checks.push(
      check(
        "token",
        "CLI token",
        "warn",
        "No CLI token file yet; it is created when the bridge starts.",
        "Run: figbridge start",
      ),
    );
  } else {
    try {
      const stat = await fs.stat(ctx.paths.cliToken);
      const open = (stat.mode & 0o077) !== 0;
      checks.push(
        open
          ? check(
              "token",
              "CLI token",
              "warn",
              `${ctx.paths.cliToken} permissions are too open (${(stat.mode & 0o777).toString(8)}).`,
              `chmod 600 "${ctx.paths.cliToken}"`,
            )
          : check("token", "CLI token", "pass", `Present with mode 0600 at ${ctx.paths.cliToken}`),
      );
    } catch (error) {
      checks.push(
        check(
          "token",
          "CLI token",
          "fail",
          `Cannot inspect the CLI token: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
  }

  let health: Awaited<ReturnType<ApiClient["health"]>> | undefined;
  try {
    health = await new ApiClient({ baseUrl: ctx.options.server }).health({ timeoutMs: 1_500 });
    checks.push(
      check(
        "server",
        "Bridge server",
        "pass",
        `${ctx.options.server} responded with version ${health.version}`,
      ),
    );
  } catch (error) {
    checks.push(
      check(
        "server",
        "Bridge server",
        "fail",
        `${ctx.options.server} is not responding: ${error instanceof Error ? error.message : String(error)}`,
        "Run: figbridge start",
      ),
    );
  }

  const port = portForUrl(ctx.options.server);
  const host = hostForUrl(ctx.options.server);
  if (health !== undefined) {
    checks.push(
      check("port", "Loopback port", "pass", `${host}:${port} is accepting connections.`),
    );
  } else {
    const state = await probePort(host, port);
    if (state === "open") {
      checks.push(
        check(
          "port",
          "Loopback port",
          "fail",
          `Port ${port} is in use, but it did not answer as a FigBridge server.`,
          `Check what is listening: lsof -nP -iTCP:${port} -sTCP:LISTEN`,
        ),
      );
    } else {
      checks.push(
        check(
          "port",
          "Loopback port",
          "warn",
          `Port ${port} is free (the bridge is not running).`,
          "Run: figbridge start",
        ),
      );
    }
  }

  const manifestPath = await findPluginManifest(ctx);
  if (manifestPath === undefined) {
    checks.push(
      check(
        "plugin-manifest",
        "Figma plugin",
        "warn",
        "No packages/figma-plugin/manifest.json was found from this directory.",
        "Set FIGBRIDGE_PLUGIN_MANIFEST to the manifest path if you develop the plugin elsewhere.",
      ),
    );
  } else {
    try {
      const raw = await fs.readFile(manifestPath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      const manifest =
        parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {};
      const main = typeof manifest.main === "string" ? manifest.main : undefined;
      const ui = typeof manifest.ui === "string" ? manifest.ui : undefined;
      const dir = path.dirname(manifestPath);
      const missing: string[] = [];
      if (main !== undefined && !(await pathExists(path.join(dir, main)))) missing.push(main);
      if (ui !== undefined && !(await pathExists(path.join(dir, ui)))) missing.push(ui);
      const network = manifest.networkAccess;
      const domains =
        network !== null && typeof network === "object" && !Array.isArray(network)
          ? (network as Record<string, unknown>).devAllowedDomains
          : undefined;
      const allowed = Array.isArray(domains)
        ? domains.filter((entry): entry is string => typeof entry === "string")
        : [];
      const serverAllowed = allowed.some(
        (entry) => entry === ctx.options.server || entry.replace(/\/$/, "") === ctx.options.server,
      );
      if (missing.length > 0) {
        checks.push(
          check(
            "plugin-manifest",
            "Figma plugin",
            "warn",
            `Manifest found at ${manifestPath}, but built files are missing: ${missing.join(", ")}.`,
            "Run: npm run build:plugin",
          ),
        );
      } else if (!serverAllowed) {
        checks.push(
          check(
            "plugin-manifest",
            "Figma plugin",
            "warn",
            `Manifest does not allow ${ctx.options.server} in networkAccess.devAllowedDomains.`,
            `Add "${ctx.options.server}" to packages/figma-plugin/manifest.json.`,
          ),
        );
      } else {
        checks.push(
          check(
            "plugin-manifest",
            "Figma plugin",
            "pass",
            `Manifest and built files are present, allowing ${ctx.options.server}.`,
          ),
        );
      }
    } catch (error) {
      checks.push(
        check(
          "plugin-manifest",
          "Figma plugin",
          "fail",
          `Cannot parse ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
  }

  const figma = await figmaDesktopPresent();
  checks.push(
    figma.found
      ? check("figma-desktop", "Figma Desktop", "pass", figma.detail)
      : check("figma-desktop", "Figma Desktop", "warn", figma.detail),
  );

  let status: Awaited<ReturnType<ApiClient["status"]>> | undefined;
  if (health !== undefined) {
    try {
      const api = await ctx.api();
      status = await api.status();
    } catch (error) {
      checks.push(
        check(
          "protocol",
          "Protocol",
          "warn",
          `Could not read server status: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
  }

  if (health !== undefined) {
    const protocol = health.protocolVersion ?? status?.protocolVersion;
    if (protocol === undefined) {
      checks.push(
        check("protocol", "Protocol", "warn", "The server did not report its protocol version."),
      );
    } else if (protocol === PROTOCOL_VERSION) {
      checks.push(check("protocol", "Protocol", "pass", `Protocol v${protocol} matches the CLI.`));
    } else {
      checks.push(
        check(
          "protocol",
          "Protocol",
          "fail",
          `Server protocol v${protocol} does not match CLI protocol v${PROTOCOL_VERSION}.`,
          "Update the whole FigBridge workspace and restart the bridge.",
        ),
      );
    }
  }

  if (status !== undefined) {
    const online = status.sessions.filter((session) => session.state === "online").length;
    if (online > 0) {
      checks.push(check("sessions", "Plugin sessions", "pass", `${online} online session(s).`));
    } else {
      checks.push(
        check(
          "sessions",
          "Plugin sessions",
          "warn",
          "No plugin session is online.",
          "Run: figbridge connect",
        ),
      );
    }
  } else if (health !== undefined) {
    checks.push(
      check(
        "sessions",
        "Plugin sessions",
        "warn",
        "Session status is unavailable without a CLI token.",
        "Run: figbridge start, then figbridge connect",
      ),
    );
  }

  try {
    if (!(await pathExists(ctx.home))) await ensureFigbridgeLayout(ctx.home);
    const bytes = await directorySize(path.join(ctx.home, "cache"));
    checks.push(
      check(
        "cache",
        "Cache",
        "pass",
        `${formatBytesHuman(bytes)} at ${path.join(ctx.home, "cache")}`,
      ),
    );
  } catch (error) {
    checks.push(
      check(
        "cache",
        "Cache",
        "warn",
        `Could not measure the cache: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  }

  try {
    const stat = await fs.statfs((await isDirectory(ctx.home)) ? ctx.home : ctx.io.cwd);
    const free = Number(stat.bavail) * Number(stat.bsize);
    checks.push(
      free < MIN_FREE_BYTES
        ? check(
            "disk",
            "Disk space",
            "fail",
            `Only ${formatBytesHuman(free)} free.`,
            "Free at least 200 MB before exporting.",
          )
        : check("disk", "Disk space", "pass", `${formatBytesHuman(free)} free.`),
    );
  } catch (error) {
    checks.push(
      check(
        "disk",
        "Disk space",
        "warn",
        `Could not read free disk space: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  }

  return checks;
}

export function registerDoctor(program: Command, deps: CommandDeps): void {
  program
    .command("doctor")
    .description("Check the local environment, server, plugin and cache.")
    .option("--verbose", "Show additional repair context.", false)
    .action(async (options: { verbose?: boolean }, command: Command) => {
      const ctx = contextFor(command, deps);
      const checks = await runDoctorChecks(ctx);
      const summary = {
        pass: checks.filter((entry) => entry.status === "pass").length,
        warn: checks.filter((entry) => entry.status === "warn").length,
        fail: checks.filter((entry) => entry.status === "fail").length,
      };
      ctx.out.detail(ctx.out.colors.bold("FigBridge doctor"));
      ctx.out.detail("");
      for (const entry of checks) {
        const label =
          entry.status === "pass"
            ? ctx.out.colors.green("OK  ")
            : entry.status === "warn"
              ? ctx.out.colors.yellow("WARN")
              : ctx.out.colors.red("FAIL");
        ctx.out.detail(`${label} ${entry.label.padEnd(16)} ${entry.message}`);
        if ((entry.status !== "pass" || options.verbose === true) && entry.fix !== undefined) {
          ctx.out.detail(`     ${ctx.out.colors.dim(`fix: ${entry.fix}`)}`);
        }
      }
      ctx.out.detail("");
      ctx.out.detail(
        `${summary.pass} passed, ${summary.warn} warning(s), ${summary.fail} failure(s).`,
      );
      ctx.emitSuccess(checks);
      deps.exit(summary.fail > 0 ? 1 : 0);
      return;
    });
}
