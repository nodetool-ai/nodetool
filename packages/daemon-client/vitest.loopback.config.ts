import { defineConfig } from "vitest/config";

// Runs the client against a real nodetool-daemon: NODETOOL_DAEMON_PATH, else
// native/daemon/build/server/nodetool-daemon.
export default defineConfig({
  test: { include: ["tests/**/*.loopback.test.ts"], testTimeout: 60_000, hookTimeout: 60_000 }
});
