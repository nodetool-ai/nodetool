/**
 * PR1 characterization contract fixtures for `relayCandidates()`,
 * `resolveRelay()`, and `mcpRelayBinary()` in
 * `packages/cli-mcp/src/commands/timeline-relay.ts`.
 *
 * Freezes installed-app-first vs npm candidate order, ephemeral cache exclusion
 * (`_npx`, `pnpm dlx`, `bunx`, `yarn dlx`), explicit `--relay` and
 * `NODETOOL_MCP_RELAY_PATH` fail-closed precedence, and verified checkout dev
 * build boundaries before PR2 migrates locators onto
 * `@nodetool-ai/native-services`.
 */

import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  mcpRelayBinary,
  mcpRelayPlatformPackageName,
  relayCandidates,
  resolveRelay,
  type NativeRelayTargetId
} from "../src/commands/timeline-relay.js";

function writeFakeExecutable(filePath: string): void {
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, "#!/bin/sh\n");
  if (process.platform !== "win32") {
    chmodSync(filePath, 0o755);
  }
}

function initFakeNodetoolCheckout(root: string, nativeDirs: readonly string[]): void {
  mkdirSync(join(root, "packages", "cli-mcp"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "nodetool", workspaces: ["packages/cli-mcp"] }),
    "utf8"
  );
  writeFileSync(
    join(root, "packages", "cli-mcp", "package.json"),
    JSON.stringify({ name: "@nodetool-ai/cli-mcp" }),
    "utf8"
  );
  for (const dir of nativeDirs) {
    mkdirSync(join(root, "native", dir), { recursive: true });
  }
}

interface CandidateOrderCase {
  readonly name: string;
  readonly target: NativeRelayTargetId;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly home: string;
  readonly explicit?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly pkgDir: string | null;
  readonly expected: readonly string[];
}

