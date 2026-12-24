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
  MANAGED_MCP_ENV_KEYS,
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

describe("ASTRA2-12: config preservation across all four MCP clients", () => {
  it("defines managed runtime env keys explicitly", () => {
    expect(MANAGED_MCP_ENV_KEYS).toContain("NODETOOL_NODE");
    expect(MANAGED_MCP_ENV_KEYS).toContain("ELECTRON_RUN_AS_NODE");
  });

  it("preserves user-defined settings and env keys across repeated updates in Claude, OpenCode, Antigravity, and Codex", () => {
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
            customMeta: { owner: "user" },
            env: {
              MY_CUSTOM_FLAG: "keep-claude",
              NODETOOL_NODE: "/old/node",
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
            disabled: true,
            customMeta: "keep-opencode",
            environment: {
              MY_CUSTOM_FLAG: "keep-opencode",
              NODETOOL_NODE: "/old/node",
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
            customAnnotation: "keep-antigravity",
            env: {
              MY_CUSTOM_FLAG: "keep-antigravity",
              NODETOOL_NODE: "/old/node",
              ELECTRON_RUN_AS_NODE: "1"
            }
          }
        }
      })
    );

    writeFileSync(
      codexPath,
      [
        'model = "o4"',
        "",
        `# BEGIN NODETOOL MCP ${serverName}`,
        `[mcp_servers.${serverName}]`,
        "# user note",
        'command = "/old/relay"',
        'args = ["--old"]',
        "startup_timeout_sec = 45",
        "tool_timeout_sec = 300",
        "disabled = true",
        'custom_note = "keep-codex"',
        `[mcp_servers.${serverName}.env]`,
        "# user env comment",
        'MY_CUSTOM_FLAG = "keep-codex"',
        'NODETOOL_NODE = "/old/node"',
        'ELECTRON_RUN_AS_NODE = "1"',
        `# END NODETOOL MCP ${serverName}`,
        ""
      ].join("\n")
    );

    // Update 1: replace command/args/NODETOOL_NODE and drop obsolete ELECTRON_RUN_AS_NODE.
    const updateWithNode: McpLaunch = {
      transport: "stdio",
      command: "/new/relay",
      args: ["--app", "timeline"],
      env: { NODETOOL_NODE: "/usr/local/bin/node" }
    };
    for (const client of ["claude", "opencode", "antigravity", "codex"] as const) {
      writeMcpClientEntry(client, updateWithNode, home, serverName);
    }

    expect(readJsonFile(claudePath).mcpServers[serverName]).toEqual({
      type: "stdio",
      command: "/new/relay",
      args: ["--app", "timeline"],
      timeout: 45000,
      disabled: true,
      customMeta: { owner: "user" },
      env: {
        MY_CUSTOM_FLAG: "keep-claude",
        NODETOOL_NODE: "/usr/local/bin/node"
      }
    });

    expect(readJsonFile(opencodePath).mcp[serverName]).toEqual({
      type: "local",
      command: ["/new/relay", "--app", "timeline"],
      enabled: false,
      timeout: 30000,
      disabled: true,
      customMeta: "keep-opencode",
      environment: {
        MY_CUSTOM_FLAG: "keep-opencode",
        NODETOOL_NODE: "/usr/local/bin/node"
      }
    });

    expect(readJsonFile(antigravityPath).mcpServers[serverName]).toEqual({
      command: "/new/relay",
      args: ["--app", "timeline"],
      timeoutSeconds: 60,
      disabled: true,
      customAnnotation: "keep-antigravity",
      env: {
        MY_CUSTOM_FLAG: "keep-antigravity",
        NODETOOL_NODE: "/usr/local/bin/node"
      }
    });

    const codexAfterFirst = readFileSync(codexPath, "utf8");
    expect(codexAfterFirst).toContain("# user note");
    expect(codexAfterFirst).toContain("startup_timeout_sec = 45");
    expect(codexAfterFirst).toContain("tool_timeout_sec = 300");
    expect(codexAfterFirst).toContain("disabled = true");
    expect(codexAfterFirst).toContain('custom_note = "keep-codex"');
    expect(codexAfterFirst).toContain("# user env comment");
    expect(codexAfterFirst).not.toContain("ELECTRON_RUN_AS_NODE");
    expect(readMcpClientEntry("codex", home, serverName)).toEqual({
      transport: "stdio",
      command: "/new/relay",
      args: ["--app", "timeline"],
      env: {
        MY_CUSTOM_FLAG: "keep-codex",
        NODETOOL_NODE: "/usr/local/bin/node"
      }
    });

    // Update 2: omit NODETOOL_NODE; obsolete managed key is cleared while user keys survive.
    const updateWithoutEnv: McpLaunch = {
      transport: "stdio",
      command: "/newer/relay",
      args: ["--app", "timeline", "--v2"]
    };
    for (const client of ["claude", "opencode", "antigravity", "codex"] as const) {
      writeMcpClientEntry(client, updateWithoutEnv, home, serverName);
    }

    expect(readJsonFile(claudePath).mcpServers[serverName]).toEqual({
      type: "stdio",
      command: "/newer/relay",
      args: ["--app", "timeline", "--v2"],
      timeout: 45000,
      disabled: true,
      customMeta: { owner: "user" },
      env: { MY_CUSTOM_FLAG: "keep-claude" }
    });
    expect(readJsonFile(opencodePath).mcp[serverName]).toEqual({
      type: "local",
      command: ["/newer/relay", "--app", "timeline", "--v2"],
      enabled: false,
      timeout: 30000,
      disabled: true,
      customMeta: "keep-opencode",
      environment: { MY_CUSTOM_FLAG: "keep-opencode" }
    });
    expect(readJsonFile(antigravityPath).mcpServers[serverName]).toEqual({
      command: "/newer/relay",
      args: ["--app", "timeline", "--v2"],
      timeoutSeconds: 60,
      disabled: true,
      customAnnotation: "keep-antigravity",
      env: { MY_CUSTOM_FLAG: "keep-antigravity" }
    });
    const codexAfterSecond = readFileSync(codexPath, "utf8");
    expect(codexAfterSecond).not.toContain("NODETOOL_NODE");
    expect(codexAfterSecond).toContain("startup_timeout_sec = 45");
    expect(codexAfterSecond).toContain("disabled = true");
    expect(readMcpClientEntry("codex", home, serverName)).toEqual({
      transport: "stdio",
      command: "/newer/relay",
      args: ["--app", "timeline", "--v2"],
      env: { MY_CUSTOM_FLAG: "keep-codex" }
    });

    // Update 3: transport switch stdio -> http -> stdio preserves unrelated user settings.
    for (const client of ["claude", "opencode", "antigravity", "codex"] as const) {
      writeMcpClientEntry(client, HTTP, home, serverName);
      expect(readMcpClientEntry(client, home, serverName)).toEqual(HTTP);
    }
    expect(readJsonFile(claudePath).mcpServers[serverName]).toEqual({
      type: "http",
      url: HTTP.url,
      timeout: 45000,
      disabled: true,
      customMeta: { owner: "user" }
    });
    expect(readJsonFile(opencodePath).mcp[serverName]).toEqual({
      type: "remote",
      url: HTTP.url,
      enabled: false,
      timeout: 30000,
      disabled: true,
      customMeta: "keep-opencode"
    });
    expect(readJsonFile(antigravityPath).mcpServers[serverName]).toEqual({
      serverUrl: HTTP.url,
      timeoutSeconds: 60,
      disabled: true,
      customAnnotation: "keep-antigravity"
    });
    const codexAfterHttp = readFileSync(codexPath, "utf8");
    expect(codexAfterHttp).toContain("startup_timeout_sec = 45");
    expect(codexAfterHttp).toContain("disabled = true");
    expect(codexAfterHttp).not.toContain(`[mcp_servers.${serverName}.env]`);
    expect(codexAfterHttp).not.toMatch(/^command\s*=/m);
  });

  it("omits empty env/environment tables cleanly when only obsolete managed keys existed", () => {
    const withManagedOnly: McpLaunch = {
      transport: "stdio",
      command: "/opt/nt/nodetool-mcp-relay",
      args: ["--app", "timeline"],
      env: { NODETOOL_NODE: "/usr/local/bin/node", ELECTRON_RUN_AS_NODE: "1" }
    };
    const withoutEnv: McpLaunch = {
      transport: "stdio",
      command: "/opt/nt/nodetool-mcp-relay",
      args: ["--app", "timeline"]
    };

    for (const client of ["claude", "opencode", "antigravity", "codex"] as const) {
      writeMcpClientEntry(client, withManagedOnly, home, "nodetool-timeline");
      writeMcpClientEntry(client, withoutEnv, home, "nodetool-timeline");
      expect(readMcpClientEntry(client, home, "nodetool-timeline")).toEqual(withoutEnv);
    }

    const claudeEntry = readJsonFile(join(home, ".claude.json")).mcpServers["nodetool-timeline"];
    expect(claudeEntry.env).toEqual({});

    const opencodeEntry = readJsonFile(
      join(home, ".config", "opencode", "opencode.json")
    ).mcp["nodetool-timeline"];
    expect("environment" in opencodeEntry).toBe(false);

    const antigravityEntry = readJsonFile(
      join(home, ".gemini", "config", "mcp_config.json")
    ).mcpServers["nodetool-timeline"];
    expect("env" in antigravityEntry).toBe(false);

    const codexToml = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    expect(codexToml).not.toContain("[mcp_servers.nodetool-timeline.env]");
    expect(codexToml).not.toContain("NODETOOL_NODE");
    expect(codexToml).not.toContain("ELECTRON_RUN_AS_NODE");
  });

  it("migrates Codex inline env tables without creating duplicate env keys", () => {
    const codexPath = join(home, ".codex", "config.toml");
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(
      codexPath,
      [
        "[mcp_servers.nodetool-timeline]",
        'command = "/old/relay"',
        'args = ["--app", "timeline"]',
        "startup_timeout_sec = 40",
        'env = { MY_CUSTOM_FLAG = "from-inline", NODETOOL_NODE = "/old/node" }',
        ""
      ].join("\n")
    );

    writeMcpClientEntry(
      "codex",
      {
        transport: "stdio",
        command: "/new/relay",
        args: ["--app", "timeline"],
        env: { NODETOOL_NODE: "/new/node" }
      },
      home,
      "nodetool-timeline"
    );

    const content = readFileSync(codexPath, "utf8");
    expect(content).not.toMatch(/^env\s*=/m);
    expect(content).toContain("startup_timeout_sec = 40");
    expect(content).toContain("[mcp_servers.nodetool-timeline.env]");
    expect(readMcpClientEntry("codex", home, "nodetool-timeline")).toEqual({
      transport: "stdio",
      command: "/new/relay",
      args: ["--app", "timeline"],
      env: {
        MY_CUSTOM_FLAG: "from-inline",
        NODETOOL_NODE: "/new/node"
      }
    });
  });
});

