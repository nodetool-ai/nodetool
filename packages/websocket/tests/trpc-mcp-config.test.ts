import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";

// Mock filesystem + os helpers so we don't touch real user config dirs.
vi.mock("node:fs", async (orig) => {
  const actual = await orig<typeof import("node:fs")>();
  return {
    ...actual,
    existsSync: vi.fn(),
    readFileSync: vi.fn(),
    writeFileSync: vi.fn(),
    mkdirSync: vi.fn(),
    realpathSync: vi.fn()
  };
});
vi.mock("node:os", async (orig) => {
  const actual = await orig<typeof import("node:os")>();
  return {
    ...actual,
    homedir: vi.fn(() => "/home/user")
  };
});

import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  realpathSync
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// The router builds config paths with path.join, which uses backslashes on
// Windows. Build the expected paths the same way (content keys inside the
// JSON fixtures stay POSIX — they come from the mocked homedir()).
const HOME = "/home/user";
const CLAUDE_JSON = join(HOME, ".claude.json");
const CODEX_DIR = join(HOME, ".codex");
const CODEX_TOML = join(CODEX_DIR, "config.toml");
const OPENCODE_DIR = join(HOME, ".config", "opencode");
const OPENCODE_JSON = join(OPENCODE_DIR, "opencode.json");
const GEMINI_JSON = join(HOME, ".gemini", "settings.json");

const createCaller = createCallerFactory(appRouter);
const ORIGINAL_PATH = process.env.PATH;
const ORIGINAL_PATHEXT = process.env.PATHEXT;

function makeCtx(overrides: Partial<Context> = {}): Context {
  return {
    userId: "user-1",
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false,
    ...overrides
  };
}