const CANDIDATE_ORDER_CASES: readonly CandidateOrderCase[] = [
  {
    name: "darwin timeline places explicit, env, /Applications, ~/Applications ahead of npm bin and root",
    target: "timeline",
    platform: "darwin",
    arch: "arm64",
    home: "/Users/tester",
    explicit: "/explicit/relay",
    env: { NODETOOL_MCP_RELAY_PATH: "/env/relay" },
    pkgDir: "/usr/local/lib/node_modules/@nodetool-ai/daemon-darwin-arm64",
    expected: [
      "/explicit/relay",
      "/env/relay",
      "/Applications/NodeTool Timeline.app/Contents/Helpers/nodetool-mcp-relay",
      "/Users/tester/Applications/NodeTool Timeline.app/Contents/Helpers/nodetool-mcp-relay",
      "/usr/local/lib/node_modules/@nodetool-ai/daemon-darwin-arm64/bin/nodetool-mcp-relay",
      "/usr/local/lib/node_modules/@nodetool-ai/daemon-darwin-arm64/nodetool-mcp-relay"
    ]
  },
  {
    name: "darwin node-editor uses NodeTool Node Editor.app ahead of npm package",
    target: "node-editor",
    platform: "darwin",
    arch: "x64",
    home: "/Users/tester",
    env: {},
    pkgDir: "/opt/npm/node_modules/@nodetool-ai/daemon-darwin-x64",
    expected: [
      "/Applications/NodeTool Node Editor.app/Contents/Helpers/nodetool-mcp-relay",
      "/Users/tester/Applications/NodeTool Node Editor.app/Contents/Helpers/nodetool-mcp-relay",
      "/opt/npm/node_modules/@nodetool-ai/daemon-darwin-x64/bin/nodetool-mcp-relay",
      "/opt/npm/node_modules/@nodetool-ai/daemon-darwin-x64/nodetool-mcp-relay"
    ]
  },
  {
    name: "win32 timeline orders explicit, env, LOCALAPPDATA/Programs, ProgramFiles, ProgramFiles(x86), then npm .exe",
    target: "timeline",
    platform: "win32",
    arch: "x64",
    home: "C:\\Users\\tester",
    explicit: "C:\\explicit\\relay.exe",
    env: {
      NODETOOL_MCP_RELAY_PATH: "C:\\env\\relay.exe",
      LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local",
      ProgramFiles: "C:\\Program Files",
      "ProgramFiles(x86)": "C:\\Program Files (x86)"
    },
    pkgDir: "C:\\Users\\tester\\AppData\\Roaming\\npm\\node_modules\\@nodetool-ai\\daemon-win32-x64",
    expected: [
      "C:\\explicit\\relay.exe",
      "C:\\env\\relay.exe",
      "C:\\Users\\tester\\AppData\\Local\\Programs\\NodeTool Timeline\\nodetool-mcp-relay.exe",
      "C:\\Program Files\\NodeTool Timeline\\nodetool-mcp-relay.exe",
      "C:\\Program Files (x86)\\NodeTool Timeline\\nodetool-mcp-relay.exe",
      "C:\\Users\\tester\\AppData\\Roaming\\npm\\node_modules\\@nodetool-ai\\daemon-win32-x64\\bin\\nodetool-mcp-relay.exe",
      "C:\\Users\\tester\\AppData\\Roaming\\npm\\node_modules\\@nodetool-ai\\daemon-win32-x64\\nodetool-mcp-relay.exe"
    ]
  },
  {
    name: "win32 node-editor omits unset ProgramFiles dirs and uses NodeTool Node Editor folder",
    target: "node-editor",
    platform: "win32",
    arch: "x64",
    home: "C:\\Users\\tester",
    env: {
      LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local"
    },
    pkgDir: "C:\\pkg\\daemon-win32-x64",
    expected: [
      "C:\\Users\\tester\\AppData\\Local\\Programs\\NodeTool Node Editor\\nodetool-mcp-relay.exe",
      "C:\\pkg\\daemon-win32-x64\\bin\\nodetool-mcp-relay.exe",
      "C:\\pkg\\daemon-win32-x64\\nodetool-mcp-relay.exe"
    ]
  },
  {
    name: "linux x64 has no installed-app entries and searches explicit, env, then npm package",
    target: "timeline",
    platform: "linux",
    arch: "x64",
    home: "/home/tester",
    explicit: "/explicit/relay",
    env: { NODETOOL_MCP_RELAY_PATH: "/env/relay" },
    pkgDir: "/usr/lib/node_modules/@nodetool-ai/daemon-linux-x64",
    expected: [
      "/explicit/relay",
      "/env/relay",
      "/usr/lib/node_modules/@nodetool-ai/daemon-linux-x64/bin/nodetool-mcp-relay",
      "/usr/lib/node_modules/@nodetool-ai/daemon-linux-x64/nodetool-mcp-relay"
    ]
  },
  {
    name: "linux arm64 resolves @nodetool-ai/daemon-linux-arm64 (daemon family supports linux-arm64)",
    target: "timeline",
    platform: "linux",
    arch: "arm64",
    home: "/home/tester",
    env: {},
    pkgDir: "/usr/lib/node_modules/@nodetool-ai/daemon-linux-arm64",
    expected: [
      "/usr/lib/node_modules/@nodetool-ai/daemon-linux-arm64/bin/nodetool-mcp-relay",
      "/usr/lib/node_modules/@nodetool-ai/daemon-linux-arm64/nodetool-mcp-relay"
    ]
  },
  {
    name: "deduplicates identical explicit, env, and bundled paths while preserving highest precedence",
    target: "timeline",
    platform: "linux",
    arch: "x64",
    home: "/home/tester",
    explicit: " /pkg/bin/nodetool-mcp-relay ",
    env: { NODETOOL_MCP_RELAY_PATH: "/pkg/bin/nodetool-mcp-relay" },
    pkgDir: "/pkg",
    expected: ["/pkg/bin/nodetool-mcp-relay", "/pkg/nodetool-mcp-relay"]
  },
  {
    name: "ignores whitespace-only --relay and NODETOOL_MCP_RELAY_PATH",
    target: "timeline",
    platform: "linux",
    arch: "x64",
    home: "/home/tester",
    explicit: "   \t  ",
    env: { NODETOOL_MCP_RELAY_PATH: "  " },
    pkgDir: "/pkg",
    expected: ["/pkg/bin/nodetool-mcp-relay", "/pkg/nodetool-mcp-relay"]
  }
];

interface EphemeralCacheCase {
  readonly name: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly pkgDir: string;
  readonly expectExcluded: boolean;
}

