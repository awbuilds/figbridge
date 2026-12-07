import { createInterface } from "node:readline/promises";
import { BridgeError } from "@figbridge/shared";
import type { CliContext } from "../context.js";

export async function confirmAction(
  ctx: CliContext,
  question: string,
  options: { yes?: boolean; destructive?: boolean } = {},
): Promise<boolean> {
  if (options.yes === true) return true;
  if (!ctx.io.stdinIsTTY) {
    throw new BridgeError(
      "BAD_REQUEST",
      "Confirmation is required but stdin is not a terminal. Pass --yes to continue.",
      { details: { question } },
    );
  }
  const rl = createInterface({ input: ctx.io.stdin, output: ctx.io.stderr });
  try {
    const answer = await rl.question(
      `${question} ${options.destructive === true ? "[y/N]" : "[y/N]"} `,
    );
    const normalized = answer.trim().toLowerCase();
    return normalized === "y" || normalized === "yes";
  } finally {
    rl.close();
  }
}
