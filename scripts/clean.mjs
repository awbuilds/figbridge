import { rm } from "node:fs/promises";
import path from "node:path";

const roots = [
  "packages/shared/dist",
  "packages/bridge-server/dist",
  "packages/cli/dist",
  "packages/figma-plugin/dist",
  "website/dist",
  "website/.astro",
  "coverage",
  "test-results",
];

for (const relative of roots) {
  const target = path.resolve(import.meta.dirname, "..", relative);
  try {
    await rm(target, { recursive: true, force: true });
    console.log(`removed ${relative}`);
  } catch (error) {
    console.error(
      `failed to remove ${relative}: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