const EPHEMERAL_CACHE_CASES: readonly EphemeralCacheCase[] = [
  // Excluded ephemeral runner caches: _npx, pnpm dlx, bunx, yarn dlx.
  {
    name: "excludes POSIX npm _npx cache",
    platform: "linux",
    arch: "x64",
    pkgDir: "/home/dev/.npm/_npx/abcdef123456/node_modules/@nodetool-ai/daemon-linux-x64",
    expectExcluded: true
  },
  {
    name: "excludes Windows npm-cache _npx cache",
    platform: "win32",
    arch: "x64",
    pkgDir:
      "C:\\Users\\dev\\AppData\\Local\\npm-cache\\_npx\\998877\\node_modules\\@nodetool-ai\\daemon-win32-x64",
    expectExcluded: true
  },
  {
    name: "excludes uppercase _NPX segment (case-insensitive)",
    platform: "darwin",
    arch: "arm64",
    pkgDir: "/tmp/_NPX/casefold/node_modules/@nodetool-ai/daemon-darwin-arm64",
    expectExcluded: true
  },
  {
    name: "excludes Linux pnpm/dlx cache",
    platform: "linux",
    arch: "x64",
    pkgDir: "/home/dev/.cache/pnpm/dlx/1234abcd/192a/node_modules/@nodetool-ai/daemon-linux-x64",
    expectExcluded: true
  },
  {
    name: "excludes macOS Library/Caches/pnpm/dlx cache",
    platform: "darwin",
    arch: "arm64",
    pkgDir:
      "/Users/dev/Library/Caches/pnpm/dlx/deadbeef/192a/node_modules/@nodetool-ai/daemon-darwin-arm64",
    expectExcluded: true
  },
  {
    name: "excludes Windows pnpm-cache\\dlx cache",
    platform: "win32",
    arch: "x64",
    pkgDir:
      "C:\\Users\\dev\\AppData\\Local\\pnpm-cache\\dlx\\abcdef\\node_modules\\@nodetool-ai\\daemon-win32-x64",
    expectExcluded: true
  },
  {
    name: "excludes POSIX bunx-* temp cache",
    platform: "darwin",
    arch: "arm64",
    pkgDir: "/tmp/bunx-501-@nodetool-ai+cli-mcp@latest/node_modules/@nodetool-ai/daemon-darwin-arm64",
    expectExcluded: true
  },
  {
    name: "excludes Windows bunx-* temp cache",
    platform: "win32",
    arch: "x64",
    pkgDir:
      "C:\\Users\\dev\\AppData\\Local\\Temp\\bunx-1000-nodetool\\node_modules\\@nodetool-ai\\daemon-win32-x64",
    expectExcluded: true
  },
  {
    name: "excludes POSIX yarn dlx (dlx-*) temp cache",
    platform: "linux",
    arch: "x64",
    pkgDir: "/tmp/xfs-1234abcd/dlx-98765/node_modules/@nodetool-ai/daemon-linux-x64",
    expectExcluded: true
  },
  {
    name: "excludes Windows yarn dlx (dlx-*) temp cache",
    platform: "win32",
    arch: "x64",
    pkgDir:
      "C:\\Users\\dev\\AppData\\Local\\Temp\\xfs-1234\\dlx-5678\\node_modules\\@nodetool-ai\\daemon-win32-x64",
    expectExcluded: true
  },

  // Non-ephemeral persistent installs MUST NOT be excluded.
  {
    name: "keeps global POSIX npm install",
    platform: "darwin",
    arch: "arm64",
    pkgDir: "/usr/local/lib/node_modules/@nodetool-ai/daemon-darwin-arm64",
    expectExcluded: false
  },
  {
    name: "keeps global pnpm store install",
    platform: "linux",
    arch: "x64",
    pkgDir: "/home/dev/.local/share/pnpm/global/5/node_modules/@nodetool-ai/daemon-linux-x64",
    expectExcluded: false
  },
  {
    name: "keeps global Windows Roaming npm install",
    platform: "win32",
    arch: "x64",
    pkgDir:
      "C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\@nodetool-ai\\daemon-win32-x64",
    expectExcluded: false
  },
  {
    name: "keeps non-segment substring lookalikes (my_npx_tools, not-bunx, nodlx)",
    platform: "linux",
    arch: "x64",
    pkgDir: "/opt/my_npx_tools/not-bunx/nodlx/node_modules/@nodetool-ai/daemon-linux-x64",
    expectExcluded: false
  }
];

