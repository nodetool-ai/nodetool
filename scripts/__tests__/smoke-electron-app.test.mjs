import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  buildElectronLaunchArgs,
  buildElectronSmokeEnv,
  findOrphanedProcesses,
  parseSmokeArgs,
  resolveUnpackedLayout,
  runElectronSmoke,
  waitForHealthOk,
} from "../../electron/scripts/smoke-electron-app.mjs";

describe("parseSmokeArgs", () => {
  test("parses positional dir and defaults", () => {
    const parsed = parseSmokeArgs(["node", "smoke-electron-app.mjs", "electron/dist/linux-unpacked"]);
    expect(parsed.unpackedAppDir).toBe(path.resolve("electron/dist/linux-unpacked"));
    expect(parsed.requireRealtime).toBe(false);
    expect(parsed.requireGraphRunner).toBe(false);
    expect(parsed.timeoutMs).toBe(90_000);
    expect(parsed.skipLaunch).toBe(false);
  });

  test("parses all supported flags", () => {
    const parsed = parseSmokeArgs([
      "node",
      "smoke-electron-app.mjs",
      "electron/dist/mac-arm64",
      "--require-realtime",
      "--require-graph-runner",
      "--timeout-ms",
      "45000",
      "--skip-launch",
    ]);
    expect(parsed.requireRealtime).toBe(true);
    expect(parsed.requireGraphRunner).toBe(true);
    expect(parsed.timeoutMs).toBe(45_000);
    expect(parsed.skipLaunch).toBe(true);
  });

  test("rejects missing positional dir, unknown flags, and invalid timeout", () => {
    expect(() => parseSmokeArgs(["node", "smoke-electron-app.mjs"])).toThrow(/Missing required/);
    expect(() =>
      parseSmokeArgs(["node", "smoke-electron-app.mjs", "dir", "--bogus"])
    ).toThrow(/Unknown argument/);
    expect(() =>
      parseSmokeArgs(["node", "smoke-electron-app.mjs", "dir", "--timeout-ms", "0"])
    ).toThrow(/positive integer/);
    expect(() =>
      parseSmokeArgs(["node", "smoke-electron-app.mjs", "dir", "--timeout-ms"])
    ).toThrow(/requires a positive integer/);
    expect(() =>
      parseSmokeArgs(["node", "smoke-electron-app.mjs", "dir1", "dir2"])
    ).toThrow(/Unexpected extra/);
  });
});

describe("resolveUnpackedLayout", () => {
  test("resolves macOS parent dir and direct .app path", () => {
    const fromParent = resolveUnpackedLayout("/tmp/dist/mac-arm64", "darwin");
    expect(fromParent.appDir).toBe("/tmp/dist/mac-arm64/Nodetool.app");
    expect(fromParent.resourcesDir).toBe("/tmp/dist/mac-arm64/Nodetool.app/Contents/Resources");
    expect(fromParent.executablePath).toBe("/tmp/dist/mac-arm64/Nodetool.app/Contents/MacOS/Nodetool");
    expect(fromParent.daemonBinary).toBe(
      "/tmp/dist/mac-arm64/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
    );

    const fromApp = resolveUnpackedLayout("/tmp/dist/mac-arm64/Nodetool.app", "darwin");
    expect(fromApp.appDir).toBe("/tmp/dist/mac-arm64/Nodetool.app");
    expect(fromApp.resourcesDir).toBe("/tmp/dist/mac-arm64/Nodetool.app/Contents/Resources");
  });

  test("resolves Linux layout and falls back to nodetool-electron or capitalized Nodetool binary", () => {
    const lower = resolveUnpackedLayout("/tmp/dist/linux-unpacked", "linux", {
      exists: (p) => p === "/tmp/dist/linux-unpacked/nodetool",
    });
    expect(lower.resourcesDir).toBe("/tmp/dist/linux-unpacked/resources");
    expect(lower.executablePath).toBe("/tmp/dist/linux-unpacked/nodetool");
    expect(lower.daemonBinary).toBe("/tmp/dist/linux-unpacked/resources/daemon/nodetool-daemon");

    const electronName = resolveUnpackedLayout("/tmp/dist/linux-unpacked", "linux", {
      exists: (p) => p === "/tmp/dist/linux-unpacked/nodetool-electron",
    });
    expect(electronName.executablePath).toBe("/tmp/dist/linux-unpacked/nodetool-electron");

    const upper = resolveUnpackedLayout("/tmp/dist/linux-unpacked", "linux", {
      exists: (p) => p === "/tmp/dist/linux-unpacked/Nodetool",
    });
    expect(upper.executablePath).toBe("/tmp/dist/linux-unpacked/Nodetool");
  });

  test("resolves Windows layout", () => {
    const win = resolveUnpackedLayout("C:\\build\\electron\\dist\\win-unpacked", "win32");
    expect(win.resourcesDir).toBe("C:\\build\\electron\\dist\\win-unpacked\\resources");
    expect(win.executablePath).toBe("C:\\build\\electron\\dist\\win-unpacked\\Nodetool.exe");
    expect(win.daemonBinary).toBe(
      "C:\\build\\electron\\dist\\win-unpacked\\resources\\daemon\\nodetool-daemon.exe"
    );
  });
});

