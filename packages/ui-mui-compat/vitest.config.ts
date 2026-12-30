import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    conditions: ["nodetool-dev"]
  },
  test: {
    environment: "jsdom"
  }
});
