import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/**/*.loopback.test.ts"],
    server: {
      deps: {
        external: ["sqlite-vec"]
      }
    }
  }
});