describe("buildElectronLaunchArgs and buildElectronSmokeEnv", () => {
  test("adds --no-sandbox and --disable-gpu on Linux CI only", () => {
    expect(buildElectronLaunchArgs("/tmp/data", { platform: "linux", env: { CI: "true" } })).toEqual([
      "--user-data-dir=/tmp/data/electron-user-data",
      "--no-sandbox",
      "--disable-gpu",
    ]);
    expect(buildElectronLaunchArgs("/tmp/data", { platform: "linux", env: {} })).toEqual([
      "--user-data-dir=/tmp/data/electron-user-data",
    ]);
    expect(buildElectronLaunchArgs("/tmp/data", { platform: "darwin", env: { CI: "true" } })).toEqual([
      "--user-data-dir=/tmp/data/electron-user-data",
    ]);
  });

  test("clears inherited overrides and sets no NODETOOL_DAEMON_PATH override", () => {
    const env = buildElectronSmokeEnv({
      dataDir: "/tmp/smoke-123",
      port: 49123,
      platform: "linux",
      baseEnv: {
        PATH: "/usr/bin",
        NODETOOL_DAEMON_PATH: "/evil/override/nodetool-daemon",
        NODETOOL_DAEMON: "0",
        DATABASE_URL: "postgres://user:pass@localhost/db",
        DB_PATH: "/old/db.sqlite3",
      },
    });
    expect(env.NODETOOL_ELECTRON_SMOKE).toBe("1");
    expect(env.NODETOOL_PORT).toBe("49123");
    expect(env.NODETOOL_DATA_DIR).toBe("/tmp/smoke-123");
    expect(env.NODETOOL_DAEMON_PATH).toBeUndefined();
    expect(env.NODETOOL_DAEMON).toBeUndefined();
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.DB_PATH).toBe("/tmp/smoke-123/nodetool/nodetool.sqlite3");
    expect(env.NODETOOL_DAEMON_TEST_KEY_STORE).toBe("none");
    expect(env.SECRETS_MASTER_KEY).toBeTruthy();
  });
});

describe("findOrphanedProcesses", () => {
  test("detects POSIX orphans referencing temp dataDir and ignores unrelated processes", () => {
    const dataDir = "/tmp/nodetool-electron-smoke-abc123";
    const psOut = [
      "101 /Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon --database /Users/dev/.local/share/nodetool/nodetool.sqlite3",
      `202 /tmp/app/resources/daemon/nodetool-daemon --database ${dataDir}/nodetool/nodetool.sqlite3`,
      `303 /tmp/app/resources/daemon/nodetool-scheduler --data-dir ${dataDir}`,
      `404 /tmp/app/resources/vst-host/NodeToolVstHost --socket ${dataDir}/vst.sock`,
      `505 /tmp/app/resources/account-helper/nodetool-account-helper --data ${dataDir}`,
      `606 /usr/bin/grep ${dataDir}`,
    ].join("\n");

    const orphans = findOrphanedProcesses(psOut, dataDir, "darwin");
    expect(orphans.map((o) => o.pid)).toEqual([202, 303, 404, 505]);
    expect(orphans.map((o) => o.name)).toEqual([
      "nodetool-daemon",
      "nodetool-scheduler",
      "nodetoolvsthost",
      "nodetool-account-helper",
    ]);
  });

  test("detects Windows JSONCIM orphans case-insensitively with normalized slashes", () => {
    const dataDir = "C:\\Users\\runner\\AppData\\Local\\Temp\\nodetool-electron-smoke-xyz";
    const winJson = JSON.stringify([
      {
        ProcessId: 10,
        Name: "nodetool-daemon.exe",
        CommandLine:
          '"C:\\app\\resources\\daemon\\nodetool-daemon.exe" --database "c:/users/runner/appdata/local/temp/nodetool-electron-smoke-xyz/nodetool/nodetool.sqlite3"',
      },
      {
        ProcessId: 20,
        Name: "nodetool-daemon.exe",
        CommandLine:
          '"C:\\app\\resources\\daemon\\nodetool-daemon.exe" --database "C:\\other\\nodetool.sqlite3"',
      },
      {
        ProcessId: 30,
        Name: "nodetool-account-helper.exe",
        CommandLine:
          '"C:\\app\\resources\\account-helper\\nodetool-account-helper.exe" --dir C:\\Users\\runner\\AppData\\Local\\Temp\\nodetool-electron-smoke-xyz',
      },
    ]);

    const orphans = findOrphanedProcesses(winJson, dataDir, "win32");
    expect(orphans.map((o) => o.pid)).toEqual([10, 30]);
  });
});

