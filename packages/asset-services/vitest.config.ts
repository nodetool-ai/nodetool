import { defineConfig } from "vitest/config";

// The loopback suite needs a built nodetool-daemon. It runs with `npm run test:loopback`.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/**/*.loopback.test.ts"]
  }
});
