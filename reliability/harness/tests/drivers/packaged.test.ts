/**
 * `PackagedDriver` test — boots the staged backend bundle's `server.mjs` and
 * runs a journey against it over the real WS protocol. EXPENSIVE (staging
 * alone takes minutes, and this test also boots a whole Node process), so
 * it's opt-in behind `RELIABILITY_PACKAGED=1` — same gating rationale as
 * `backend:smoke`'s own CI leg.
 *
 * `RELIABILITY_PACKAGED=1 npx vitest run tests/drivers/packaged.test.ts` from
 * `reliability/harness/`. Assumes a bundle is already staged at
 * `electron/backend-bundle` (`npm run prepare-backend --workspace=electron`,
 * or `stageBackendBundle()`) — staging itself is not re-run on every test
 * invocation, to keep the opt-in test itself fast to iterate on.
 */
import { describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadJourney } from "../../src/core/journey.js";
import {
  PackagedDriver,
  daemonBinaryName,
  resolvePackagedDaemonBinary
} from "../../src/drivers/packaged.js";
import { findRepoRoot } from "../../src/drivers/repo-root.js";

const JOURNEYS_DIR = resolve(__dirname, "../../../journeys");
const RUN_PACKAGED = process.env.RELIABILITY_PACKAGED === "1";
const bundleDir = join(findRepoRoot(), "electron", "backend-bundle");
const staged = existsSync(join(bundleDir, "server.mjs"));

describe.skipIf(!RUN_PACKAGED)("PackagedDriver (opt-in, RELIABILITY_PACKAGED=1)", () => {
  it(
    "runs linear-text-pipeline against the staged server.mjs over the real WS protocol",
    { timeout: 180_000 },
    async () => {
      if (!staged) {
        throw new Error(
          `no staged bundle at ${bundleDir} — run ` +
            `'npm run prepare-backend --workspace=electron' first`
        );
      }
      const journey = await loadJourney(resolve(JOURNEYS_DIR, "linear-text-pipeline"));
      const record = await new PackagedDriver({ bundleDir }).run(journey);
      expect(record.surface).toBe("packaged");
      expect(record.status).toBe("completed");
      expect(record.error).toBeNull();
      expect(record.frames.length).toBeGreaterThan(0);
    }
  );
});

describe.skipIf(RUN_PACKAGED)("PackagedDriver (skipped)", () => {
  it("documents the opt-in gate", () => {
    expect(RUN_PACKAGED).toBe(false);
  });
});

describe("resolvePackagedDaemonBinary", () => {
  it("auto-detects sibling daemon with required modules and enforces explicit daemonBinary", () => {
    const root = mkdtempSync(join(tmpdir(), "packaged-driver-daemon-"));
    try {
      const backendDir = join(root, "resources", "backend");
      const daemonDir = join(root, "resources", "daemon");
      const modulesDir = join(daemonDir, "modules");
      const daemonExe = join(daemonDir, daemonBinaryName());
      mkdirSync(backendDir, { recursive: true });
      mkdirSync(modulesDir, { recursive: true });

      expect(resolvePackagedDaemonBinary(backendDir)).toBeNull();
      expect(() =>
        resolvePackagedDaemonBinary(backendDir, { daemonBinary: daemonExe })
      ).toThrow(/missing or not executable/);

      writeFileSync(daemonExe, "#!/bin/sh\nexit 0\n");
      if (process.platform !== "win32") chmodSync(daemonExe, 0o755);

      expect(resolvePackagedDaemonBinary(backendDir)).toBeNull();
      expect(() =>
        resolvePackagedDaemonBinary(backendDir, { daemonBinary: daemonExe })
      ).toThrow(/modules\/descriptors\.json/);

      writeFileSync(join(modulesDir, "descriptors.json"), "{}");
      writeFileSync(join(modulesDir, "migrate.bin"), "bin");

      expect(resolvePackagedDaemonBinary(backendDir)).toBe(daemonExe);
      expect(resolvePackagedDaemonBinary(backendDir, { daemonBinary: daemonExe })).toBe(
        daemonExe
      );
      expect(resolvePackagedDaemonBinary(backendDir, { noDaemon: true })).toBeNull();
      expect(() =>
        resolvePackagedDaemonBinary(backendDir, { daemonBinary: daemonExe, noDaemon: true })
      ).toThrow(/cannot be combined/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.platform === "win32")("PackagedDriver daemon lifecycle", () => {
  it(
    "restores _modules layout and never kills an unverified PID from spoofed daemon.json",
    { timeout: 20_000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), "packaged-driver-lifecycle-"));
      try {
        const backendDir = join(root, "resources", "backend");
        const daemonDir = join(root, "resources", "daemon");
        const modulesDir = join(daemonDir, "modules");
        const daemonExe = join(daemonDir, daemonBinaryName());
        mkdirSync(join(backendDir, "_modules"), { recursive: true });
        mkdirSync(modulesDir, { recursive: true });
        writeFileSync(join(modulesDir, "descriptors.json"), "{}");
        writeFileSync(join(modulesDir, "migrate.bin"), "bin");
        writeFileSync(daemonExe, "#!/bin/sh\nexit 1\n");
        chmodSync(daemonExe, 0o755);
        writeFileSync(
          join(backendDir, "server.mjs"),
          `
          import fs from "node:fs";
          import http from "node:http";
          import path from "node:path";
          const dbDir = path.join(process.env.XDG_DATA_HOME, "nodetool");
          fs.mkdirSync(dbDir, { recursive: true });
          fs.writeFileSync(path.join(dbDir, "daemon.json"), JSON.stringify({
            pid: ${process.pid},
            database: path.join(dbDir, "nodetool.sqlite3"),
            instanceId: "spoofed"
          }));
          http.createServer((_req, res) => res.end("ok")).listen(Number(process.env.PORT), "127.0.0.1");
        `
        );
        const journey = await loadJourney(resolve(JOURNEYS_DIR, "linear-text-pipeline"));
        await expect(
          new PackagedDriver({
            bundleDir: backendDir,
            daemonBinary: daemonExe,
            healthTimeoutMs: 5_000
          }).run(journey)
        ).rejects.toThrow(/nodetool-daemon status did not verify daemon\.json pid/);
        expect(() => process.kill(process.pid, 0)).not.toThrow();
        expect(existsSync(join(backendDir, "_modules"))).toBe(true);
        expect(existsSync(join(backendDir, "node_modules"))).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  );
});
