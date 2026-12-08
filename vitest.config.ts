import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./ui/src", import.meta.url)) } },
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    include: ["test/*.test.ts", "ui/src/*.test.tsx"],
    globalSetup: ["./test/setup/workflow-bundle.ts"],
    setupFiles: ["./test/setup/use-workflow-bundle.ts"],
    maxWorkers: process.env.CI ? 3 : 4,
    // Use one package instance for the worker and bundled agent files so their shared runtime symbols
    // resolve identically.
    server: { deps: { external: [/\/dist\//] } },
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
