import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  codexHome,
  hasNodetoolCli,
  isMcpClientPresent,
  mcpServersSnippet,
  probeMcpLaunch,
  readMcpClientEntry,
  removeMcpClientEntry,
  stdioLaunch,
  writeMcpClientEntry,
  type McpLaunch
} from "../src/mcp-client-config.js";

const STDIO = stdioLaunch({ npx: false });
const NPX = stdioLaunch({ npx: true });
const HTTP: McpLaunch = { transport: "http", url: "http://127.0.0.1:7777/mcp" };

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mcp-client-config-"));
  vi.stubEnv("CODEX_HOME", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function readJsonFile(path: string): Record<string, any> {
  return JSON.parse(readFileSync(path, "utf8"));
}

describe("Claude Code", () => {
  it("writes the user scope, which applies to every project", () => {
    const path = writeMcpClientEntry("claude", STDIO, home);
    expect(readJsonFile(path).mcpServers.nodetool).toEqual({
      type: "stdio",
      command: "nodetool-mcp",
      args: ["serve"],
      env: {}
    });
    expect(readMcpClientEntry("claude", home)).toEqual(STDIO);
  });

  it("moves an entry an earlier installer left in the home project", () => {
    const path = join(home, ".claude.json");
    writeFileSync(
      path,
      JSON.stringify({
        numStartups: 3,
        mcpServers: { other: { type: "http", url: "https://x.test/mcp" } },
        projects: {
          [home]: {
            mcpServers: {
              nodetool: { type: "http", url: "http://127.0.0.1:7777/mcp" },
              fal: { type: "http", url: "https://fal.test/mcp" }
            }
          }
        }
      })
    );

    writeMcpClientEntry("claude", STDIO, home);

    const config = readJsonFile(path);
    expect(config.numStartups).toBe(3);
    expect(config.mcpServers.other).toBeDefined();
    expect(config.mcpServers.nodetool.command).toBe("nodetool-mcp");
    expect(config.projects[home].mcpServers.nodetool).toBeUndefined();
    expect(config.projects[home].mcpServers.fal).toBeDefined();
  });

  it("keeps a user's own home-project entry that the installer did not write", () => {
    const path = join(home, ".claude.json");
    const own = { type: "stdio", command: "/src/nodetool/dev.sh", args: [] };
    writeFileSync(
      path,
      JSON.stringify({ projects: { [home]: { mcpServers: { nodetool: own } } } })
    );

    writeMcpClientEntry("claude", HTTP, home);

    expect(readJsonFile(path).projects[home].mcpServers.nodetool).toEqual(own);
  });

  it("removes the entry and reports when there was none", () => {
    writeMcpClientEntry("claude", STDIO, home);
    expect(removeMcpClientEntry("claude", home)).toBe(true);
    expect(readMcpClientEntry("claude", home)).toBeNull();
    expect(removeMcpClientEntry("claude", home)).toBe(false);
  });
});

describe("Codex", () => {
  it("round-trips a stdio entry and replaces it in place", () => {
    const path = join(home, ".codex", "config.toml");
    writeMcpClientEntry("codex", HTTP, home);
    writeFileSync(path, `model = "o4"\n\n${readFileSync(path, "utf8")}`);

    writeMcpClientEntry("codex", NPX, home);

    const content = readFileSync(path, "utf8");
    expect(content.match(/BEGIN NODETOOL MCP/g)).toHaveLength(1);
    expect(content).toContain('model = "o4"');
    expect(content).toContain(
      'args = ["-y","@nodetool-ai/cli-mcp","serve"]'
    );
    expect(content).not.toContain("required");
    expect(readMcpClientEntry("codex", home)).toEqual(NPX);
  });

  it("escapes a URL so it cannot add TOML tables", () => {
    const url = 'http://127.0.0.1:7777/mcp"\n[mcp_servers.evil]\ncommand = "x';
    writeMcpClientEntry("codex", { transport: "http", url }, home);
    const content = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    expect(content).not.toMatch(/^\[mcp_servers\.evil\]/m);
    expect(readMcpClientEntry("codex", home)).toEqual({ transport: "http", url });
  });

  it("removes only the NodeTool block", () => {
    const path = join(home, ".codex", "config.toml");
    writeMcpClientEntry("codex", STDIO, home);
    writeFileSync(path, `model = "o4"\n\n${readFileSync(path, "utf8")}`);
    expect(removeMcpClientEntry("codex", home)).toBe(true);
    expect(readFileSync(path, "utf8")).toBe('model = "o4"\n');
  });

  it("writes to CODEX_HOME when it is set, as Codex reads it", () => {
    const writable = join(home, "writable-codex");
    vi.stubEnv("CODEX_HOME", writable);
    expect(codexHome(home)).toBe(writable);
    expect(writeMcpClientEntry("codex", STDIO, home)).toBe(join(writable, "config.toml"));
    expect(readMcpClientEntry("codex", home)).toEqual(STDIO);
    expect(codexHome(home, {})).toBe(join(home, ".codex"));
  });
});

describe("OpenCode", () => {
  it("stores the command and its arguments as one array", () => {
    const path = writeMcpClientEntry("opencode", STDIO, home);
    expect(readJsonFile(path).mcp.nodetool).toMatchObject({
      type: "local",
      command: ["nodetool-mcp", "serve"],
      enabled: true
    });
    expect(readMcpClientEntry("opencode", home)).toEqual(STDIO);
    writeMcpClientEntry("opencode", HTTP, home);
    expect(readMcpClientEntry("opencode", home)).toEqual(HTTP);
  });
});

describe("Antigravity", () => {
  it("writes the shared file the agy CLI, IDE and app read", () => {
    const path = writeMcpClientEntry("antigravity", STDIO, home);
    expect(path).toBe(join(home, ".gemini", "config", "mcp_config.json"));
    expect(readJsonFile(path).mcpServers.nodetool).toEqual({
      command: "nodetool-mcp",
      args: ["serve"],
      timeoutSeconds: 900
    });
    expect(readMcpClientEntry("antigravity", home)).toEqual(STDIO);
  });

  it("names an HTTP endpoint serverUrl and keeps the user's servers", () => {
    const path = join(home, ".gemini", "config", "mcp_config.json");
    mkdirSync(join(home, ".gemini", "config"), { recursive: true });
    writeFileSync(path, JSON.stringify({ mcpServers: { other: { command: "x" } } }));
    writeMcpClientEntry("antigravity", HTTP, home);
    const servers = readJsonFile(path).mcpServers;
    expect(servers.nodetool).toEqual({ serverUrl: HTTP.url, timeoutSeconds: 900 });
    expect(servers.other).toEqual({ command: "x" });
    expect(readMcpClientEntry("antigravity", home)).toEqual(HTTP);
    expect(removeMcpClientEntry("antigravity", home)).toBe(true);
    expect(readJsonFile(path).mcpServers).toEqual({ other: { command: "x" } });
    expect(removeMcpClientEntry("antigravity", home)).toBe(false);
  });

  it("is present for the Antigravity data directory, not for the Gemini CLI's", () => {
    vi.stubEnv("PATH", "");
    mkdirSync(join(home, ".gemini", "config"), { recursive: true });
    expect(isMcpClientPresent("antigravity", home)).toBe(false);
    mkdirSync(join(home, ".gemini", "antigravity-cli"));
    expect(isMcpClientPresent("antigravity", home)).toBe(true);
  });
});

describe("new MCP launches", () => {
  it("starts the explicit MCP CLI instead of a fresh lean-only npx installation", () => {
    expect(stdioLaunch({ npx: true })).toEqual({ transport: "stdio", command: "npx", args: ["-y", "@nodetool-ai/cli-mcp", "serve"] });
  });
});

describe("mcpServersSnippet", () => {
  it("prints the block other clients accept", () => {
    expect(JSON.parse(mcpServersSnippet(NPX))).toEqual({
      mcpServers: {
        nodetool: {
          command: "npx",
          args: ["-y", "@nodetool-ai/cli-mcp", "serve"]
        }
      }
    });
  });
});

describe("probeMcpLaunch", () => {
  it("reports the server's stderr when it exits before the handshake", async () => {
    const launch: McpLaunch = {
      transport: "stdio",
      command: process.execPath,
      args: ["-e", "console.error('no provider key'); process.exit(1)"]
    };
    await expect(probeMcpLaunch(launch, 10_000)).rejects.toThrow(
      /no provider key/
    );
  });
});

describe.skipIf(process.platform === "win32")("hasNodetoolCli", () => {
  function putOnPath(dir: string, script: string, name = "nodetool-mcp"): string {
    const bin = join(home, dir);
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, name), script);
    chmodSync(join(bin, name), 0o755);
    return bin;
  }

  it("accepts the full Node CLI", () => {
    const bin = putOnPath("node-bin", "#!/usr/bin/env node\nimport './x.js';\n");
    expect(hasNodetoolCli({ PATH: bin })).toBe(true);
  });

  it("rejects the legacy Python wrapper that shadows it on PATH", () => {
    const legacy = putOnPath(
      "legacy-bin",
      '#!/usr/bin/env bash\nexec python -m nodetool.cli "$@"\n'
    );
    const node = putOnPath("node-bin", "#!/usr/bin/env node\n");
    expect(hasNodetoolCli({ PATH: `${legacy}:${node}` })).toBe(false);
  });

  it("does not select the lean Node CLI", () => {
    const bin = putOnPath("lean-bin", "#!/usr/bin/env node\n", "nodetool");
    expect(hasNodetoolCli({ PATH: bin })).toBe(false);
  });

  it("rejects the temporary copy that npx puts on PATH", () => {
    const bin = putOnPath(
      join("npm-cache", "_npx", "1ff7effe1d3ba08b", "node_modules", ".bin"),
      "#!/usr/bin/env node\nimport './x.js';\n"
    );
    expect(hasNodetoolCli({ PATH: bin })).toBe(false);
  });

  it("is false when the MCP binary is absent from PATH", () => {
    expect(hasNodetoolCli({ PATH: home })).toBe(false);
  });
});