describe("ASTRA2-13: Codex TOML replacement-token safety, exact section matching, and quoted keys", () => {
  it("preserves literal $, $&, $1, $', $`, and $$ in executable paths, args, URLs, and env across updates", () => {
    const codexPath = join(home, ".codex", "config.toml");
    const firstLaunch: McpLaunch = {
      transport: "stdio",
      command: "/opt/nt/$&/$1/$'/$`/$$/nodetool-mcp-relay",
      args: ["--app", "timeline", "--dir", "/tmp/$&/$1/$$"],
      env: { NODETOOL_NODE: "/opt/node/$&/$1/$'/$`/$$/node" }
    };
    const secondLaunch: McpLaunch = {
      transport: "stdio",
      command: "C:\\Program Files\\$&\\$1\\$'\\$`\\$$\\nodetool-mcp-relay.exe",
      args: ["--app", "timeline", "--tag", "$&-$1-$$"],
      env: { NODETOOL_NODE: "C:\\Program Files\\$&\\$1\\$$\\node.exe" }
    };

    writeMcpClientEntry("codex", firstLaunch, home, "nodetool-timeline");
    expect(readMcpClientEntry("codex", home, "nodetool-timeline")).toEqual(firstLaunch);

    // Updating an existing entry must NEVER interpret $&, $1, $', $`, or $$ as replacement tokens.
    writeMcpClientEntry("codex", secondLaunch, home, "nodetool-timeline");
    expect(readMcpClientEntry("codex", home, "nodetool-timeline")).toEqual(secondLaunch);
    const contentAfterSecond = readFileSync(codexPath, "utf8");
    expect(contentAfterSecond.match(/# BEGIN NODETOOL MCP nodetool-timeline/g)).toHaveLength(1);
    expect(contentAfterSecond.match(/\[mcp_servers\.nodetool-timeline\]/g)).toHaveLength(1);

    // Also cover replacing a legacy marker block (without a table header) using a callback.
    writeFileSync(
      codexPath,
      [
        'model = "o4"',
        "",
        "# BEGIN NODETOOL MCP",
        'url = "http://127.0.0.1:7777/mcp"',
        "# END NODETOOL MCP",
        ""
      ].join("\n")
    );
    writeMcpClientEntry("codex", firstLaunch, home);
    expect(readMcpClientEntry("codex", home)).toEqual(firstLaunch);
    const legacyReplaced = readFileSync(codexPath, "utf8");
    expect(legacyReplaced.match(/# BEGIN NODETOOL MCP$/gm)).toHaveLength(1);
    expect(legacyReplaced).toContain('model = "o4"');

    // HTTP URL with replacement tokens also round-trips cleanly across updates.
    const dollarHttp: McpLaunch = {
      transport: "http",
      url: "http://127.0.0.1:7777/mcp?a=$&&b=$1&c=$$"
    };
    writeMcpClientEntry("codex", dollarHttp, home);
    expect(readMcpClientEntry("codex", home)).toEqual(dollarHttp);
  });

  it("matches only the exact server and .env section and ignores unrelated sibling [mcp_servers.other.env]", () => {
    const codexPath = join(home, ".codex", "config.toml");
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(
      codexPath,
      [
        'model = "o4"',
        "",
        "# BEGIN NODETOOL MCP",
        "[mcp_servers.nodetool]",
        'command = "/opt/nt/nodetool-mcp"',
        'args = ["serve"]',
        "startup_timeout_sec = 55",
        "[mcp_servers.other.env]",
        'OTHER_SECRET = "must-not-leak"',
        "# END NODETOOL MCP",
        "",
        "[mcp_servers.other]",
        'command = "/usr/bin/other-mcp"',
        ""
      ].join("\n")
    );

    // Reading nodetool must NEVER pick up [mcp_servers.other.env].
    expect(readMcpClientEntry("codex", home, "nodetool")).toEqual({
      transport: "stdio",
      command: "/opt/nt/nodetool-mcp",
      args: ["serve"]
    });

    // Updating nodetool adds [mcp_servers.nodetool.env] without clobbering [mcp_servers.other.env].
    writeMcpClientEntry(
      "codex",
      {
        transport: "stdio",
        command: "/opt/nt/$&/nodetool-mcp",
        args: ["serve"],
        env: { NODETOOL_NODE: "/opt/node/bin/node" }
      },
      home,
      "nodetool"
    );
    expect(readMcpClientEntry("codex", home, "nodetool")).toEqual({
      transport: "stdio",
      command: "/opt/nt/$&/nodetool-mcp",
      args: ["serve"],
      env: { NODETOOL_NODE: "/opt/node/bin/node" }
    });
    expect(readMcpClientEntry("codex", home, "other")).toEqual({
      transport: "stdio",
      command: "/usr/bin/other-mcp",
      args: [],
      env: { OTHER_SECRET: "must-not-leak" }
    });

    // Removing nodetool removes only nodetool sections and preserves [mcp_servers.other] + [mcp_servers.other.env].
    expect(removeMcpClientEntry("codex", home, "nodetool")).toBe(true);
    expect(readMcpClientEntry("codex", home, "nodetool")).toBeNull();
    expect(readMcpClientEntry("codex", home, "other")).toEqual({
      transport: "stdio",
      command: "/usr/bin/other-mcp",
      args: [],
      env: { OTHER_SECRET: "must-not-leak" }
    });
    const afterRemove = readFileSync(codexPath, "utf8");
    expect(afterRemove).not.toContain("[mcp_servers.nodetool]");
    expect(afterRemove).not.toContain("[mcp_servers.nodetool.env]");
    expect(afterRemove).toContain("[mcp_servers.other.env]");
    expect(afterRemove).toContain('OTHER_SECRET = "must-not-leak"');
  });

  it("handles TOML-quoted server names, dotted names, and unmarked preconfigured tables cleanly", () => {
    const codexPath = join(home, ".codex", "config.toml");
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(
      codexPath,
      [
        'notes = """',
        '[mcp_servers."my.server"]',
        'command = "decoy-inside-multiline"',
        '"""',
        "",
        '[mcp_servers."myXserver"]',
        'command = "/opt/myXserver"',
        'args = ["run"]',
        "",
        '[mcp_servers."myXserver".env]',
        'SIBLING_KEY = "stay-untouched"',
        "",
        '[mcp_servers."my.server"]',
        'command = "/old/my-server"',
        'args = ["--old"]',
        "startup_timeout_sec = 33",
        "disabled = false",
        "",
        '[mcp_servers."my.server".env]',
        'USER_FLAG = "keep-quoted"',
        'NODETOOL_NODE = "/old/node"',
        "",
        '[mcp_servers."other.server".env]',
        'OTHER_FLAG = "unrelated"',
        ""
      ].join("\n")
    );

    expect(readMcpClientEntry("codex", home, "my.server")).toEqual({
      transport: "stdio",
      command: "/old/my-server",
      args: ["--old"],
      env: {
        USER_FLAG: "keep-quoted",
        NODETOOL_NODE: "/old/node"
      }
    });

    // Update unmarked quoted server with $& / $1 / $$ path while keeping user settings and sibling sections.
    const updated: McpLaunch = {
      transport: "stdio",
      command: "/opt/$&/$1/$$/my-server",
      args: ["--serve"],
      env: { NODETOOL_NODE: "/opt/$&/node" }
    };
    writeMcpClientEntry("codex", updated, home, "my.server");
    expect(readMcpClientEntry("codex", home, "my.server")).toEqual({
      transport: "stdio",
      command: "/opt/$&/$1/$$/my-server",
      args: ["--serve"],
      env: {
        USER_FLAG: "keep-quoted",
        NODETOOL_NODE: "/opt/$&/node"
      }
    });

    // Sibling myXserver, decoy multiline string, and other.server.env are completely untouched,
    // and no duplicate real my.server table was created (1 inside notes="""...""" + 1 real table).
    const afterUpdate = readFileSync(codexPath, "utf8");
    expect(afterUpdate).toContain('command = "decoy-inside-multiline"');
    expect(afterUpdate.match(/^\[mcp_servers\."my\.server"\]$/gm)).toHaveLength(2);
    expect(afterUpdate.match(/^\[mcp_servers\."my\.server"\.env\]$/gm)).toHaveLength(1);
    expect(afterUpdate).toContain("startup_timeout_sec = 33");
    expect(afterUpdate).toContain("disabled = false");
    expect(afterUpdate).toContain('OTHER_FLAG = "unrelated"');
    expect(readMcpClientEntry("codex", home, "myXserver")).toEqual({
      transport: "stdio",
      command: "/opt/myXserver",
      args: ["run"],
      env: { SIBLING_KEY: "stay-untouched" }
    });

    // Clear obsolete NODETOOL_NODE while keeping USER_FLAG.
    writeMcpClientEntry(
      "codex",
      { transport: "stdio", command: "/opt/final/my-server", args: ["--serve"] },
      home,
      "my.server"
    );
    expect(readMcpClientEntry("codex", home, "my.server")).toEqual({
      transport: "stdio",
      command: "/opt/final/my-server",
      args: ["--serve"],
      env: { USER_FLAG: "keep-quoted" }
    });

    // Remove my.server cleanly without touching the multiline decoy, myXserver, or other.server.env.
    expect(removeMcpClientEntry("codex", home, "my.server")).toBe(true);
    expect(readMcpClientEntry("codex", home, "my.server")).toBeNull();
    expect(removeMcpClientEntry("codex", home, "my.server")).toBe(false);
    expect(readFileSync(codexPath, "utf8")).toContain('command = "decoy-inside-multiline"');
    expect(readFileSync(codexPath, "utf8").match(/^\[mcp_servers\."my\.server"\]$/gm)).toHaveLength(1);
    expect(readMcpClientEntry("codex", home, "myXserver")).toEqual({
      transport: "stdio",
      command: "/opt/myXserver",
      args: ["run"],
      env: { SIBLING_KEY: "stay-untouched" }
    });
    expect(readFileSync(codexPath, "utf8")).toContain('OTHER_FLAG = "unrelated"');

    // Fresh round-trip of a dotted quoted server name creates TOML-quoted headers.
    writeMcpClientEntry("codex", updated, home, "corp.nodetool");
    const freshToml = readFileSync(codexPath, "utf8");
    expect(freshToml).toContain('[mcp_servers."corp.nodetool"]');
    expect(freshToml).toContain('[mcp_servers."corp.nodetool".env]');
    expect(readMcpClientEntry("codex", home, "corp.nodetool")).toEqual(updated);
    expect(removeMcpClientEntry("codex", home, "corp.nodetool")).toBe(true);
    expect(readMcpClientEntry("codex", home, "corp.nodetool")).toBeNull();
  });
});
