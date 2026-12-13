import { describe, expect, it } from "vitest";

import { daemonBinary, daemonPlatformPackageName } from "../src/launch.js";

describe("daemonBinary discovery", () => {
  it("formats platform package names consistently", () => {
    expect(daemonPlatformPackageName("darwin", "arm64")).toBe("@nodetool-ai/daemon-darwin-arm64");
    expect(daemonPlatformPackageName("linux", "x64")).toBe("@nodetool-ai/daemon-linux-x64");
    expect(daemonPlatformPackageName("win32", "x64")).toBe("@nodetool-ai/daemon-win32-x64");
  });

  it("prefers explicit daemonPath, then NODETOOL_DAEMON_PATH, then sibling, then Helpers, then platform package", () => {
    const existing = new Set<string>([
      "/app/Contents/MacOS/nodetool-daemon",
      "/app/Contents/Helpers/nodetool-daemon",
      "/node_modules/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon"
    ]);
    const baseOptions = {
      platform: "darwin" as const,
      arch: "arm64",
      execPath: "/app/Contents/MacOS/node",
      env: {},
      exists: (path: string) => existing.has(path),
      resolvePackageDir: (name: string) =>
        name === "@nodetool-ai/daemon-darwin-arm64" ? "/node_modules/@nodetool-ai/daemon-darwin-arm64" : null
    };

    // 1. Explicit daemonPath wins
    expect(daemonBinary("/custom/nodetool-daemon", { ...baseOptions, env: { NODETOOL_DAEMON_PATH: "/env/daemon" } })).toBe(
      "/custom/nodetool-daemon"
    );

    // 2. NODETOOL_DAEMON_PATH wins over sibling
    expect(daemonBinary(undefined, { ...baseOptions, env: { NODETOOL_DAEMON_PATH: "/env/daemon" } })).toBe("/env/daemon");

    // 3. Sibling of execPath wins over Helpers and platform package
    expect(daemonBinary(undefined, baseOptions)).toBe("/app/Contents/MacOS/nodetool-daemon");

    // 4. macOS ../Helpers/nodetool-daemon wins over platform package
    existing.delete("/app/Contents/MacOS/nodetool-daemon");
    expect(daemonBinary(undefined, baseOptions)).toBe("/app/Contents/Helpers/nodetool-daemon");

    // 5. Optional platform package bin/nodetool-daemon
    existing.delete("/app/Contents/Helpers/nodetool-daemon");
    expect(daemonBinary(undefined, baseOptions)).toBe("/node_modules/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon");

    // 6. Optional platform package root fallback
    existing.delete("/node_modules/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-daemon");
    existing.add("/node_modules/@nodetool-ai/daemon-darwin-arm64/nodetool-daemon");
    expect(daemonBinary(undefined, baseOptions)).toBe("/node_modules/@nodetool-ai/daemon-darwin-arm64/nodetool-daemon");

    // 7. Installed macOS /Applications/Nodetool.app bundle fallback
    existing.delete("/node_modules/@nodetool-ai/daemon-darwin-arm64/nodetool-daemon");
    existing.add("/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon");
    expect(daemonBinary(undefined, { ...baseOptions, env: { HOME: "/Users/alice" } })).toBe(
      "/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
    );

    // 8. Installed macOS ~/Applications/Nodetool.app bundle fallback
    existing.delete("/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon");
    existing.add("/Users/alice/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon");
    expect(daemonBinary(undefined, { ...baseOptions, env: { HOME: "/Users/alice" } })).toBe(
      "/Users/alice/Applications/Nodetool.app/Contents/Resources/daemon/nodetool-daemon"
    );

    // 9. None present -> null
    existing.clear();
    expect(daemonBinary(undefined, baseOptions)).toBeNull();
  });

  it("uses nodetool-daemon.exe and skips macOS Helpers on win32", () => {
    const probed: string[] = [];
    const winPkgBin = "C:\\repo\\node_modules\\@nodetool-ai\\daemon-win32-x64\\bin\\nodetool-daemon.exe";
    const result = daemonBinary(undefined, {
      platform: "win32",
      arch: "x64",
      execPath: "C:\\Program Files\\nodejs\\node.exe",
      env: {},
      exists: (path: string) => {
        probed.push(path);
        return path === winPkgBin;
      },
      resolvePackageDir: (name: string) =>
        name === "@nodetool-ai/daemon-win32-x64" ? "C:\\repo\\node_modules\\@nodetool-ai\\daemon-win32-x64" : null
    });
    expect(result).toBe(winPkgBin);
    expect(probed.some((p) => p.includes("Helpers"))).toBe(false);
    expect(probed).toContain("C:\\Program Files\\nodejs\\nodetool-daemon.exe");
  });
});
