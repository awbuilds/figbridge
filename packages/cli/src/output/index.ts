import { createColors } from "picocolors";
import type { BridgeErrorPayload, CliMeta } from "@figbridge/shared";
import type { CliIo } from "../io.js";
import { failureEnvelope, serializeEnvelope, successEnvelope } from "./json.js";
import type { Colors } from "./table.js";

export interface OutputOptions {
  json: boolean;
  quiet: boolean;
  color: boolean;
}

export class Output {
  readonly colors: Colors;

  constructor(
    readonly io: CliIo,
    readonly options: OutputOptions,
  ) {
    this.colors = createColors(options.color);
  }

  private write(stream: "stdout" | "stderr", text: string): void {
    this.io[stream].write(text.endsWith("\n") ? text : `${text}\n`);
  }

  /** Human output on stdout. Suppressed by --json and --quiet. */
  info(message: string): void {
    if (this.options.json || this.options.quiet) return;
    this.write("stdout", message);
  }

  success(message: string): void {
    if (this.options.json || this.options.quiet) return;
    this.write("stdout", `${this.colors.green("OK")} ${message}`);
  }

  detail(message: string): void {
    if (this.options.json || this.options.quiet) return;
    this.write("stdout", message);
  }

  /** Warnings always go to stderr so stdout stays machine-readable. */
  warn(message: string): void {
    this.write("stderr", `${this.colors.yellow("warning")} ${message}`);
  }

  /** Progress always goes to stderr and respects --quiet. */
  progress(message: string): void {
    if (this.options.quiet) return;
    this.write("stderr", this.colors.dim(message));
  }

  error(message: string): void {
    this.write("stderr", message);
  }

  emitSuccess<T>(data: T, meta: CliMeta | undefined): void {
    if (!this.options.json) return;
    this.write("stdout", serializeEnvelope(successEnvelope(data, meta)));
  }

  emitFailure(error: BridgeErrorPayload, meta: CliMeta | undefined): void {
    this.write("stdout", serializeEnvelope(failureEnvelope(error, meta)));
  }
}
