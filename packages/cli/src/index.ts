#!/usr/bin/env node
import { runCli } from "./cli.js";
import { EXIT } from "./exit-codes.js";

async function main(): Promise<void> {
  try {
    const code = await runCli(process.argv.slice(2));
    process.exitCode = code;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`error: ${message}\n`);
    process.exitCode = EXIT.GENERAL;
  }
}

await main();
