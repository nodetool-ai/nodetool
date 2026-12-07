import { defineConfig } from "vitest/config";

// Runs the store against a real nodetool-daemon: NODETOOL_DAEMON_PATH, else
// native/daemon/build/server/nodetool-daemon. The client resolves to its
// source, so the suite needs no build of the workspace packages.
export default defineConfig({
  ssr: { resolve: { conditions: ["nodetool-dev"] } },
  test: { include: ["tests/**/*.loopback.test.ts"], testTimeout: 60_000, hookTimeout: 60_000 }
});
