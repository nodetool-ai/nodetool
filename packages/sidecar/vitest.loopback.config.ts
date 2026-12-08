import { defineConfig } from "vitest/config";

// Runs dist/sidecar.mjs against a real nodetool-daemon: NODETOOL_DAEMON_PATH,
// else native/daemon/build/server/nodetool-daemon. Run `npm run bundle` first.
// The daemon client of the test resolves to its source.
export default defineConfig({
  ssr: { resolve: { conditions: ["nodetool-dev"] } },
  test: { include: ["tests/**/*.loopback.test.ts"], testTimeout: 60_000, hookTimeout: 60_000 }
});
