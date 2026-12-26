/**
 * Exit codes of `nodetool mcp uninstall` and `nodetool mcp status --check`
 * (src/commands/mcp.ts). `install` already exits 1 when a client config
 * cannot be written; these two printed the failure in a table and exited 0.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";

const removeMcpClientEntry = vi.fn();
const removeStaleMcpClientEntries = vi.fn();
const writeMcpClientEntry = vi.fn();
const readMcpClientEntry = vi.fn();
const probeMcpLaunch = vi.fn();

vi.mock("@nodetool-ai/websocket/mcp-client-config", () => ({
  MCP_CLIENT_IDS: ["claude", "codex", "opencode", "antigravity"],
  MCP_CLIENT_LABELS: {
    claude: "Claude Code",
    codex: "Codex",
    opencode: "OpenCode",
    antigravity: "Antigravity"
  },
  describeLaunch: () => "nodetool mcp serve",
  isMcpClientPresent: () => true,
  probeMcpLaunch,
  readMcpClientEntry,
  removeMcpClientEntry,
  removeStaleMcpClientEntries,
  writeMcpClientEntry
}));

const { registerMcpClientCommands } = await import("../src/commands/mcp.js");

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
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  removeMcpClientEntry.mockReset();
  removeStaleMcpClientEntries.mockReset();
  writeMcpClientEntry.mockReset();
  readMcpClientEntry.mockReset();
  probeMcpLaunch.mockReset();
  removeStaleMcpClientEntries.mockReturnValue([]);
  writeMcpClientEntry.mockImplementation((id: string) => `/tmp/${id}.json`);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("nodetool mcp uninstall", () => {
  it("exits 0 when the entry is removed", async () => {
    removeMcpClientEntry.mockReturnValue(true);
    expect(await run(["uninstall"])).toBeUndefined();
  });

  it("exits 1 when a client config cannot be rewritten", async () => {
    removeMcpClientEntry.mockImplementation(() => {
      throw new Error("EACCES: permission denied");
    });
    expect(await run(["uninstall"])).toBe(1);
  });
});

describe("nodetool mcp status --check", () => {
  it("exits 0 when every registered server starts", async () => {
    readMcpClientEntry.mockReturnValue({ transport: "stdio" });
    probeMcpLaunch.mockResolvedValue({ tools: [{}], elapsedMs: 10 });
    expect(await run(["status", "--check"])).toBeUndefined();
  });

  it("exits 1 when a registered server fails to start", async () => {
    readMcpClientEntry.mockReturnValue({ transport: "stdio" });
    probeMcpLaunch.mockRejectedValue(new Error("spawn nodetool ENOENT"));
    expect(await run(["status", "--check"])).toBe(1);
  });

  it("exits 1 when a client config is unreadable", async () => {
    readMcpClientEntry.mockImplementation(() => {
      throw new SyntaxError("Unexpected token } in JSON");
    });
    expect(await run(["status", "--check"])).toBe(1);
    expect(probeMcpLaunch).not.toHaveBeenCalled();
  });

  it("exits 0 on unreadable config without --check", async () => {
    readMcpClientEntry.mockImplementation(() => {
      throw new SyntaxError("Unexpected token } in JSON");
    });
    expect(await run(["status"])).toBeUndefined();
  });
});

describe("nodetool mcp install stale cleanup and retired flags", () => {
  it("calls removeStaleMcpClientEntries for Claude Code, Codex, OpenCode, and Antigravity", async () => {
    removeStaleMcpClientEntries.mockReturnValue([
      "nodetool-node-editor",
      "nodetool-timeline"
    ]);
    expect(
      await run([
        "install",
        "--claude",
        "--codex",
        "--opencode",
        "--antigravity",
        "--no-verify",
        "--http"
      ])
    ).toBeUndefined();

    for (const client of ["claude", "codex", "opencode", "antigravity"]) {
      expect(writeMcpClientEntry).toHaveBeenCalledWith(
        client,
        expect.objectContaining({ transport: "http" }),
        expect.any(String)
      );
      expect(removeStaleMcpClientEntries).toHaveBeenCalledWith(
        client,
        expect.any(String)
      );
    }
  });

  it("no longer accepts --timeline, --relay, or --node-editor flags", async () => {
    await expect(run(["install", "--timeline", "--claude", "--no-verify"])).rejects.toThrow(
      /unknown option '--timeline'/
    );
    await expect(run(["install", "--relay", "/tmp/relay", "--claude", "--no-verify"])).rejects.toThrow(
      /unknown option '--relay'/
    );
    await expect(run(["status", "--timeline"])).rejects.toThrow(
      /unknown option '--timeline'/
    );
    await expect(run(["uninstall", "--timeline", "--claude"])).rejects.toThrow(
      /unknown option '--timeline'/
    );
    await expect(run(["install", "--node-editor", "--claude", "--no-verify"])).rejects.toThrow(
      /unknown option '--node-editor'/
    );
  });
});
