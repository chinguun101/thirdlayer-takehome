import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const fromRoot = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  // Resolve workspace packages to their source so tests run without a build step.
  resolve: {
    alias: {
      "@thirdlayer/sdk": fromRoot("./packages/sdk/src/index.ts"),
      "@thirdlayer/client": fromRoot("./packages/client/src/index.ts"),
      "@thirdlayer/server": fromRoot("./packages/server/src/index.ts"),
    },
  },
  test: {
    include: ["packages/**/*.test.ts", "examples/**/*.test.ts"],
    passWithNoTests: true,
    testTimeout: 20_000,
    hookTimeout: 30_000,
    // DB-backed tests share one Postgres; run files serially to keep them deterministic.
    fileParallelism: false,
  },
});
