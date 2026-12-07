import { BridgeError, VERSION } from "@figbridge/shared";
import { Command, CommanderError } from "commander";
import { registerCache } from "./commands/cache.js";
import { registerComponents } from "./commands/components.js";
import { registerConnect } from "./commands/connect.js";
import { registerDisconnect } from "./commands/disconnect.js";
import { registerDoctor } from "./commands/doctor.js";
import { registerDocument } from "./commands/document.js";
import { registerExport } from "./commands/export.js";
import { registerExportAll } from "./commands/export-all.js";
import { registerExportPage } from "./commands/export-page.js";
import { registerExportScreen } from "./commands/export-screen.js";
import { registerInspect } from "./commands/inspect.js";
import { registerNode } from "./commands/node.js";
import { registerPages } from "./commands/pages.js";
import { registerScreenshot } from "./commands/screenshot.js";
import { registerScreens } from "./commands/screens.js";
import { registerSearch } from "./commands/search.js";
import { registerSelection } from "./commands/selection.js";
import { registerSessions } from "./commands/sessions.js";
import { registerStart } from "./commands/start.js";
import { registerStatus } from "./commands/status.js";
import { registerStop } from "./commands/stop.js";
import { registerTokens } from "./commands/tokens.js";
import { CliContext, type RawGlobalOptions } from "./context.js";
import { errorPayload } from "./errors.js";
import { EXIT, exitCodeForError } from "./exit-codes.js";
import { defaultIo, type CliIo } from "./io.js";
import { failureEnvelope, serializeEnvelope } from "./output/json.js";
import { bulletList } from "./output/human.js";

export interface RunOptions {
  io?: CliIo;
}

function reportFallback(io: CliIo, raw: RawGlobalOptions, error: unknown): number {
  const payload = errorPayload(error);
  if (raw.json === true) {
    io.stdout.write(serializeEnvelope(failureEnvelope(payload, {})));
  } else {
    io.stderr.write(`error ${payload.code}: ${payload.message}\n`);
    const suggestions = payload.details?.suggestions;
    if (Array.isArray(suggestions)) {
      const printable = suggestions.filter((entry): entry is string => typeof entry === "string");
      if (printable.length > 0) io.stderr.write(`${bulletList(printable)}\n`);
    }
  }
  return exitCodeForError(error);
}

const GLOBAL_BOOLEAN_OPTIONS = new Set([
  "--json",
  "--quiet",
  "--offline",
  "--force",
  "--no-color",
  "--verbose",
]);
const GLOBAL_VALUE_OPTIONS = new Set(["--server", "--session", "--timeout"]);

/**
 * Commander only reliably parses global options before the subcommand. Users
 * reasonably write "figbridge document --offline", so hoist known globals to
 * the front before parsing.
 */
export function hoistGlobalOptions(argv: readonly string[]): string[] {
  const front: string[] = [];
  const rest: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) continue;
    if (token === "--") {
      rest.push(...argv.slice(index));
      break;
    }
    const separator = token.startsWith("--") ? token.indexOf("=") : -1;
    const name = separator === -1 ? token : token.slice(0, separator);
    if (GLOBAL_BOOLEAN_OPTIONS.has(name)) {
      front.push(token);
      continue;
    }
    if (GLOBAL_VALUE_OPTIONS.has(name)) {
      front.push(token);
      if (separator === -1 && index + 1 < argv.length) {
        const value = argv[index + 1];
        if (value !== undefined) {
          front.push(value);
          index += 1;
        }
      }
      continue;
    }
    rest.push(token);
  }
  return [...front, ...rest];
}

export function createProgram(io: CliIo, state: { exitCode: number } = { exitCode: 0 }): Command {
  const program = new Command("figbridge");
  program
    .description("Read Figma designs locally through a paired development plugin.")
    .version(VERSION, "-V, --version", "Print the FigBridge version.")
    .option("--json", "Print a single JSON envelope on stdout.", false)
    .option("--quiet", "Suppress non-error human output.", false)
    .option("--server <url>", "Bridge server URL (default http://127.0.0.1:3846).")
    .option("--session <id>", "Use a specific plugin session.")
    .option("--timeout <ms>", "Per-request timeout in milliseconds.", (value) => Number(value))
    .option("--offline", "Read only cached data; never contact the live plugin.", false)
    .option("--force", "Overwrite outputs, ignore manifests and bypass file skips.", false)
    .option("--no-color", "Disable ANSI colours.")
    .option("--verbose", "Print additional diagnostics to stderr.", false)
    .showHelpAfterError()
    .showSuggestionAfterError();

  program.exitOverride();
  program.configureOutput({
    writeOut: (text) => io.stdout.write(text),
    writeErr: (text) => io.stderr.write(text),
    outputError: (text, write) => write(text),
  });

  const deps = {
    io,
    createContext: (raw: RawGlobalOptions): CliContext => new CliContext(io, raw),
    exit: (code: number): void => {
      state.exitCode = code;
    },
  };

  registerStart(program, deps);
  registerStop(program, deps);
  registerStatus(program, deps);
  registerDoctor(program, deps);
  registerConnect(program, deps);
  registerDisconnect(program, deps);
  registerSessions(program, deps);
  registerDocument(program, deps);
  registerPages(program, deps);
  registerScreens(program, deps);
  registerSelection(program, deps);
  registerNode(program, deps);
  registerInspect(program, deps);
  registerScreenshot(program, deps);
  registerExport(program, deps);
  registerExportScreen(program, deps);
  registerExportPage(program, deps);
  registerExportAll(program, deps);
  registerTokens(program, deps);
  registerComponents(program, deps);
  registerSearch(program, deps);
  registerCache(program, deps);

  return program;
}

/** Runs the CLI without calling process.exit, so it can be tested in-process. */
export async function runCli(argv: string[], options: RunOptions = {}): Promise<number> {
  const io = options.io ?? defaultIo();
  const state = { exitCode: EXIT.OK };
  const program = createProgram(io, state);
  const normalized = hoistGlobalOptions(argv);
  if (normalized.length === 0) {
    io.stdout.write(program.helpInformation());
    return EXIT.USAGE;
  }

  try {
    await program.parseAsync(normalized, { from: "user" });
    return state.exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      if (
        error.code === "commander.help" ||
        error.code === "commander.helpDisplayed" ||
        error.code === "commander.version" ||
        error.exitCode === 0
      ) {
        return EXIT.OK;
      }
      return EXIT.USAGE;
    }
    try {
      const ctx = new CliContext(io, program.opts() as RawGlobalOptions);
      return ctx.reportError(error);
    } catch (contextError) {
      if (error instanceof BridgeError || contextError instanceof Error) {
        return reportFallback(io, program.opts() as RawGlobalOptions, error);
      }
      return EXIT.GENERAL;
    }
  }
}