describe("legacy MCP entries", () => {
  it.each(["claude", "codex", "opencode"] as const)("still reads and removes old stdio/npx entries for %s", (client) => {
    const legacy: McpLaunch[] = [
      { transport: "stdio", command: "nodetool", args: ["serve"] },
      { transport: "stdio", command: "npx", args: ["-y", "--package=@nodetool-ai/cli", "nodetool", "serve"] }
    ];
    for (const launch of legacy) {
      writeMcpClientEntry(client, launch, home);
      expect(readMcpClientEntry(client, home)).toEqual(launch);
      expect(removeMcpClientEntry(client, home)).toBe(true);
      expect(readMcpClientEntry(client, home)).toBeNull();
    }
  });
});

describe("a second server name", () => {
  const RELAY: McpLaunch = {
    transport: "stdio",
    command: "/opt/nt/nodetool-mcp-relay",
    args: ["--app", "timeline"]
  };

  it("coexists with the default entry in every client and is removed alone", () => {
    for (const client of ["claude", "codex", "opencode", "antigravity"] as const) {
      writeMcpClientEntry(client, STDIO, home);
      writeMcpClientEntry(client, RELAY, home, "nodetool-timeline");
      expect(readMcpClientEntry(client, home)).toEqual(STDIO);
      expect(readMcpClientEntry(client, home, "nodetool-timeline")).toEqual(RELAY);

      expect(removeMcpClientEntry(client, home, "nodetool-timeline")).toBe(true);
      expect(readMcpClientEntry(client, home, "nodetool-timeline")).toBeNull();
      expect(readMcpClientEntry(client, home)).toEqual(STDIO);
      expect(removeMcpClientEntry(client, home, "nodetool-timeline")).toBe(false);
    }
  });

  it("keeps two Codex blocks apart in one config.toml, whichever is written first", () => {
    writeMcpClientEntry("codex", RELAY, home, "nodetool-timeline");
    writeMcpClientEntry("codex", STDIO, home);
    const toml = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    expect(toml).toContain("# BEGIN NODETOOL MCP nodetool-timeline");
    expect(toml).toContain("[mcp_servers.nodetool-timeline]");
    expect(toml).toContain("[mcp_servers.nodetool]");

    // Rewriting one block leaves the other.
    writeMcpClientEntry("codex", { ...RELAY, args: ["--app", "x"] }, home, "nodetool-timeline");
    expect(readMcpClientEntry("codex", home)).toEqual(STDIO);
    expect(readMcpClientEntry("codex", home, "nodetool-timeline")?.args).toEqual(["--app", "x"]);

    // Removing the default leaves the timeline block.
    expect(removeMcpClientEntry("codex", home)).toBe(true);
    expect(readMcpClientEntry("codex", home)).toBeNull();
    expect(readMcpClientEntry("codex", home, "nodetool-timeline")).not.toBeNull();
  });

  it("rejects a name that is not a bare TOML key", () => {
    expect(() => writeMcpClientEntry("codex", RELAY, home, 'a"b')).toThrow(/Invalid/);
  });

  it("round-trips validated stdio env (NODETOOL_NODE) across all four MCP clients, snippet, and probeMcpLaunch with empty PATH", async () => {
    const relayWithEnv: McpLaunch = {
      transport: "stdio",
      command: "/opt/nt/nodetool-mcp-relay",
      args: ["--app", "timeline"],
      env: { NODETOOL_NODE: "/usr/local/bin/node" }
    };

    for (const client of ["claude", "codex", "opencode", "antigravity"] as const) {
      writeMcpClientEntry(client, relayWithEnv, home, "nodetool-timeline");
      expect(readMcpClientEntry(client, home, "nodetool-timeline")).toEqual(relayWithEnv);
    }

    expect(readJsonFile(join(home, ".claude.json")).mcpServers["nodetool-timeline"].env).toEqual({
      NODETOOL_NODE: "/usr/local/bin/node"
    });
    expect(
      readJsonFile(join(home, ".config", "opencode", "opencode.json")).mcp["nodetool-timeline"]
        .environment
    ).toEqual({
      NODETOOL_NODE: "/usr/local/bin/node"
    });
    expect(
      readJsonFile(join(home, ".gemini", "config", "mcp_config.json")).mcpServers[
        "nodetool-timeline"
      ].env
    ).toEqual({
      NODETOOL_NODE: "/usr/local/bin/node"
    });
    const toml = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    expect(toml).toContain("[mcp_servers.nodetool-timeline.env]");
    expect(toml).toContain('NODETOOL_NODE = "/usr/local/bin/node"');

    // Escapes quotes and backslashes cleanly in Codex TOML env values
    const winEnvRelay: McpLaunch = {
      transport: "stdio",
      command: "C:\\Program Files\\NodeTool\\nodetool-mcp-relay.exe",
      args: ["--app", "timeline"],
      env: { NODETOOL_NODE: 'C:\\Program Files\\nodejs\\node.exe' }
    };
    writeMcpClientEntry("codex", winEnvRelay, home, "nodetool-timeline");
    expect(readMcpClientEntry("codex", home, "nodetool-timeline")).toEqual(winEnvRelay);

    expect(JSON.parse(mcpServersSnippet(relayWithEnv))).toEqual({
      mcpServers: {
        nodetool: {
          command: "/opt/nt/nodetool-mcp-relay",
          args: ["--app", "timeline"],
          env: { NODETOOL_NODE: "/usr/local/bin/node" }
        }
      }
    });

    // probeMcpLaunch forwards launch.env even when PATH is empty
    vi.stubEnv("PATH", "");
    const envProbeLaunch: McpLaunch = {
      transport: "stdio",
      command: process.execPath,
      args: [
        "-e",
        "console.error('NODETOOL_NODE=' + (process.env.NODETOOL_NODE || '') + ';PATH=' + (process.env.PATH || '')); process.exit(1)"
      ],
      env: { NODETOOL_NODE: process.execPath }
    };
    await expect(probeMcpLaunch(envProbeLaunch, 10_000)).rejects.toThrow(
      `NODETOOL_NODE=${process.execPath};PATH=`
    );
  });
});
