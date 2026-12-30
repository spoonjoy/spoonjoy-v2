import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      main: "./test/prisma-engine/worker.ts",
      wrangler: { configPath: "./wrangler.workers-test.json" },
    }),
  ],
  resolve: {
    alias: {
      ".prisma/client/default": new URL("../../node_modules/.prisma/client/wasm.js", import.meta.url).pathname,
    },
  },
  test: {
    include: ["test/prisma-engine/*.test.ts"],
    isolate: true,
    maxWorkers: 1,
  },
});
