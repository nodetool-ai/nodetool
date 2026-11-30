/**
 * A headless server has no desktop app and often no `nodetool` CLI, so
 * provider keys live in ~/.nodetool/.env. The standalone `nodetool-mcp`
 * executable must read that file the way the `nodetool` CLI does.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it } from "vitest";

const providerSchema = (text: string): { id: string; available: boolean }[] =>
  (JSON.parse(text) as { providers: { id: string; available: boolean }[] }).providers;

it("reads provider keys from ~/.nodetool/.env, and not from the working directory, when started on its own", async () => {
  const home = mkdtempSync(join(tmpdir(), "nodetool-mcp-env-"));
  mkdirSync(join(home, ".nodetool"));
  writeFileSync(join(home, ".nodetool", ".env"), "OPENAI_API_KEY=sk-env-file-test\n", { mode: 0o600 });
  const workdir = join(home, "project");
  mkdirSync(workdir);
  // The agent client's working directory can be an untrusted clone: its env files are not read.
  writeFileSync(join(workdir, ".env"), "ANTHROPIC_API_KEY=sk-project-env\nOPENAI_API_KEY=sk-project-env\n", { mode: 0o600 });
  writeFileSync(join(workdir, ".env.local"), "GEMINI_API_KEY=sk-project-env-local\n", { mode: 0o600 });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", import.meta.resolve("tsx"), resolve(import.meta.dirname, "../src/nodetool.ts"), "serve"],
    cwd: workdir,
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: home,
      USERPROFILE: home,
      XDG_DATA_HOME: join(home, "data"),
      XDG_CONFIG_HOME: join(home, "config"),
      PORT: "1",
      NODETOOL_LOG_LEVEL: "error",
      SECRETS_MASTER_KEY: "0".repeat(64)
    },
    stderr: "pipe"
  });
  let diagnostics = "";
  transport.stderr?.on("data", (chunk: Buffer) => { diagnostics += chunk.toString(); });
  const client = new Client({ name: "env-file-test", version: "1" });
  try {
    await client.connect(transport);
    const response = await client.callTool({ name: "list_providers", arguments: {} });
    const content = response.content as { type: string; text: string }[];
    const providers = providerSchema(content[0]?.text ?? "{}");
    const openai = providers.find(provider => provider.id === "openai");
    expect(openai, diagnostics).toMatchObject({ available: true });
    // A key-based provider without a key is left out of the list or listed as unavailable.
    const available = (id: string): boolean =>
      providers.some(provider => provider.id === id && provider.available);
    expect(available("anthropic"), diagnostics).toBe(false);
    expect(available("gemini"), diagnostics).toBe(false);
  } finally {
    await client.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 120_000);
