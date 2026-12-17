import { defineConfig } from "vitest/config";

// Runs vectorstore Q6 delegation against a real nodetool-daemon binary:
// NODETOOL_DAEMON_PATH, else native/daemon/build/server/nodetool-daemon.
export default defineConfig({
  test: {
    include: ["tests/**/*.loopback.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    server: {
      deps: {
        external: ["sqlite-vec"]
      }
    }
  }
});
