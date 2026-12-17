/**
 * `nodetool-mcp install --timeline` registers nodetool-mcp-relay under the name
 * nodetool-timeline. Every test runs against a temp HOME and temp config
 * paths. None touches a real client config.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  findRelay,
  readNativeRelayEntry,
  relayCandidates,
  removeNativeRelayEntry,
  writeNativeRelayEntry
} from "../src/commands/timeline-relay.js";

const probeMcpLaunch = vi.hoisted(() => vi.fn());
vi.mock("@nodetool-ai/websocket/mcp-client-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@nodetool-ai/websocket/mcp-client-config")>()),
  probeMcpLaunch
}));
const { registerMcpClientCommands } = await import("../src/commands/mcp.js");

let home: string;
const saved = { HOME: process.env["HOME"], USERPROFILE: process.env["USERPROFILE"], CODEX_HOME: process.env["CODEX_HOME"] };

function fakeRelay(): string {
  const path = join(home, "bin", "nodetool-mcp-relay");
  mkdirSync(join(home, "bin"), { recursive: true });
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, 0o755);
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

describe("relay search order", () => {
  it("prefers --relay, then the macOS bundle, then a checkout build", () => {
    const list = relayCandidates({
      explicit: "/x/relay",
      home: "/h",
      platform: "darwin",
      cwd: "/nowhere",
      moduleDir: "/nowhere"
    });
    expect(list).toEqual([
      "/x/relay",
      "/Applications/NodeTool Timeline.app/Contents/Helpers/nodetool-mcp-relay",
      "/h/Applications/NodeTool Timeline.app/Contents/Helpers/nodetool-mcp-relay"
    ]);
  });

  it("uses the .exe name on Windows", () => {
    const list = relayCandidates({
      home: "C:\\h",
      platform: "win32",
      env: { LOCALAPPDATA: "C:\\L" },
      cwd: "/nowhere",
      moduleDir: "/nowhere"
    });
    expect(list.every((p) => p.endsWith("nodetool-mcp-relay.exe"))).toBe(true);
    expect(list).toHaveLength(1);
  });

  it("finds a dev build from a checkout", () => {
    const root = join(home, "repo");
    mkdirSync(join(root, "native", "timeline", "build"), { recursive: true });
    const exe = join(root, "native", "timeline", "build", "nodetool-mcp-relay");
    writeFileSync(exe, "");
    expect(
      findRelay({ home, platform: "linux", cwd: join(root, "packages"), moduleDir: "/nowhere" })
    ).toBe(exe);
  });

  it("fails with a message that names --relay", () => {
    expect(() =>
      findRelay({ home, platform: "linux", cwd: "/nonexistent-x", moduleDir: "/nonexistent-x" })
    ).toThrow(/--relay/);
  });

  it("fails when an explicit path does not exist", () => {
    expect(() => findRelay({ explicit: join(home, "nope"), home })).toThrow(/--relay/);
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
        args: ["--app", "timeline"]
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
      args: ["--app", "timeline"]
    });
    expect(await run(["uninstall", "--timeline", "--claude"])).toBeUndefined();
    expect(readNativeRelayEntry("timeline", "claude", home)).toBeNull();
  });
});

describe("nodetool-mcp install --node-editor", () => {
  it("searches the NodeTool Node Editor bundle and dev builds", () => {
    const list = relayCandidates({
      target: "node-editor",
      explicit: "/x/relay",
      home: "/h",
      platform: "darwin",
      cwd: "/nowhere",
      moduleDir: "/nowhere"
    });
    expect(list).toEqual([
      "/x/relay",
      "/Applications/NodeTool Node Editor.app/Contents/Helpers/nodetool-mcp-relay",
      "/h/Applications/NodeTool Node Editor.app/Contents/Helpers/nodetool-mcp-relay"
    ]);

    const root = join(home, "repo");
    mkdirSync(join(root, "native", "node-editor", "build-release"), { recursive: true });
    const exe = join(root, "native", "node-editor", "build-release", "nodetool-mcp-relay");
    writeFileSync(exe, "");
    expect(
      findRelay({
        target: "node-editor",
        home,
        platform: "linux",
        cwd: join(root, "packages"),
        moduleDir: "/nowhere"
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
      args: ["--app", "node-editor", "--title", "NodeTool Node Editor"]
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
