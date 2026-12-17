import { defineConfig } from "vitest/config";

// The loopback suite needs a built nodetool-daemon and dist/sidecar.mjs. It
// runs with `npm run test:loopback`.
export default defineConfig({
  ssr: { resolve: { conditions: ["nodetool-dev"] } },
  test: { include: ["tests/**/*.test.ts"], exclude: ["tests/**/*.loopback.test.ts"] }
});