describe("runElectronSmoke", () => {
  test("fails fast on manifest failure without launching Electron", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "smoke-electron-test-"));
    try {
      let spawned = false;
      await expect(
        runElectronSmoke(
          { unpackedAppDir: root, platform: "linux", skipLaunch: false },
          {
            verifyManifest: async () => ({
              ok: false,
              checked: [],
              missing: [
                {
                  id: "nodetool-daemon",
                  relativePath: "daemon/nodetool-daemon",
                  path: path.join(root, "resources", "daemon", "nodetool-daemon"),
                  required: true,
                },
              ],
              nonExecutable: [
                {
                  id: "nodetool-scheduler",
                  relativePath: "daemon/nodetool-scheduler",
                  path: path.join(root, "resources", "daemon", "nodetool-scheduler"),
                  required: true,
                },
              ],
              errors: ["Missing required Electron resource: daemon/nodetool-daemon"],
            }),
            spawnImpl: () => {
              spawned = true;
              throw new Error("should not spawn");
            },
          }
        )
      ).rejects.toThrow(
        /manifest verification failed[\s\S]*missing: daemon\/nodetool-daemon[\s\S]*nonExecutable: daemon\/nodetool-scheduler/
      );
      expect(spawned).toBe(false);
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  test("fails fast with real verifyElectronNativeManifest on empty app dir", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "smoke-electron-real-manifest-"));
    try {
      await expect(
        runElectronSmoke({ unpackedAppDir: root, platform: "linux", skipLaunch: true })
      ).rejects.toThrow(/manifest verification failed[\s\S]*daemon\/nodetool-daemon/);
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  test("returns cleanly with --skip-launch when manifest passes", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "smoke-electron-test-"));
    try {
      const result = await runElectronSmoke(
        {
          unpackedAppDir: root,
          platform: "linux",
          requireRealtime: true,
          skipLaunch: true,
        },
        {
          verifyManifest: async (_resourcesDir, opts) => {
            expect(opts).toEqual({
              platform: "linux",
              requireRealtime: true,
              requireGraphRunner: false,
            });
            return {
              ok: true,
              checked: [
                { id: "nodetool-daemon", relativePath: "daemon/nodetool-daemon" },
                { id: "nodetool-realtime", relativePath: "daemon/nodetool-realtime" },
              ],
              missing: [],
              nonExecutable: [],
              errors: [],
            };
          },
        }
      );
      expect(result.ok).toBe(true);
      expect(result.skippedLaunch).toBe(true);
      expect(fs.existsSync(root)).toBe(true);
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });
});

describe("waitForHealthOk", () => {
  test("accepts nested services.database === 'ok' from /health", async () => {
    const payload = {
      status: "ok",
      services: { database: "ok", server: "ok" },
    };
    const result = await waitForHealthOk({
      port: 36997,
      deadline: Date.now() + 5_000,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(payload),
      }),
      hasExited: () => null,
      getOutput: () => "(no output)",
    });
    expect(result).toEqual(payload);
  });

  test("still accepts top-level database === 'ok'", async () => {
    const payload = { status: "ok", database: "ok" };
    const result = await waitForHealthOk({
      port: 36997,
      deadline: Date.now() + 5_000,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(payload),
      }),
      hasExited: () => null,
      getOutput: () => "(no output)",
    });
    expect(result).toEqual(payload);
  });

  test("retries until services.database becomes 'ok' and reports nested status on timeout", async () => {
    let calls = 0;
    const readyPayload = {
      status: "ok",
      services: { database: "ok", server: "ok" },
    };
    const result = await waitForHealthOk({
      port: 36997,
      deadline: Date.now() + 5_000,
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                status: "degraded",
                services: { database: "error", server: "ok" },
              }),
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(readyPayload),
        };
      },
      hasExited: () => null,
      getOutput: () => "(no output)",
    });
    expect(calls).toBe(2);
    expect(result).toEqual(readyPayload);

    await expect(
      waitForHealthOk({
        port: 36997,
        deadline: Date.now() + 50,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              status: "degraded",
              services: { database: "error", server: "ok" },
            }),
        }),
        hasExited: () => null,
        getOutput: () => "(no output)",
      })
    ).rejects.toThrow(/HTTP 200, database="error"/);
  });
});