describe("relayCandidates contract matrix", () => {
  it.each([
    { platform: "darwin" as const, arch: "arm64", expected: "@nodetool-ai/daemon-darwin-arm64" },
    { platform: "darwin" as const, arch: "x64", expected: "@nodetool-ai/daemon-darwin-x64" },
    { platform: "linux" as const, arch: "arm64", expected: "@nodetool-ai/daemon-linux-arm64" },
    { platform: "linux" as const, arch: "x64", expected: "@nodetool-ai/daemon-linux-x64" },
    { platform: "win32" as const, arch: "x64", expected: "@nodetool-ai/daemon-win32-x64" }
  ])(
    "maps $platform-$arch to $expected",
    ({ platform, arch, expected }) => {
      expect(mcpRelayPlatformPackageName(platform, arch)).toBe(expected);
    }
  );

  it.each(CANDIDATE_ORDER_CASES)(
    "$name",
    ({ target, platform, arch, home, explicit, env, pkgDir, expected }) => {
      const expectedPkgName = `@nodetool-ai/daemon-${platform}-${arch}`;
      const list = relayCandidates({
        target,
        explicit,
        home,
        platform,
        arch,
        env,
        moduleDir: "/nowhere",
        resolvePackageDir: (name) => (name === expectedPkgName ? pkgDir : null)
      });
      expect(list).toEqual(expected);
    }
  );

  it.each(EPHEMERAL_CACHE_CASES)(
    "$name",
    ({ platform, arch, pkgDir, expectExcluded }) => {
      const list = relayCandidates({
        home: platform === "win32" ? "C:\\Users\\dev" : "/home/dev",
        platform,
        arch,
        env: {},
        moduleDir: "/nowhere",
        resolvePackageDir: () => pkgDir
      });
      const includesPkg = list.some((candidate) => candidate.startsWith(pkgDir));
      expect(includesPkg).toBe(!expectExcluded);
    }
  );
});

