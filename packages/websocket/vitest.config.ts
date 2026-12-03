import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@nodetool-ai\/models\/(reads|documents|secret|db-sqlite)$/,
        replacement: "@nodetool-ai/models"
      }
    ]
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["./tests/setup.ts"],
    testTimeout: 30000
  }
});