describe("mcpConfig router", () => {
  beforeEach(() => {
    // resetAllMocks also clears `mockImplementation` from previous tests —
    // necessary because some tests install throwing implementations on
    // writeFileSync that would leak into later tests otherwise.
    vi.resetAllMocks();
    // Re-install defaults that the whole suite relies on.
    (homedir as ReturnType<typeof vi.fn>).mockReturnValue("/home/user");
    (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);
    (realpathSync as ReturnType<typeof vi.fn>).mockImplementation(
      (p: string) => p
    );
    delete process.env.NODETOOL_ENV;
    delete process.env.PORT;
    delete process.env.TLS_CERT;
    delete process.env.TLS_KEY;
    process.env.PATH = "";
  });

  afterEach(() => {
    process.env.PATH = ORIGINAL_PATH;
    if (ORIGINAL_PATHEXT === undefined) {
      delete process.env.PATHEXT;
    } else {
      process.env.PATHEXT = ORIGINAL_PATHEXT;
    }
    vi.restoreAllMocks();
  });

  // ── production gate ─────────────────────────────────────────────
  describe("production mode", () => {
    it("status throws SERVICE_UNAVAILABLE in production", async () => {
      process.env.NODETOOL_ENV = "production";
      const caller = createCaller(makeCtx());
      await expect(caller.mcpConfig.status()).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR" // tRPC maps SERVICE_UNAVAILABLE → INTERNAL_SERVER_ERROR
      });
    });

    it("install throws SERVICE_UNAVAILABLE in production", async () => {
      process.env.NODETOOL_ENV = "production";
      const caller = createCaller(makeCtx());
      await expect(
        caller.mcpConfig.install({ targets: ["claude"] })
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    });

    it("status throws in the cloud profile, where the home directory is no user's", async () => {
      process.env.NODETOOL_NODE_PROFILE = "cloud";
      try {
        await expect(createCaller(makeCtx()).mcpConfig.status()).rejects.toMatchObject({
          code: "INTERNAL_SERVER_ERROR"
        });
      } finally {
        delete process.env.NODETOOL_NODE_PROFILE;
      }
    });

    it("uninstall throws SERVICE_UNAVAILABLE in production", async () => {
      process.env.NODETOOL_ENV = "production";
      const caller = createCaller(makeCtx());
      await expect(
        caller.mcpConfig.uninstall({ targets: ["claude"] })
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    });
  });

  // ── status ──────────────────────────────────────────────────────
  describe("status", () => {
    it("returns all targets as not-installed when no config files exist", async () => {
      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.status();
      expect(result.targets).toHaveLength(5);
      for (const t of result.targets) {
        expect(t.present).toBe(false);
        expect(t.installed).toBe(false);
        expect(t.url).toBeNull();
      }
      expect(result.defaultUrl).toMatch(/^https?:\/\//);
    });

    it("defaultUrl uses PORT env var", async () => {
      process.env.PORT = "9999";
      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.status();
      expect(result.defaultUrl).toBe("http://127.0.0.1:9999/mcp");
    });

    it("defaultUrl switches to https when TLS_CERT and TLS_KEY are set", async () => {
      process.env.TLS_CERT = "/etc/cert.pem";
      process.env.TLS_KEY = "/etc/key.pem";
      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.status();
      expect(result.defaultUrl).toMatch(/^https:\/\//);
    });

    it("reads claude installation from the user-scope mcpServers", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockImplementation(
        (p: string) => p === CLAUDE_JSON
      );
      (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            nodetool: { type: "http", url: "http://127.0.0.1:7777/mcp" }
          }
        })
      );

      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.status();
      const claude = result.targets.find((t) => t.target === "claude");
      expect(claude?.installed).toBe(true);
      expect(claude?.url).toBe("http://127.0.0.1:7777/mcp");
      expect(claude?.configPath).toBe(CLAUDE_JSON);
    });

    it("reports a legacy lean-package npx entry without rewriting it", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => p === CLAUDE_JSON);
      (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(JSON.stringify({ mcpServers: { nodetool: {
        type: "stdio", command: "npx", args: ["-y", "--package=@nodetool-ai/cli", "nodetool", "mcp", "serve"]
      } } }));
      const result = await createCaller(makeCtx()).mcpConfig.status();
      expect(result.targets.find((target) => target.target === "claude")?.command).toBe("npx -y --package=@nodetool-ai/cli nodetool mcp serve");
      expect(writeFileSync).not.toHaveBeenCalled();
    });

    it("reports a legacy nodetool stdio entry by its command", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockImplementation(
        (p: string) => p === CLAUDE_JSON
      );
      (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            nodetool: { type: "stdio", command: "nodetool", args: ["mcp", "serve"] }
          }
        })
      );

      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.status();
      const claude = result.targets.find((t) => t.target === "claude");
      expect(claude?.installed).toBe(true);
      expect(claude?.url).toBeNull();
      expect(claude?.command).toBe("nodetool mcp serve");
    });

    it("reports an agent as present from its data directory", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockImplementation(
        (p: string) => p === join(HOME, ".gemini", "antigravity-cli")
      );
      const result = await createCaller(makeCtx()).mcpConfig.status();
      const present = result.targets.filter((t) => t.present).map((t) => t.target);
      expect(present).toEqual(["antigravity"]);
    });

    it("reads codex installation by regex from config.toml", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockImplementation(
        (p: string) => p === CODEX_TOML
      );
      (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(
        `# BEGIN NODETOOL MCP
[mcp_servers.nodetool]
url = "http://127.0.0.1:7777/mcp"
# END NODETOOL MCP
`
      );

      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.status();
      const codex = result.targets.find((t) => t.target === "codex");
      expect(codex?.installed).toBe(true);
      expect(codex?.url).toBe("http://127.0.0.1:7777/mcp");
    });

    it("reads Gemini CLI installation from settings.json", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockImplementation(
        (p: string) => p === GEMINI_JSON
      );
      (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            nodetool: {
              command: "nodetool-mcp",
              args: ["serve"],
              timeout: 900000
            }
          }
        })
      );

      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.status();
      const gemini = result.targets.find((t) => t.target === "gemini");
      expect(gemini?.present).toBe(true);
      expect(gemini?.installed).toBe(true);
      expect(gemini?.command).toBe("nodetool-mcp serve");
      expect(gemini?.configPath).toBe(GEMINI_JSON);
    });

    it("reads opencode installation from opencode.json", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockImplementation(
        (p: string) => p === OPENCODE_JSON
      );
      (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(
        JSON.stringify({
          mcp: {
            nodetool: { type: "remote", url: "http://127.0.0.1:7777/mcp" }
          }
        })
      );

      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.status();
      const opencode = result.targets.find((t) => t.target === "opencode");
      expect(opencode?.installed).toBe(true);
      expect(opencode?.url).toBe("http://127.0.0.1:7777/mcp");
    });

    it("tolerates corrupt JSON config files gracefully", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
      (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue("{garbage");

      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.status();
      for (const t of result.targets) {
        expect(t.installed).toBe(false);
      }
    });

    it("rejects unauthenticated callers", async () => {
      const caller = createCaller(makeCtx({ userId: null }));
      await expect(caller.mcpConfig.status()).rejects.toMatchObject({
        code: "UNAUTHORIZED"
      });
    });
  });

  // ── install ─────────────────────────────────────────────────────
  describe("install", () => {
    it("installs all targets when no targets specified", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);
      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.install({});
      expect(result.results).toHaveLength(5);
      expect(writeFileSync).toHaveBeenCalledTimes(5);
      expect(result.launch).toMatch(/^http/);
    });

    it("keeps the HTTP default when only the lean binary is on PATH", async () => {
      const cli = join("/opt/bin", "nodetool");
      process.env.PATH = "/opt/bin";
      (existsSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => p === cli);
      (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue("#!/usr/bin/env node\n");
      const result = await createCaller(makeCtx()).mcpConfig.install({ targets: ["claude"] });
      expect(result.launch).toMatch(/^http/);
    });

    it("writes a stdio entry when the MCP CLI is on PATH", async () => {
      const cli = join(
        "/opt/bin",
        process.platform === "win32" ? "nodetool-mcp.CMD" : "nodetool-mcp"
      );
      process.env.PATH = "/opt/bin";
      if (process.platform === "win32") process.env.PATHEXT = ".CMD";
      (existsSync as ReturnType<typeof vi.fn>).mockImplementation(
        (p: string) => p === cli
      );
      (readFileSync as ReturnType<typeof vi.fn>).mockImplementation(
        (p: string) => {
          if (p === cli) {
            return process.platform === "win32"
              ? '@ECHO off\r\nnode "%~dp0\\nodetool.js" %*\r\n'
              : "#!/usr/bin/env node\nrequire('./dist/nodetool.js')";
          }
          throw new Error(`unexpected read of ${p}`);
        }
      );
      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.install({ targets: ["claude"] });
      expect(result.launch).toBe("nodetool-mcp serve");
      const written = JSON.parse(
        (writeFileSync as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as string
      );
      expect(written.mcpServers.nodetool).toEqual({
        type: "stdio",
        command: "nodetool-mcp",
        args: ["serve"],
        env: {}
      });
    });

    it("installs only requested targets", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);
      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.install({ targets: ["claude"] });
      expect(result.results).toHaveLength(1);
      expect(result.results[0]?.target).toBe("claude");
      expect(result.results[0]?.success).toBe(true);
      expect(result.results[0]?.configPath).toBe(CLAUDE_JSON);
    });

    it("uses provided url when specified", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);
      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.install({
        targets: ["claude"],
        url: "http://example.com:9000/mcp"
      });
      expect(result.launch).toBe("http://example.com:9000/mcp");
    });

    it("creates parent directories for codex/opencode", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);
      const caller = createCaller(makeCtx());
      await caller.mcpConfig.install({ targets: ["codex", "opencode"] });
      expect(mkdirSync).toHaveBeenCalledWith(CODEX_DIR, {
        recursive: true
      });
      expect(mkdirSync).toHaveBeenCalledWith(
        OPENCODE_DIR,
        { recursive: true }
      );
    });

    it("captures per-target error without failing the whole request", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);
      (writeFileSync as ReturnType<typeof vi.fn>).mockImplementation(
        (p: string) => {
          if (p === CLAUDE_JSON) throw new Error("disk full");
        }
      );

      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.install({
        targets: ["claude", "codex"]
      });
      expect(result.results).toHaveLength(2);
      const claude = result.results.find((r) => r.target === "claude");
      expect(claude?.success).toBe(false);
      expect(claude?.error).toContain("disk full");
      const codex = result.results.find((r) => r.target === "codex");
      expect(codex?.success).toBe(true);
    });

    it("rejects unauthenticated callers", async () => {
      const caller = createCaller(makeCtx({ userId: null }));
      await expect(
        caller.mcpConfig.install({ targets: ["claude"] })
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  // ── uninstall ───────────────────────────────────────────────────
  describe("uninstall", () => {
    it("returns removed=false for targets with no config files", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);
      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.uninstall({ targets: ["claude"] });
      expect(result.results[0]?.removed).toBe(false);
    });

    it("removes nodetool entry from .claude.json when present", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockImplementation(
        (p: string) => p === CLAUDE_JSON
      );
      (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(
        JSON.stringify({
          mcpServers: {
            nodetool: { url: "x" },
            other: { url: "y" }
          }
        })
      );

      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.uninstall({ targets: ["claude"] });
      expect(result.results[0]?.removed).toBe(true);
      // Verify writeFileSync was called with the modified config.
      const writeCalls = (writeFileSync as ReturnType<typeof vi.fn>).mock.calls;
      expect(writeCalls).toHaveLength(1);
      const writtenContent = writeCalls[0]?.[1] as string;
      const parsed = JSON.parse(writtenContent);
      expect(parsed.mcpServers.nodetool).toBeUndefined();
      expect(parsed.mcpServers.other).toBeDefined();
    });

    it("removes block from codex config.toml", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockImplementation(
        (p: string) => p === CODEX_TOML
      );
      (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(
        `[something_else]
foo = "bar"

# BEGIN NODETOOL MCP
url = "x"
# END NODETOOL MCP
`
      );

      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.uninstall({ targets: ["codex"] });
      expect(result.results[0]?.removed).toBe(true);
      const writtenContent = (writeFileSync as ReturnType<typeof vi.fn>).mock
        .calls[0]?.[1] as string;
      expect(writtenContent).not.toContain("BEGIN NODETOOL MCP");
      expect(writtenContent).toContain("something_else");
    });

    it("uninstalls all targets when none specified", async () => {
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);
      const caller = createCaller(makeCtx());
      const result = await caller.mcpConfig.uninstall({});
      expect(result.results).toHaveLength(5);
    });

    it("rejects unauthenticated callers", async () => {
      const caller = createCaller(makeCtx({ userId: null }));
      await expect(
        caller.mcpConfig.uninstall({ targets: ["claude"] })
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });
});
