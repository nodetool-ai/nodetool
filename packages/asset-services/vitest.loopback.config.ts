import { defineConfig } from "vitest/config";

// Runs DaemonAssetBackend against a real nodetool-daemon binary:
// NODETOOL_DAEMON_PATH, else native/daemon/build-release/server/nodetool-daemon
// or native/daemon/build/server/nodetool-daemon.
export default defineConfig({
  ssr: { resolve: { conditions: ["nodetool-dev"] } },
  test: {
    include: ["tests/**/*.loopback.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000
  }
});
