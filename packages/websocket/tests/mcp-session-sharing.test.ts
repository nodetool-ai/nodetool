/**
 * Every MCP session registers the same tools. Their Zod input schemas are
 * immutable, so sessions share them instead of building ~2 MB of schema
 * objects each.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { initTestDb } from "@nodetool-ai/models";
import { createMcpServer } from "../src/mcp-server.js";

let dataDir: string;
const dataDirEnv = process.platform === "win32" ? "APPDATA" : "XDG_DATA_HOME";
let previousDataDir: string | undefined;

beforeAll(() => {
  previousDataDir = process.env[dataDirEnv];
  dataDir = mkdtempSync(join(tmpdir(), "nodetool-mcp-sharing-"));
  process.env[dataDirEnv] = dataDir;
});

afterAll(() => {
  if (previousDataDir === undefined) delete process.env[dataDirEnv];
  else process.env[dataDirEnv] = previousDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  initTestDb();
});

type RegisteredTools = Record<string, { inputSchema?: unknown }>;

function registeredTools(): RegisteredTools {
  const server = createMcpServer({
    agentToolsScope: { userId: "1", source: "http-session" }
  });
  return (server as unknown as { _registeredTools: RegisteredTools })
    ._registeredTools;
}

describe("MCP sessions share tool schemas", () => {
  it("gives two sessions the same schema object for every tool", () => {
    const first = registeredTools();
    const second = registeredTools();
    const names = Object.keys(first);
    expect(names.length).toBeGreaterThan(10);
    expect(Object.keys(second).sort()).toEqual([...names].sort());
    for (const name of names) {
      expect(second[name]?.inputSchema, name).toBe(first[name]?.inputSchema);
    }
  });
});
