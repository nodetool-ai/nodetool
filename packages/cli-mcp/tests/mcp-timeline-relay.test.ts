/**
 * `nodetool-mcp install --timeline` registers nodetool-mcp-relay under the name
 * nodetool-timeline. Every test runs against a temp HOME and temp config
 * paths. None touches a real client config.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RelaySidecarNodeError,
  findRelay,
  mcpRelayBinary,
  mcpRelayPlatformPackageName,
  readNativeRelayEntry,
  relayCandidates,
  relayLaunch,
  relayProcessEnv,
  removeNativeRelayEntry,
  resolveRelay,
  resolveRelayService,
  writeNativeRelayEntry
} from "../src/commands/timeline-relay.js";

const probeMcpLaunch = vi.hoisted(() => vi.fn());
vi.mock("@nodetool-ai/websocket/mcp-client-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@nodetool-ai/websocket/mcp-client-config")>()),
  probeMcpLaunch
}));
const { registerMcpClientCommands } = await import("../src/commands/mcp.js");

let home: string;
const saved = {
  HOME: process.env["HOME"],
  USERPROFILE: process.env["USERPROFILE"],
  CODEX_HOME: process.env["CODEX_HOME"],
  NODETOOL_MCP_RELAY_PATH: process.env["NODETOOL_MCP_RELAY_PATH"],
  NODETOOL_NODE: process.env["NODETOOL_NODE"],
  PATH: process.env["PATH"],
  OPENAI_API_KEY: process.env["OPENAI_API_KEY"],
  SECRETS_MASTER_KEY: process.env["SECRETS_MASTER_KEY"],
  NODETOOL_SIDECAR_TOKEN: process.env["NODETOOL_SIDECAR_TOKEN"]
};

function writeFakeExecutable(filePath: string): void {
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, "#!/bin/sh\n");
  chmodSync(filePath, 0o755);
}

function initFakeNodetoolCheckout(root: string): void {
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
}

function fakeRelay(relPath = join("bin", "nodetool-mcp-relay")): string {
  const path = join(home, relPath);
  writeFakeExecutable(path);
  return path;
}

async function run(argv: string[]): Promise<number | undefined> {
  const program = new Command();
  program.exitOverride();
  registerMcpClientCommands(program.command("mcp"));
  process.exitCode = undefined;
  await program.parseAsync(["mcp", ...argv], { from: "user" });
  const code = process.exitCode;
  process.exitCode = undefined;
  return code;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nodetool-timeline-mcp-"));
  process.env["HOME"] = home;
  process.env["USERPROFILE"] = home;
  delete process.env["CODEX_HOME"];
  delete process.env["NODETOOL_MCP_RELAY_PATH"];
  delete process.env["NODETOOL_NODE"];
  delete process.env["OPENAI_API_KEY"];
  delete process.env["SECRETS_MASTER_KEY"];
  delete process.env["NODETOOL_SIDECAR_TOKEN"];
  probeMcpLaunch.mockReset();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("mcpRelayBinary", () => {
  it("computes the bundled daemon platform package name", () => {
    expect(mcpRelayPlatformPackageName("darwin", "arm64")).toBe("@nodetool-ai/daemon-darwin-arm64");
    expect(mcpRelayPlatformPackageName("linux", "x64")).toBe("@nodetool-ai/daemon-linux-x64");
    expect(mcpRelayPlatformPackageName("win32", "x64")).toBe("@nodetool-ai/daemon-win32-x64");
  });

  it("resolves explicit, NODETOOL_MCP_RELAY_PATH, and bundled @nodetool-ai/daemon-<target> in order and fails closed on invalid overrides", () => {
    const existing = new Set([
      "/explicit/relay",
      "/env/relay",
      "/pkg/bin/nodetool-mcp-relay"
    ]);
    const baseOptions = {
      platform: "linux" as const,
      arch: "x64",
      env: {},
      exists: (p: string) => existing.has(p),
      resolvePackageDir: (name: string) =>
        name === "@nodetool-ai/daemon-linux-x64" ? "/pkg" : null
    };

    expect(
      mcpRelayBinary("/explicit/relay", {
        ...baseOptions,
        env: { NODETOOL_MCP_RELAY_PATH: "/env/relay" }
      })
    ).toBe("/explicit/relay");
    expect(
      mcpRelayBinary("  ", {
        ...baseOptions,
        env: { NODETOOL_MCP_RELAY_PATH: " /env/relay " }
      })
    ).toBe("/env/relay");
    expect(mcpRelayBinary(undefined, baseOptions)).toBe("/pkg/bin/nodetool-mcp-relay");
    expect(mcpRelayBinary("/missing/relay", baseOptions)).toBeNull();
    expect(mcpRelayBinary("./relay", baseOptions)).toBeNull();
    expect(
      mcpRelayBinary(undefined, {
        ...baseOptions,
        env: { NODETOOL_MCP_RELAY_PATH: "./relay" }
      })
    ).toBeNull();
    expect(
      mcpRelayBinary(undefined, {
        ...baseOptions,
        exists: () => false
      })
    ).toBeNull();
  });

  it("resolves nodetool-mcp-relay.exe from the bundled package on Windows", () => {
    const winBin = "C:\\pkg\\bin\\nodetool-mcp-relay.exe";
    expect(
      mcpRelayBinary(undefined, {
        platform: "win32",
        arch: "x64",
        env: {},
        exists: (p) => p === winBin,
        resolvePackageDir: (name) =>
          name === "@nodetool-ai/daemon-win32-x64" ? "C:\\pkg" : null
      })
    ).toBe(winBin);
  });
});

describe("relay search order", () => {
  it("prefers --relay, NODETOOL_MCP_RELAY_PATH, installed macOS app, bundled @nodetool-ai/daemon-<target> (bin and root), then checkout build (OP9/OP25)", () => {
    const list = relayCandidates({
      explicit: "/x/relay",
      home: "/h",
      platform: "darwin",
      arch: "arm64",
      env: { NODETOOL_MCP_RELAY_PATH: "/env/relay" },
      cwd: "/nowhere",
      moduleDir: "/nowhere",
      resolvePackageDir: (name) =>
        name === "@nodetool-ai/daemon-darwin-arm64" ? "/pkg/daemon-darwin-arm64" : null
    });
    expect(list).toEqual([
      "/x/relay",
      "/env/relay",
      "/Applications/NodeTool Timeline.app/Contents/Helpers/nodetool-mcp-relay",
      "/h/Applications/NodeTool Timeline.app/Contents/Helpers/nodetool-mcp-relay",
      "/pkg/daemon-darwin-arm64/bin/nodetool-mcp-relay",
      "/pkg/daemon-darwin-arm64/nodetool-mcp-relay"
    ]);
  });

  it("falls back cleanly to macOS app bundles when no bundled daemon package is installed", () => {
    const list = relayCandidates({
      explicit: "/x/relay",
      home: "/h",
      platform: "darwin",
      env: {},
      cwd: "/nowhere",
      moduleDir: "/nowhere",
      resolvePackageDir: () => null
    });
    expect(list).toEqual([
      "/x/relay",
      "/Applications/NodeTool Timeline.app/Contents/Helpers/nodetool-mcp-relay",
      "/h/Applications/NodeTool Timeline.app/Contents/Helpers/nodetool-mcp-relay"
    ]);
  });

  it("uses the .exe name on Windows with installed app ahead of bundled package (OP9/OP25)", () => {
    const list = relayCandidates({
      home: "C:\\h",
      platform: "win32",
      arch: "x64",
      env: { LOCALAPPDATA: "C:\\L" },
      cwd: "/nowhere",
      moduleDir: "/nowhere",
      resolvePackageDir: (name) =>
        name === "@nodetool-ai/daemon-win32-x64" ? "C:\\pkg" : null
    });
    expect(list).toEqual([
      "C:\\L\\Programs\\NodeTool Timeline\\nodetool-mcp-relay.exe",
      "C:\\pkg\\bin\\nodetool-mcp-relay.exe",
      "C:\\pkg\\nodetool-mcp-relay.exe"
    ]);
  });

  it("skips ephemeral _npx cache paths for bundled daemon packages (OP9)", () => {
    const posixList = relayCandidates({
      home: "/h",
      platform: "darwin",
      arch: "arm64",
      env: {},
      cwd: "/nowhere",
      moduleDir: "/nowhere",
      resolvePackageDir: () =>
        "/h/.npm/_npx/abcdef123456/node_modules/@nodetool-ai/daemon-darwin-arm64"
    });
    expect(posixList.some((p) => p.includes("_npx"))).toBe(false);

    const winList = relayCandidates({
      home: "C:\\h",
      platform: "win32",
      arch: "x64",
      env: { LOCALAPPDATA: "C:\\L" },
      cwd: "/nowhere",
      moduleDir: "/nowhere",
      resolvePackageDir: () =>
        "C:\\Users\\dev\\AppData\\Local\\npm-cache\\_npx\\1234\\node_modules\\@nodetool-ai\\daemon-win32-x64"
    });
    expect(winList.some((p) => p.includes("_npx"))).toBe(false);

    expect(() =>
      findRelay({
        home,
        platform: "linux",
        arch: "x64",
        env: {},
        cwd: "/nowhere",
        moduleDir: "/nowhere",
        resolvePackageDir: () =>
          join(home, ".npm", "_npx", "deadbeef", "node_modules", "@nodetool-ai", "daemon-linux-x64")
      })
    ).toThrow(/_npx/);
  });

  it("prefers bundled @nodetool-ai/daemon-<target> over dev checkout builds in findRelay and finds root-level package exe (OP25)", () => {
    const pkgDir = join(home, "node_modules", "@nodetool-ai", "daemon-linux-x64");
    const bundled = join(pkgDir, "bin", "nodetool-mcp-relay");
    writeFakeExecutable(bundled);

    const root = join(home, "repo");
    initFakeNodetoolCheckout(root);
    writeFakeExecutable(join(root, "native", "timeline", "build", "nodetool-mcp-relay"));

    expect(
      findRelay({
        home,
        platform: "linux",
        arch: "x64",
        env: {},
        moduleDir: join(root, "packages"),
        resolvePackageDir: (name) => (name === "@nodetool-ai/daemon-linux-x64" ? pkgDir : null)
      })
    ).toBe(bundled);

    const rootPkgDir = join(home, "root-pkg");
    const rootExe = join(rootPkgDir, "nodetool-mcp-relay");
    writeFakeExecutable(rootExe);
    expect(
      findRelay({
        home,
        platform: "linux",
        arch: "x64",
        env: {},
        moduleDir: "/nowhere",
        resolvePackageDir: () => rootPkgDir
      })
    ).toBe(rootExe);
  });

  it("prefers NODETOOL_MCP_RELAY_PATH over bundled package in findRelay and errors when missing or non-executable (OP25)", () => {
    const envRelay = fakeRelay(join("override", "nodetool-mcp-relay"));
    const pkgDir = join(home, "pkg");
    writeFakeExecutable(join(pkgDir, "bin", "nodetool-mcp-relay"));

    expect(
      findRelay({
        home,
        platform: "linux",
        arch: "x64",
        env: { NODETOOL_MCP_RELAY_PATH: envRelay },
        cwd: "/nowhere",
        moduleDir: "/nowhere",
        resolvePackageDir: () => pkgDir
      })
    ).toBe(envRelay);

    expect(() =>
      findRelay({
        home,
        platform: "linux",
        arch: "x64",
        env: { NODETOOL_MCP_RELAY_PATH: join(home, "missing-env-relay") },
        cwd: "/nowhere",
        moduleDir: "/nowhere",
        resolvePackageDir: () => pkgDir
      })
    ).toThrow(/NODETOOL_MCP_RELAY_PATH/);

    if (process.platform !== "win32") {
      const nonExec = join(home, "non-exec-relay");
      writeFileSync(nonExec, "#!/bin/sh\n");
      chmodSync(nonExec, 0o644);
      expect(() =>
        findRelay({
          home,
          platform: "linux",
          arch: "x64",
          env: { NODETOOL_MCP_RELAY_PATH: nonExec },
          cwd: "/nowhere",
          moduleDir: "/nowhere",
          resolvePackageDir: () => pkgDir
        })
      ).toThrow(/not executable/i);
    }
  });

  it("ignores untrusted cwd checkouts for dev build discovery (CA4)", () => {
    const untrusted = join(home, "untrusted");
    mkdirSync(join(untrusted, "native", "timeline", "build"), { recursive: true });
    writeFileSync(join(untrusted, "native", "timeline", "build", "nodetool-mcp-relay"), "");
    mkdirSync(join(untrusted, "native", "mcp", "build-release"), { recursive: true });
    writeFileSync(join(untrusted, "native", "mcp", "build-release", "nodetool-mcp-relay"), "");

    const list = relayCandidates({
      home,
      platform: "linux",
      env: {},
      cwd: join(untrusted, "packages"),
      moduleDir: "/nowhere",
      resolvePackageDir: () => null
    });
    expect(list).toEqual([]);

    expect(() =>
      findRelay({
        home,
        platform: "linux",
        env: {},
        cwd: join(untrusted, "packages"),
        moduleDir: "/nowhere",
        resolvePackageDir: () => null
      })
    ).toThrow(/--relay/);
  });

  it("finds a dev build from the CLI module checkout when bundled package is absent", () => {
    const root = join(home, "repo");
    initFakeNodetoolCheckout(root);
    const exe = join(root, "native", "timeline", "build", "nodetool-mcp-relay");
    writeFakeExecutable(exe);
    expect(
      findRelay({
        home,
        platform: "linux",
        env: {},
        cwd: "/nowhere",
        moduleDir: join(root, "packages"),
        resolvePackageDir: () => null
      })
    ).toBe(exe);

    const standaloneRoot = join(home, "standalone");
    initFakeNodetoolCheckout(standaloneRoot);
    const standaloneExe = join(standaloneRoot, "native", "mcp", "build-release", "nodetool-mcp-relay");
    writeFakeExecutable(standaloneExe);
    expect(
      findRelay({
        home,
        platform: "linux",
        env: {},
        cwd: "/nowhere",
        moduleDir: join(standaloneRoot, "packages"),
        resolvePackageDir: () => null
      })
    ).toBe(standaloneExe);
  });

  it("fails with a message that names --relay, NODETOOL_MCP_RELAY_PATH, and the platform package", () => {
    expect(() =>
      findRelay({
        home,
        platform: "linux",
        arch: "x64",
        env: {},
        cwd: "/nonexistent-x",
        moduleDir: "/nonexistent-x",
        resolvePackageDir: () => null
      })
    ).toThrow(/--relay[\s\S]*NODETOOL_MCP_RELAY_PATH|@nodetool-ai\/daemon-linux-x64[\s\S]*--relay/);
  });

  it("fails when an explicit path does not exist", () => {
    expect(() =>
      findRelay({ explicit: join(home, "nope"), home, env: {}, resolvePackageDir: () => null })
    ).toThrow(/--relay/);
  });

  it("stops dev checkout discovery at node_modules and requires NodeTool repo markers (CA2-14/CB2-16)", () => {
    const untrustedRepo = join(home, "untrusted-parent");
    mkdirSync(join(untrustedRepo, "packages", "cli-mcp"), { recursive: true });
    writeFileSync(
      join(untrustedRepo, "package.json"),
      JSON.stringify({ name: "nodetool", workspaces: ["packages/cli-mcp"] }),
      "utf8"
    );
    writeFileSync(
      join(untrustedRepo, "packages", "cli-mcp", "package.json"),
      JSON.stringify({ name: "@nodetool-ai/cli-mcp" }),
      "utf8"
    );
    mkdirSync(join(untrustedRepo, "native", "timeline", "build"), { recursive: true });
    const untrustedExe = join(untrustedRepo, "native", "timeline", "build", "nodetool-mcp-relay");
    writeFileSync(untrustedExe, "#!/bin/sh\n");
    chmodSync(untrustedExe, 0o755);

    const installedModuleDir = join(
      untrustedRepo,
      "node_modules",
      "@nodetool-ai",
      "cli-mcp",
      "dist",
      "commands"
    );
    mkdirSync(installedModuleDir, { recursive: true });

    expect(
      relayCandidates({
        home,
        platform: "linux",
        env: {},
        moduleDir: installedModuleDir,
        resolvePackageDir: () => null
      })
    ).toEqual([]);

    const nonNodetoolRoot = join(home, "other-project");
    mkdirSync(join(nonNodetoolRoot, "native", "timeline", "build"), { recursive: true });
    const otherExe = join(nonNodetoolRoot, "native", "timeline", "build", "nodetool-mcp-relay");
    writeFileSync(otherExe, "#!/bin/sh\n");
    chmodSync(otherExe, 0o755);

    expect(
      relayCandidates({
        home,
        platform: "linux",
        env: {},
        moduleDir: join(nonNodetoolRoot, "packages", "cli-mcp", "dist", "commands"),
        resolvePackageDir: () => null
      })
    ).toEqual([]);
  });

  it("requires executable permission for auto-discovered candidates and skips non-executable files (OP2-15/CB2-16/SOL2-11)", () => {
    if (process.platform === "win32") {
      return;
    }
    const pkgDir = join(home, "exec-check-pkg");
    mkdirSync(join(pkgDir, "bin"), { recursive: true });
    const nonExecBin = join(pkgDir, "bin", "nodetool-mcp-relay");
    writeFileSync(nonExecBin, "#!/bin/sh\n");
    chmodSync(nonExecBin, 0o644);

    // Only a non-executable file exists: must not return it.
    expect(() =>
      resolveRelay({
        home,
        platform: "linux",
        arch: "x64",
        env: {},
        moduleDir: "/nowhere",
        resolvePackageDir: () => pkgDir
      })
    ).toThrow(/--relay/);

    // Adding an executable lower-priority candidate (package root) lets discovery continue past bin/.
    const execRoot = join(pkgDir, "nodetool-mcp-relay");
    writeFileSync(execRoot, "#!/bin/sh\n");
    chmodSync(execRoot, 0o755);
    expect(
      resolveRelay({
        home,
        platform: "linux",
        arch: "x64",
        env: {},
        moduleDir: "/nowhere",
        resolvePackageDir: () => pkgDir
      })
    ).toEqual({ path: execRoot, source: "bundled-package" });
  });

  it("skips pnpm dlx, bunx, and yarn dlx ephemeral cache paths (OP2-15/CB2-16)", () => {
    const ephemeralCases: Array<{
      platform: NodeJS.Platform;
      arch: string;
      pkgDir: string;
      needle: string;
    }> = [
      {
        platform: "linux",
        arch: "x64",
        pkgDir: "/h/.cache/pnpm/dlx/abcdef1234/192a/node_modules/@nodetool-ai/daemon-linux-x64",
        needle: "pnpm/dlx"
      },
      {
        platform: "win32",
        arch: "x64",
        pkgDir:
          "C:\\Users\\dev\\AppData\\Local\\pnpm-cache\\dlx\\abcdef\\node_modules\\@nodetool-ai\\daemon-win32-x64",
        needle: "pnpm-cache"
      },
      {
        platform: "darwin",
        arch: "arm64",
        pkgDir: "/tmp/bunx-501-@nodetool-ai+cli-mcp@latest/node_modules/@nodetool-ai/daemon-darwin-arm64",
        needle: "bunx-"
      },
      {
        platform: "linux",
        arch: "x64",
        pkgDir: "/tmp/xfs-1234abcd/dlx-9876/node_modules/@nodetool-ai/daemon-linux-x64",
        needle: "dlx-"
      }
    ];
    for (const tc of ephemeralCases) {
      const list = relayCandidates({
        home: tc.platform === "win32" ? "C:\\h" : "/h",
        platform: tc.platform,
        arch: tc.arch,
        env: {},
        moduleDir: "/nowhere",
        resolvePackageDir: () => tc.pkgDir
      });
      expect(list.some((p) => p.includes(tc.needle)), `should skip ${tc.pkgDir}`).toBe(false);
    }

    expect(() =>
      findRelay({
        home,
        platform: "linux",
        arch: "x64",
        env: {},
        moduleDir: "/nowhere",
        resolvePackageDir: () =>
          join(home, ".cache", "pnpm", "dlx", "deadbeef", "node_modules", "@nodetool-ai", "daemon-linux-x64")
      })
    ).toThrow(/ephemeral package runner cache/);
  });
});

describe("entry writers", () => {
  const relay = "/opt/nt/nodetool-mcp-relay";

  it("writes, reads and removes the entry for every client without touching others", () => {
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { nodetool: { command: "nodetool-mcp" } } })
    );
    for (const client of ["claude", "codex", "opencode", "antigravity"] as const) {
      const path = writeNativeRelayEntry("timeline", client, relay, home);
      expect(path.startsWith(home)).toBe(true);
      expect(readNativeRelayEntry("timeline", client, home)).toEqual({
        transport: "stdio",
        command: relay,
        args: ["--app", "timeline"],
        env: { NODETOOL_NODE: process.execPath }
      });
      expect(removeNativeRelayEntry("timeline", client, home)).toBe(true);
      expect(readNativeRelayEntry("timeline", client, home)).toBeNull();
      expect(removeNativeRelayEntry("timeline", client, home)).toBe(false);
    }
    const claude = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8"));
    expect(claude.mcpServers.nodetool).toEqual({ command: "nodetool-mcp" });
  });
});

describe("nodetool-mcp install --timeline", () => {
  it("documents bundled @nodetool-ai/daemon-<target>, env, app-bundle, and checkout fallback in --help", () => {
    const program = new Command();
    const mcp = program.command("mcp");
    registerMcpClientCommands(mcp);
    const install = mcp.commands.find((cmd) => cmd.name() === "install");
    expect(install).toBeDefined();
    const help = install!.helpInformation().replace(/\s+/g, " ");
    expect(help).toContain("NODETOOL_MCP_RELAY_PATH");
    expect(help).toContain("@nodetool-ai/daemon-<target>");
    expect(help).toContain("installed app");
    expect(help).toContain("dev checkout build");
  });

  it("writes the relay entry to the selected client", async () => {
    const relay = fakeRelay();
    probeMcpLaunch.mockResolvedValue({ tools: ["a"], elapsedMs: 5 });
    expect(await run(["install", "--timeline", "--claude", "--relay", relay])).toBeUndefined();
    const config = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8"));
    expect(config.mcpServers["nodetool-timeline"]).toMatchObject({
      command: relay,
      args: ["--app", "timeline"]
    });
    expect(config.mcpServers["nodetool"]).toBeUndefined();
    expect(probeMcpLaunch).toHaveBeenCalledOnce();
  });

  it("resolves the relay from NODETOOL_MCP_RELAY_PATH when --relay is omitted", async () => {
    const relay = fakeRelay();
    process.env["NODETOOL_MCP_RELAY_PATH"] = relay;
    probeMcpLaunch.mockResolvedValue({ tools: ["a"], elapsedMs: 3 });
    expect(await run(["install", "--timeline", "--claude"])).toBeUndefined();
    const config = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8"));
    expect(config.mcpServers["nodetool-timeline"]).toMatchObject({
      command: relay,
      args: ["--app", "timeline"]
    });
  });

  it("exits 1 and writes nothing when the relay is not found", async () => {
    expect(
      await run(["install", "--timeline", "--claude", "--relay", join(home, "missing")])
    ).toBe(1);
    expect(() => readFileSync(join(home, ".claude.json"))).toThrow();
  });

  it("exits 1 and writes nothing when the relay fails its check", async () => {
    probeMcpLaunch.mockRejectedValue(new Error("boom"));
    expect(await run(["install", "--timeline", "--claude", "--relay", fakeRelay()])).toBe(1);
    expect(() => readFileSync(join(home, ".claude.json"))).toThrow();
  });

  it("uninstall --timeline removes only the relay entry, and status --check probes it", async () => {
    const relay = fakeRelay();
    await run(["install", "--timeline", "--claude", "--no-verify", "--relay", relay]);
    probeMcpLaunch.mockResolvedValue({ tools: ["a", "b"], elapsedMs: 1 });
    expect(await run(["status", "--timeline", "--check"])).toBeUndefined();
    expect(probeMcpLaunch).toHaveBeenCalledWith({
      transport: "stdio",
      command: relay,
      args: ["--app", "timeline"],
      env: { NODETOOL_NODE: process.execPath }
    });
    expect(await run(["uninstall", "--timeline", "--claude"])).toBeUndefined();
    expect(readNativeRelayEntry("timeline", "claude", home)).toBeNull();
  });
});

describe("nodetool-mcp install --node-editor", () => {
  it("searches the bundled daemon package, NodeTool Node Editor bundle, and dev builds", () => {
    const list = relayCandidates({
      target: "node-editor",
      explicit: "/x/relay",
      home: "/h",
      platform: "darwin",
      arch: "arm64",
      env: {},
      cwd: "/nowhere",
      moduleDir: "/nowhere",
      resolvePackageDir: (name) =>
        name === "@nodetool-ai/daemon-darwin-arm64" ? "/pkg" : null
    });
    expect(list).toEqual([
      "/x/relay",
      "/Applications/NodeTool Node Editor.app/Contents/Helpers/nodetool-mcp-relay",
      "/h/Applications/NodeTool Node Editor.app/Contents/Helpers/nodetool-mcp-relay",
      "/pkg/bin/nodetool-mcp-relay",
      "/pkg/nodetool-mcp-relay"
    ]);

    const root = join(home, "repo");
    initFakeNodetoolCheckout(root);
    const exe = join(root, "native", "node-editor", "build-release", "nodetool-mcp-relay");
    writeFakeExecutable(exe);
    expect(
      findRelay({
        target: "node-editor",
        home,
        platform: "linux",
        env: {},
        cwd: "/nowhere",
        moduleDir: join(root, "packages"),
        resolvePackageDir: () => null
      })
    ).toBe(exe);
  });

  it("installs, checks status, and uninstalls nodetool-node-editor without touching nodetool-timeline", async () => {
    const relay = fakeRelay();
    await run(["install", "--timeline", "--claude", "--no-verify", "--relay", relay]);
    probeMcpLaunch.mockResolvedValue({ tools: ["execute_code", "run_workflow"], elapsedMs: 4 });
    expect(await run(["install", "--node-editor", "--claude", "--relay", relay])).toBeUndefined();
    const config = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8"));
    expect(config.mcpServers["nodetool-node-editor"]).toMatchObject({
      command: relay,
      args: ["--app", "node-editor", "--title", "NodeTool Node Editor"]
    });
    expect(config.mcpServers["nodetool-timeline"]).toMatchObject({
      command: relay,
      args: ["--app", "timeline"]
    });
    expect(await run(["status", "--node-editor", "--check"])).toBeUndefined();
    expect(probeMcpLaunch).toHaveBeenLastCalledWith({
      transport: "stdio",
      command: relay,
      args: ["--app", "node-editor", "--title", "NodeTool Node Editor"],
      env: { NODETOOL_NODE: process.execPath }
    });
    expect(await run(["uninstall", "--node-editor", "--claude"])).toBeUndefined();
    expect(readNativeRelayEntry("node-editor", "claude", home)).toBeNull();
    expect(readNativeRelayEntry("timeline", "claude", home)).not.toBeNull();
  });

  it("rejects --timeline and --node-editor together", async () => {
    expect(await run(["install", "--timeline", "--node-editor", "--claude", "--no-verify"])).toBe(1);
    expect(await run(["status", "--timeline", "--node-editor"])).toBe(1);
    expect(await run(["uninstall", "--timeline", "--node-editor", "--claude"])).toBe(1);
  });
});

describe("resolveRelayService and relayProcessEnv", () => {
  it("exposes typed ResolvedService diagnostics including ephemeral_cache_excluded", () => {
    const ephemeralDir = join(
      home,
      ".npm",
      "_npx",
      "deadbeef",
      "node_modules",
      "@nodetool-ai",
      "daemon-linux-x64"
    );
    writeFakeExecutable(join(ephemeralDir, "bin", "nodetool-mcp-relay"));
    expect(
      resolveRelayService({
        home,
        platform: "linux",
        arch: "x64",
        env: {},
        moduleDir: "/nowhere",
        resolvePackageDir: () => ephemeralDir
      })
    ).toMatchObject({
      status: "unavailable",
      service: "nodetool-mcp-relay",
      reason: "ephemeral_cache_excluded"
    });
  });

  it("populates NODETOOL_NODE via resolveSidecarNode without passing Electron without ELECTRON_RUN_AS_NODE=1", () => {
    const nodeEnv = relayProcessEnv(
      { PATH: "/usr/bin" },
      {
        platform: "linux",
        execPath: "/usr/local/bin/node",
        versions: { node: "24.0.0" },
        isExecutable: (p) => p === "/usr/local/bin/node"
      }
    );
    expect(nodeEnv["NODETOOL_NODE"]).toBe("/usr/local/bin/node");
    expect(nodeEnv["ELECTRON_RUN_AS_NODE"]).toBeUndefined();

    const electronBlocked = relayProcessEnv(
      { PATH: "/usr/bin" },
      {
        platform: "darwin",
        execPath: "/Applications/Nodetool.app/Contents/MacOS/Nodetool",
        versions: { node: "24.0.0", electron: "35.0.0" },
        isExecutable: () => true
      }
    );
    expect(electronBlocked["NODETOOL_NODE"]).toBeUndefined();

    const electronRunAsNode = relayProcessEnv(
      { PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1" },
      {
        platform: "darwin",
        execPath: "/Applications/Nodetool.app/Contents/MacOS/Nodetool",
        versions: { node: "24.0.0", electron: "35.0.0" },
        isExecutable: () => true
      }
    );
    expect(electronRunAsNode["NODETOOL_NODE"]).toBe(
      "/Applications/Nodetool.app/Contents/MacOS/Nodetool"
    );
    expect(electronRunAsNode["ELECTRON_RUN_AS_NODE"]).toBe("1");

    const preserved = relayProcessEnv(
      { NODETOOL_NODE: "/custom/node" },
      {
        platform: "linux",
        execPath: "/usr/local/bin/node",
        versions: { node: "24.0.0" },
        isFile: (p) => p === "/custom/node",
        isExecutable: (p) => p === "/custom/node"
      }
    );
    expect(preserved["NODETOOL_NODE"]).toBe("/custom/node");
  });

  it("F3/SOL-3: rejects relative or bare NODETOOL_MCP_RELAY_PATH even with a CWD decoy executable and requires invocationDir for relative --relay", () => {
    const decoyDir = join(home, "cwd-decoy");
    const exeName = process.platform === "win32" ? "nodetool-mcp-relay.exe" : "nodetool-mcp-relay";
    const decoyExe = join(decoyDir, exeName);
    writeFakeExecutable(decoyExe);

    const prevCwd = process.cwd();
    process.chdir(decoyDir);
    try {
      // Relative or bare env override is NEVER resolved against cwd.
      expect(() =>
        resolveRelay({
          home,
          env: { NODETOOL_MCP_RELAY_PATH: `./${exeName}` },
          moduleDir: "/nowhere",
          resolvePackageDir: () => null
        })
      ).toThrow(/NODETOOL_MCP_RELAY_PATH[\s\S]*absolute/);

      expect(() =>
        resolveRelay({
          home,
          env: { NODETOOL_MCP_RELAY_PATH: exeName },
          moduleDir: "/nowhere",
          resolvePackageDir: () => null
        })
      ).toThrow(/NODETOOL_MCP_RELAY_PATH[\s\S]*absolute/);

      expect(
        resolveRelayService({
          home,
          env: { NODETOOL_MCP_RELAY_PATH: `./${exeName}` },
          moduleDir: "/nowhere",
          resolvePackageDir: () => null
        })
      ).toMatchObject({
        status: "invalid",
        source: "env",
        reason: "invalid_override"
      });

      expect(mcpRelayBinary(undefined, { env: { NODETOOL_MCP_RELAY_PATH: `./${exeName}` } })).toBeNull();
      expect(mcpRelayBinary(undefined, { env: { NODETOOL_MCP_RELAY_PATH: exeName } })).toBeNull();

      // Relative explicit --relay fails without invocationDir, and succeeds ONLY with explicit invocationDir.
      expect(() =>
        resolveRelay({
          explicit: `./${exeName}`,
          home,
          env: {},
          moduleDir: "/nowhere",
          resolvePackageDir: () => null
        })
      ).toThrow(/--relay[\s\S]*absolute/);

      expect(
        resolveRelay({
          explicit: `./${exeName}`,
          invocationDir: decoyDir,
          home,
          env: {},
          moduleDir: "/nowhere",
          resolvePackageDir: () => null
        })
      ).toEqual({ path: decoyExe, source: "explicit" });
    } finally {
      process.chdir(prevCwd);
    }
  });

  it("F6/SOL-5: validates explicit and inherited NODETOOL_NODE strictly via resolveSidecarNode and rejects relative/non-executable/Electron overrides", () => {
    const decoyDir = join(home, "node-decoy");
    const decoyNode = join(decoyDir, "node");
    writeFakeExecutable(decoyNode);

    const prevCwd = process.cwd();
    process.chdir(decoyDir);
    try {
      // Relative inherited NODETOOL_NODE rejected even with CWD decoy
      expect(() => relayProcessEnv({ NODETOOL_NODE: "./node" })).toThrow(RelaySidecarNodeError);
      expect(() => relayLaunch("/opt/nt/nodetool-mcp-relay", "timeline", { env: { NODETOOL_NODE: "./node" } })).toThrow(
        RelaySidecarNodeError
      );
      expect(() => relayProcessEnv({ NODETOOL_NODE: "node" })).toThrow(RelaySidecarNodeError);

      // Missing absolute NODETOOL_NODE rejected
      expect(() => relayProcessEnv({ NODETOOL_NODE: join(decoyDir, "missing-node") })).toThrow(
        RelaySidecarNodeError
      );

      // Non-executable NODETOOL_NODE rejected on POSIX
      if (process.platform !== "win32") {
        const nonExecNode = join(decoyDir, "non-exec-node");
        writeFileSync(nonExecNode, "#!/bin/sh\n");
        chmodSync(nonExecNode, 0o644);
        expect(() => relayProcessEnv({ NODETOOL_NODE: nonExecNode })).toThrow(
          RelaySidecarNodeError
        );
      }

      // Electron binary in NODETOOL_NODE without ELECTRON_RUN_AS_NODE=1 rejected
      expect(() =>
        relayProcessEnv(
          { NODETOOL_NODE: "/Applications/Electron.app/Contents/MacOS/Electron" },
          {
            platform: "darwin",
            isFile: () => true,
            isExecutable: () => true
          }
        )
      ).toThrow(RelaySidecarNodeError);
    } finally {
      process.chdir(prevCwd);
    }
  });

  it("F6/F15/ASTRA-9: install refuses invalid NODETOOL_NODE without writing configs, and persists ONLY validated non-secret NODETOOL_NODE for empty-PATH execution", async () => {
    const relay = fakeRelay();
    process.env["NODETOOL_NODE"] = "./relative-node";
    expect(await run(["install", "--timeline", "--claude", "--no-verify", "--relay", relay])).toBe(1);
    expect(() => readFileSync(join(home, ".claude.json"))).toThrow();

    // Valid NODETOOL_NODE with unrelated secrets in parent env: ONLY non-secret NODETOOL_NODE is persisted.
    process.env["NODETOOL_NODE"] = process.execPath;
    process.env["OPENAI_API_KEY"] = "sk-secret-must-not-persist";
    process.env["SECRETS_MASTER_KEY"] = "master-secret-must-not-persist";
    process.env["NODETOOL_SIDECAR_TOKEN"] = "sidecar-token-must-not-persist";
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });

    expect(
      await run([
        "install",
        "--timeline",
        "--claude",
        "--codex",
        "--opencode",
        "--antigravity",
        "--no-verify",
        "--relay",
        relay
      ])
    ).toBeUndefined();

    const claudeRaw = readFileSync(join(home, ".claude.json"), "utf8");
    const codexRaw = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    const opencodeRaw = readFileSync(join(home, ".config", "opencode", "opencode.json"), "utf8");
    const antigravityRaw = readFileSync(join(home, ".gemini", "config", "mcp_config.json"), "utf8");

    for (const raw of [claudeRaw, codexRaw, opencodeRaw, antigravityRaw]) {
      expect(raw).toContain("NODETOOL_NODE");
      expect(raw).not.toContain("sk-secret-must-not-persist");
      expect(raw).not.toContain("master-secret-must-not-persist");
      expect(raw).not.toContain("sidecar-token-must-not-persist");
    }

    for (const client of ["claude", "codex", "opencode", "antigravity"] as const) {
      const persisted = readNativeRelayEntry("timeline", client, home);
      expect(persisted).toEqual({
        transport: "stdio",
        command: relay,
        args: ["--app", "timeline"],
        env: { NODETOOL_NODE: process.execPath }
      });
    }

    // Empty-PATH launch verification: execute the persisted relay command with PATH="" and ONLY persisted env.
    if (process.platform !== "win32") {
      const probeRelay = join(home, "bin", "probe-relay");
      writeFileSync(
        probeRelay,
        `#!/bin/sh\nexec "$NODETOOL_NODE" -e "process.stdout.write(JSON.stringify({ node: process.env.NODETOOL_NODE, path: process.env.PATH, argv: process.argv.slice(1) }))" -- "$@"\n`
      );
      chmodSync(probeRelay, 0o755);
      writeNativeRelayEntry("timeline", "claude", probeRelay, home);
      const persisted = readNativeRelayEntry("timeline", "claude", home);
      expect(persisted?.transport).toBe("stdio");
      if (persisted?.transport === "stdio") {
        const out = execFileSync(persisted.command, persisted.args, {
          env: { PATH: "", ...(persisted.env ?? {}) },
          encoding: "utf8"
        });
        expect(JSON.parse(out)).toEqual({
          node: process.execPath,
          path: "",
          argv: ["--app", "timeline"]
        });
      }
    }
  });

  it("ASTRA2-12: repeated relay install/update preserves user-defined settings and env keys across all 4 MCP clients while clearing obsolete managed keys", async () => {
    const relay1 = fakeRelay(join("v1", "nodetool-mcp-relay"));
    const relay2 = fakeRelay(join("v2", "nodetool-mcp-relay"));
    const serverName = "nodetool-timeline";

    const claudePath = join(home, ".claude.json");
    const opencodePath = join(home, ".config", "opencode", "opencode.json");
    const antigravityPath = join(home, ".gemini", "config", "mcp_config.json");
    const codexPath = join(home, ".codex", "config.toml");

    mkdirSync(join(home, ".config", "opencode"), { recursive: true });
    mkdirSync(join(home, ".gemini", "config"), { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });

    writeFileSync(
      claudePath,
      JSON.stringify({
        mcpServers: {
          [serverName]: {
            type: "stdio",
            command: "/old/relay",
            args: ["--old"],
            timeout: 45000,
            disabled: true,
            env: {
              MY_CUSTOM_FLAG: "keep-claude",
              NODETOOL_NODE: "/stale/node",
              ELECTRON_RUN_AS_NODE: "1"
            }
          }
        }
      })
    );
    writeFileSync(
      opencodePath,
      JSON.stringify({
        mcp: {
          [serverName]: {
            type: "local",
            command: ["/old/relay", "--old"],
            enabled: false,
            timeout: 30000,
            environment: {
              MY_CUSTOM_FLAG: "keep-opencode",
              NODETOOL_NODE: "/stale/node",
              ELECTRON_RUN_AS_NODE: "1"
            }
          }
        }
      })
    );
    writeFileSync(
      antigravityPath,
      JSON.stringify({
        mcpServers: {
          [serverName]: {
            command: "/old/relay",
            args: ["--old"],
            timeoutSeconds: 60,
            disabled: true,
            env: {
              MY_CUSTOM_FLAG: "keep-antigravity",
              NODETOOL_NODE: "/stale/node",
              ELECTRON_RUN_AS_NODE: "1"
            }
          }
        }
      })
    );
    writeFileSync(
      codexPath,
      [
        `[mcp_servers.${serverName}]`,
        'command = "/old/relay"',
        'args = ["--old"]',
        "startup_timeout_sec = 45",
        "disabled = true",
        "",
        `[mcp_servers.${serverName}.env]`,
        'MY_CUSTOM_FLAG = "keep-codex"',
        'NODETOOL_NODE = "/stale/node"',
        'ELECTRON_RUN_AS_NODE = "1"',
        "",
        "[mcp_servers.other]",
        'command = "/usr/bin/other"',
        "",
        "[mcp_servers.other.env]",
        'OTHER_VAR = "untouched"',
        ""
      ].join("\n")
    );

    // 1. CLI install updates command/args/NODETOOL_NODE, drops stale ELECTRON_RUN_AS_NODE, and preserves user config.
    process.env["NODETOOL_NODE"] = process.execPath;
    expect(
      await run([
        "install",
        "--timeline",
        "--claude",
        "--codex",
        "--opencode",
        "--antigravity",
        "--no-verify",
        "--relay",
        relay1
      ])
    ).toBeUndefined();

    expect(JSON.parse(readFileSync(claudePath, "utf8")).mcpServers[serverName]).toEqual({
      type: "stdio",
      command: relay1,
      args: ["--app", "timeline"],
      timeout: 45000,
      disabled: true,
      env: {
        MY_CUSTOM_FLAG: "keep-claude",
        NODETOOL_NODE: process.execPath
      }
    });
    expect(JSON.parse(readFileSync(opencodePath, "utf8")).mcp[serverName]).toEqual({
      type: "local",
      command: [relay1, "--app", "timeline"],
      enabled: false,
      timeout: 30000,
      environment: {
        MY_CUSTOM_FLAG: "keep-opencode",
        NODETOOL_NODE: process.execPath
      }
    });
    expect(JSON.parse(readFileSync(antigravityPath, "utf8")).mcpServers[serverName]).toEqual({
      command: relay1,
      args: ["--app", "timeline"],
      timeoutSeconds: 60,
      disabled: true,
      env: {
        MY_CUSTOM_FLAG: "keep-antigravity",
        NODETOOL_NODE: process.execPath
      }
    });
    expect(readNativeRelayEntry("timeline", "codex", home)).toEqual({
      transport: "stdio",
      command: relay1,
      args: ["--app", "timeline"],
      env: {
        MY_CUSTOM_FLAG: "keep-codex",
        NODETOOL_NODE: process.execPath
      }
    });
    const codexAfterFirst = readFileSync(codexPath, "utf8");
    expect(codexAfterFirst).toContain("startup_timeout_sec = 45");
    expect(codexAfterFirst).toContain("disabled = true");
    expect(codexAfterFirst).not.toContain("ELECTRON_RUN_AS_NODE");
    expect(codexAfterFirst).toContain('OTHER_VAR = "untouched"');

    // 2. Subsequent write when sidecar Node is unavailable clears obsolete NODETOOL_NODE while keeping user keys.
    const noSidecarNodeOptions = {
      env: {},
      sidecarOptions: {
        platform: "darwin" as const,
        execPath: "/Applications/Nodetool.app/Contents/MacOS/Nodetool",
        versions: { node: "24.0.0", electron: "35.0.0" },
        isExecutable: () => true
      }
    };
    for (const client of ["claude", "codex", "opencode", "antigravity"] as const) {
      writeNativeRelayEntry("timeline", client, relay2, home, noSidecarNodeOptions);
    }

    expect(JSON.parse(readFileSync(claudePath, "utf8")).mcpServers[serverName].env).toEqual({
      MY_CUSTOM_FLAG: "keep-claude"
    });
    expect(JSON.parse(readFileSync(opencodePath, "utf8")).mcp[serverName].environment).toEqual({
      MY_CUSTOM_FLAG: "keep-opencode"
    });
    expect(JSON.parse(readFileSync(antigravityPath, "utf8")).mcpServers[serverName].env).toEqual({
      MY_CUSTOM_FLAG: "keep-antigravity"
    });
    expect(readNativeRelayEntry("timeline", "codex", home)).toEqual({
      transport: "stdio",
      command: relay2,
      args: ["--app", "timeline"],
      env: { MY_CUSTOM_FLAG: "keep-codex" }
    });
  });

  it("ASTRA2-13: Codex relay install, update, and uninstall handle $&, $1, $$ paths and sibling [mcp_servers.other.env]", async () => {
    const relay1 = fakeRelay(join("dir-$&-$1-$$", "nodetool-mcp-relay"));
    const relay2 = fakeRelay(join("dir-v2-$&-$1-$$", "nodetool-mcp-relay"));
    const codexPath = join(home, ".codex", "config.toml");
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(
      codexPath,
      [
        "[mcp_servers.other]",
        'command = "/usr/bin/other-mcp"',
        "",
        "[mcp_servers.other.env]",
        'OTHER_FLAG = "stay-intact"',
        ""
      ].join("\n")
    );

    process.env["NODETOOL_NODE"] = process.execPath;
    expect(
      await run(["install", "--timeline", "--codex", "--no-verify", "--relay", relay1])
    ).toBeUndefined();
    expect(readNativeRelayEntry("timeline", "codex", home)).toEqual({
      transport: "stdio",
      command: relay1,
      args: ["--app", "timeline"],
      env: { NODETOOL_NODE: process.execPath }
    });

    // Updating in place must not expand $&, $1, or $$ into previous block contents.
    expect(
      await run(["install", "--timeline", "--codex", "--no-verify", "--relay", relay2])
    ).toBeUndefined();
    expect(readNativeRelayEntry("timeline", "codex", home)).toEqual({
      transport: "stdio",
      command: relay2,
      args: ["--app", "timeline"],
      env: { NODETOOL_NODE: process.execPath }
    });

    const tomlAfterUpdate = readFileSync(codexPath, "utf8");
    expect(tomlAfterUpdate.match(/# BEGIN NODETOOL MCP nodetool-timeline/g)).toHaveLength(1);
    expect(tomlAfterUpdate).toContain('OTHER_FLAG = "stay-intact"');

    // Uninstall removes only nodetool-timeline and leaves [mcp_servers.other.env] untouched.
    expect(await run(["uninstall", "--timeline", "--codex"])).toBeUndefined();
    expect(readNativeRelayEntry("timeline", "codex", home)).toBeNull();
    const tomlAfterUninstall = readFileSync(codexPath, "utf8");
    expect(tomlAfterUninstall).not.toContain("nodetool-timeline");
    expect(tomlAfterUninstall).toContain("[mcp_servers.other]");
    expect(tomlAfterUninstall).toContain("[mcp_servers.other.env]");
    expect(tomlAfterUninstall).toContain('OTHER_FLAG = "stay-intact"');
  });
});
