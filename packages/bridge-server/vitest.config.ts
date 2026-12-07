import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const sharedIndex = fileURLToPath(new URL("../shared/src/index.ts", import.meta.url));
const sharedNode = fileURLToPath(new URL("../shared/src/node.ts", import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: "@figbridge/shared/node", replacement: sharedNode },
      { find: /^@figbridge\/shared$/, replacement: sharedIndex },
    ],
  },
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: "forks",
  },
});
