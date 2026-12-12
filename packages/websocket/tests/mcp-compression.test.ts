/**
 * `/mcp` answers are JSON-RPC bodies of tens to hundreds of KB (`tools/list`,
 * the mini-app page), and nothing in front of the server compresses them.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { initTestDb } from "@nodetool-ai/models";
import { closeAllMcpHttpSessions, handleMcpHttpRequest } from "../src/mcp-server.js";
import { compressJsonResponse } from "../src/lib/trpc-compression.js";

let dataDir: string;
const dataDirEnv = process.platform === "win32" ? "APPDATA" : "XDG_DATA_HOME";
let previousDataDir: string | undefined;

beforeAll(() => {
  previousDataDir = process.env[dataDirEnv];
  dataDir = mkdtempSync(join(tmpdir(), "nodetool-mcp-gzip-"));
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

afterEach(() => {
  closeAllMcpHttpSessions();
});

const options = { agentToolsScope: { userId: "1", source: "http-session" as const } };
const headers = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream"
};

async function listTools(): Promise<Response> {
  const init = await handleMcpHttpRequest(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" }
        }
      })
    }),
    options
  );
  const sessionId = init!.headers.get("mcp-session-id")!;
  const response = await handleMcpHttpRequest(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        ...headers,
        "mcp-session-id": sessionId,
        "mcp-protocol-version": "2025-06-18"
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })
    }),
    options
  );
  return response!;
}

describe("/mcp response compression", () => {
  it("gzips tools/list for a client that accepts gzip", async () => {
    const compressed = await compressJsonResponse(await listTools(), "gzip, deflate");
    expect(compressed.headers.get("content-encoding")).toBe("gzip");
    const body = JSON.parse(
      gunzipSync(Buffer.from(await compressed.arrayBuffer())).toString("utf8")
    ) as { result: { tools: unknown[] } };
    expect(body.result.tools.length).toBeGreaterThan(10);
  });

  it("leaves the body alone for a client that does not", async () => {
    const plain = await compressJsonResponse(await listTools(), undefined);
    expect(plain.headers.get("content-encoding")).toBeNull();
    const body = (await plain.json()) as { result: { tools: unknown[] } };
    expect(body.result.tools.length).toBeGreaterThan(10);
  });
});