describe("resolveRelay and mcpRelayBinary contract", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "nodetool-relay-contract-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("enforces strict fail-closed precedence for --relay and NODETOOL_MCP_RELAY_PATH without falling through", () => {
    const explicitExe = join(root, "explicit", "nodetool-mcp-relay");
    const envExe = join(root, "env", "nodetool-mcp-relay");
    const pkgDir = join(root, "pkg");
    const bundledExe = join(pkgDir, "bin", "nodetool-mcp-relay");
    writeFakeExecutable(explicitExe);
    writeFakeExecutable(envExe);
    writeFakeExecutable(bundledExe);

    // 1. --relay beats NODETOOL_MCP_RELAY_PATH and bundled package.
    expect(
      resolveRelay({
        explicit: explicitExe,
        home: root,
        platform: "linux",
        arch: "x64",
        env: { NODETOOL_MCP_RELAY_PATH: envExe },
        moduleDir: "/nowhere",
        resolvePackageDir: () => pkgDir
      })
    ).toEqual({ path: explicitExe, source: "explicit" });

    // 2. Broken --relay throws and NEVER falls through to valid env or bundled relay.
    expect(() =>
      resolveRelay({
        explicit: join(root, "missing-explicit"),
        home: root,
        platform: "linux",
        arch: "x64",
        env: { NODETOOL_MCP_RELAY_PATH: envExe },
        moduleDir: "/nowhere",
        resolvePackageDir: () => pkgDir
      })
    ).toThrow(/--relay[\s\S]*no file/);

    // 3. Directory passed to --relay is rejected as non-file.
    expect(() =>
      resolveRelay({
        explicit: join(root, "explicit"),
        home: root,
        platform: "linux",
        arch: "x64",
        env: { NODETOOL_MCP_RELAY_PATH: envExe },
        moduleDir: "/nowhere",
        resolvePackageDir: () => pkgDir
      })
    ).toThrow(/--relay[\s\S]*no file/);

    // 4. NODETOOL_MCP_RELAY_PATH beats bundled package.
    expect(
      resolveRelay({
        home: root,
        platform: "linux",
        arch: "x64",
        env: { NODETOOL_MCP_RELAY_PATH: envExe },
        moduleDir: "/nowhere",
        resolvePackageDir: () => pkgDir
      })
    ).toEqual({ path: envExe, source: "env" });

    // 5. Broken NODETOOL_MCP_RELAY_PATH throws and NEVER falls through to bundled package.
    expect(() =>
      resolveRelay({
        home: root,
        platform: "linux",
        arch: "x64",
        env: { NODETOOL_MCP_RELAY_PATH: join(root, "missing-env") },
        moduleDir: "/nowhere",
        resolvePackageDir: () => pkgDir
      })
    ).toThrow(/NODETOOL_MCP_RELAY_PATH[\s\S]*no file/);

    // 6. Non-executable --relay or NODETOOL_MCP_RELAY_PATH throws on POSIX without fallthrough.
    if (process.platform !== "win32") {
      const nonExec = join(root, "non-exec-relay");
      writeFileSync(nonExec, "#!/bin/sh\n");
      chmodSync(nonExec, 0o644);

      expect(() =>
        resolveRelay({
          explicit: nonExec,
          home: root,
          platform: "linux",
          arch: "x64",
          env: { NODETOOL_MCP_RELAY_PATH: envExe },
          moduleDir: "/nowhere",
          resolvePackageDir: () => pkgDir
        })
      ).toThrow(/--relay[\s\S]*not executable/i);

      expect(() =>
        resolveRelay({
          home: root,
          platform: "linux",
          arch: "x64",
          env: { NODETOOL_MCP_RELAY_PATH: nonExec },
          moduleDir: "/nowhere",
          resolvePackageDir: () => pkgDir
        })
      ).toThrow(/NODETOOL_MCP_RELAY_PATH[\s\S]*not executable/i);
    }
  });

  it("prefers installed app over bundled npm package when both exist on the current desktop OS", () => {
    const pkgDir = join(root, "pkg");
    const exeName = process.platform === "win32" ? "nodetool-mcp-relay.exe" : "nodetool-mcp-relay";
    const bundledExe = join(pkgDir, "bin", exeName);
    writeFakeExecutable(bundledExe);

    if (process.platform === "darwin") {
      const userAppExe = join(
        root,
        "Applications",
        "NodeTool Timeline.app",
        "Contents",
        "Helpers",
        "nodetool-mcp-relay"
      );
      writeFakeExecutable(userAppExe);

      const resolved = resolveRelay({
        home: root,
        platform: "darwin",
        arch: process.arch,
        env: {},
        moduleDir: "/nowhere",
        resolvePackageDir: () => pkgDir
      });
      expect(resolved.source).toBe("installed-app");
      const systemAppExe =
        "/Applications/NodeTool Timeline.app/Contents/Helpers/nodetool-mcp-relay";
      if (!existsSync(systemAppExe)) {
        expect(resolved.path).toBe(userAppExe);
      }
    } else if (process.platform === "win32") {
      const localAppData = join(root, "LocalAppData");
      const installedExe = join(localAppData, "Programs", "NodeTool Timeline", exeName);
      writeFakeExecutable(installedExe);

      const resolved = resolveRelay({
        home: root,
        platform: "win32",
        arch: process.arch,
        env: { LOCALAPPDATA: localAppData },
        moduleDir: "/nowhere",
        resolvePackageDir: () => pkgDir
      });
      expect(resolved).toEqual({ path: installedExe, source: "installed-app" });
    } else {
      const resolved = resolveRelay({
        home: root,
        platform: "linux",
        arch: process.arch,
        env: {},
        moduleDir: "/nowhere",
        resolvePackageDir: () => pkgDir
      });
      expect(resolved).toEqual({ path: bundledExe, source: "bundled-package" });
    }
  });

  it("orders verified checkout dev builds behind bundled package: app build-release -> app build -> mcp build-release -> mcp build", () => {
    const checkout = join(root, "repo");
    initFakeNodetoolCheckout(checkout, ["timeline", "mcp"]);
    const moduleDir = join(checkout, "packages", "cli-mcp", "dist", "commands");
    mkdirSync(moduleDir, { recursive: true });

    const pkgDir = join(root, "pkg");
    const candidates = relayCandidates({
      home: root,
      platform: "linux",
      arch: "x64",
      env: {},
      moduleDir,
      resolvePackageDir: () => pkgDir
    });
    expect(candidates).toEqual([
      join(pkgDir, "bin", "nodetool-mcp-relay"),
      join(pkgDir, "nodetool-mcp-relay"),
      join(checkout, "native", "timeline", "build-release", "nodetool-mcp-relay"),
      join(checkout, "native", "timeline", "build", "nodetool-mcp-relay"),
      join(checkout, "native", "mcp", "build-release", "nodetool-mcp-relay"),
      join(checkout, "native", "mcp", "build", "nodetool-mcp-relay")
    ]);
  });

  it("reports ephemeral cache exclusion in resolveRelay error when all other candidates are absent, while allowing explicit --relay override", () => {
    const ephemeralDir = join(
      root,
      ".cache",
      "pnpm",
      "dlx",
      "abcdef",
      "node_modules",
      "@nodetool-ai",
      "daemon-linux-x64"
    );
    writeFakeExecutable(join(ephemeralDir, "bin", "nodetool-mcp-relay"));

    expect(() =>
      resolveRelay({
        home: root,
        platform: "linux",
        arch: "x64",
        env: {},
        moduleDir: "/nowhere",
        resolvePackageDir: () => ephemeralDir
      })
    ).toThrow(/Skipped bundled relay inside ephemeral package runner cache/);

    const explicitExe = join(root, "explicit-relay");
    writeFakeExecutable(explicitExe);
    expect(
      resolveRelay({
        explicit: explicitExe,
        home: root,
        platform: "linux",
        arch: "x64",
        env: {},
        moduleDir: "/nowhere",
        resolvePackageDir: () => ephemeralDir
      })
    ).toEqual({ path: explicitExe, source: "explicit" });
  });

  it("mcpRelayBinary resolves existing explicit or env override and falls back to bundled package", () => {
    const existing = new Set([
      "/existing/explicit",
      "/existing/env",
      "/pkg/nodetool-mcp-relay"
    ]);
    const opts = {
      platform: "linux" as const,
      arch: "x64",
      env: {},
      exists: (candidate: string) => existing.has(candidate),
      resolvePackageDir: (name: string) =>
        name === "@nodetool-ai/daemon-linux-x64" ? "/pkg" : null
    };

    expect(mcpRelayBinary(" /existing/explicit ", opts)).toBe("/existing/explicit");
    expect(
      mcpRelayBinary("   ", {
        ...opts,
        env: { NODETOOL_MCP_RELAY_PATH: " /existing/env " }
      })
    ).toBe("/existing/env");
    expect(mcpRelayBinary(undefined, opts)).toBe("/pkg/nodetool-mcp-relay");
    expect(mcpRelayBinary(undefined, { ...opts, exists: () => false })).toBeNull();
  });

  // Strict PR2 override validation (supersedes legacy PR1 unchecked-override behavior).
  describe("strict PR2 override behavior (fail-closed validation)", () => {
    it("mcpRelayBinary fails closed on missing, relative, or bare explicit/env overrides without falling through", () => {
      const opts = {
        platform: "linux" as const,
        arch: "x64",
        env: {},
        exists: (candidate: string) =>
          candidate === "/pkg/nodetool-mcp-relay" ||
          candidate === "./nodetool-mcp-relay" ||
          candidate === "nodetool-mcp-relay",
        resolvePackageDir: (name: string) =>
          name === "@nodetool-ai/daemon-linux-x64" ? "/pkg" : null
      };

      expect(mcpRelayBinary(" /missing/explicit ", opts)).toBeNull();
      expect(mcpRelayBinary("./nodetool-mcp-relay", opts)).toBeNull();
      expect(mcpRelayBinary("nodetool-mcp-relay", opts)).toBeNull();
      expect(
        mcpRelayBinary("   ", {
          ...opts,
          env: { NODETOOL_MCP_RELAY_PATH: " /missing/env " }
        })
      ).toBeNull();
      expect(
        mcpRelayBinary("   ", {
          ...opts,
          env: { NODETOOL_MCP_RELAY_PATH: "./nodetool-mcp-relay" }
        })
      ).toBeNull();
      expect(
        mcpRelayBinary("   ", {
          ...opts,
          env: { NODETOOL_MCP_RELAY_PATH: "nodetool-mcp-relay" }
        })
      ).toBeNull();
    });
  });
});
