import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  boundsAfterWelcome,
  DaemonCapability,
  encodeFrame,
  endpointFor,
  FrameDecoder,
  FrameType
} from "@nodetool-ai/daemon-client";

const exec = promisify(execFile);
const directories: string[] = [];
const entry = fileURLToPath(new URL("../dist/nodetool.js", import.meta.url));
const rows = [{ id: "fal-fixture", provider: "fal" }, { id: "openai-fixture", provider: "openai" }];

afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))); });

async function list(args: readonly string[], command: readonly string[] = ["models", "list"]): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "models-provider-filter-"));
  directories.push(directory);
  const providers = `export async function listAllModels() { return ${JSON.stringify(rows)}; }
    export async function closePythonProviders() {}
    export async function listConfiguredProviderInfo() { return [{provider:"fal",capabilities:["text_generation"]},{provider:"openai",capabilities:["text_generation"]}]; }
    export async function listOllamaModels() { return []; }
    export async function listProviderModels() { return []; }`;
  const apiClient = `export function createApiClient() { return { models: { all: { query: async () => ${JSON.stringify(rows.map((row) => ({ ...row, remote: true })))} } } }; }`;
  const script = `import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (context.parentURL?.endsWith('/index.js')) {
        if (specifier === '@nodetool-ai/cli-providers') return {url:'data:text/javascript,'+encodeURIComponent(${JSON.stringify(providers)}),shortCircuit:true};
        if (specifier === './api-client.js') return {url:'data:text/javascript,'+encodeURIComponent(${JSON.stringify(apiClient)}),shortCircuit:true};
      }
      return next(specifier,context);
    }});`;
  const hook = join(directory, "fixture.mjs");
  await writeFile(hook, script);
  const result = await exec(process.execPath, ["--import", hook, entry, ...command, ...args, "--json"], {
    env: { ...process.env, NODETOOL_API_URL: "", NODETOOL_DATA_DIR: directory, SECRETS_MASTER_KEY: "1".repeat(64), NODETOOL_LOG_LEVEL: "error" },
    timeout: 30_000
  });
  return result.stdout;
}

describe("models feature provider filter", () => {
  it("filters the actual child CLI's cached list and preserves the unfiltered output", async () => {
    expect(JSON.parse(await list([]))).toEqual(rows);
    expect(JSON.parse(await list(["--provider", "fal"]))).toEqual([rows[0]]);
    expect(JSON.parse(await list(["-p", "fal"]))).toEqual([rows[0]]);
  });

  it("applies the same filter to remote server rows", async () => {
    expect(JSON.parse(await list(["--api-url", "https://fixture.invalid", "--provider", "fal"]))).toEqual([{ ...rows[0], remote: true }]);
  });

  it("accepts delegated provider info user arguments and filters its result", async () => {
    expect(JSON.parse(await list([], ["providers", "info", "fal"]))).toEqual([{ provider: "fal", capabilities: ["text_generation"] }]);
  });

  it("exits 1 with a JSON error when the named provider is not configured", async () => {
    const failure = await list([], ["providers", "info", "anthropic"]).then(
      () => null,
      (error: { code?: number; stdout?: string }) => error
    );
    expect(failure?.code).toBe(1);
    expect(JSON.parse(failure?.stdout ?? "{}")).toEqual({
      error: "Provider 'anthropic' is unknown or has no credentials set. Configured providers: fal, openai."
    });
  });

  it("rejects an invalid provider before querying models", async () => {
    await expect(list(["--provider", "invalid provider"])).rejects.toThrow("Provider must be an identifier");
  });

  it("TSB2: closes the daemon client and exits 0 after models list in NODETOOL_DAEMON=1 mode", async () => {
    const directory = await mkdtemp(join(tmpdir(), "models-daemon-exit-"));
    directories.push(directory);
    const endpoint = await endpointFor(directory);
    await mkdir(endpoint.socketDir, { recursive: true, mode: 0o700 });
    await unlink(endpoint.socket).catch(() => undefined);

    const limits = {
      maxPayloadBytes: 64 * 1024 * 1024,
      maxRequests: 64,
      maxInboundBytes: 96 * 1024 * 1024,
      maxOutboundBytes: 96 * 1024 * 1024,
      eventQueue: 1024
    };
    let sawGoodbye = false;
    const server: Server = createServer((socket) => {
      const decoder = new FrameDecoder();
      let welcomed = false;
      const encode = (type: FrameType, header: Record<string, unknown>, payload = new Uint8Array()) =>
        encodeFrame({ type, header, payload }, boundsAfterWelcome(limits.maxPayloadBytes));
      socket.on("error", () => undefined);
      socket.on("data", (chunk: Buffer) => {
        for (const frame of decoder.feed(chunk)) {
          if (!welcomed) {
            welcomed = true;
            decoder.setBounds(boundsAfterWelcome(limits.maxPayloadBytes));
            socket.write(
              encode(FrameType.welcome, {
                protocol: 2,
                daemon: { version: "0.9.0", pid: process.pid, instanceId: "b2c3d4e5b2c3d4e5b2c3d4e5b2c3d4e5" },
                database: endpoint.database,
                dataDir: endpoint.dbDir,
                session: 1,
                schemaVersion: "20261211_000001",
                capabilities: [
                  DaemonCapability.sql,
                  DaemonCapability.rowsRead,
                  DaemonCapability.secrets
                ],
                grants: { trusted: true },
                limits,
                idleTimeoutMs: 30_000
              })
            );
            continue;
          }
          if (frame.type === FrameType.goodbye) {
            sawGoodbye = true;
            socket.end();
          }
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(endpoint.socket, () => resolve());
    });

    try {
      const providers = `export async function listAllModels() { return ${JSON.stringify(rows)}; }
        export async function closePythonProviders() {}
        export async function listConfiguredProviderInfo() { return []; }
        export async function listOllamaModels() { return []; }
        export async function listProviderModels() { return []; }`;
      const script = `import { registerHooks } from 'node:module';
        registerHooks({ resolve(specifier, context, next) {
          if (context.parentURL?.endsWith('/index.js') && specifier === '@nodetool-ai/cli-providers') {
            return {url:'data:text/javascript,'+encodeURIComponent(${JSON.stringify(providers)}),shortCircuit:true};
          }
          return next(specifier,context);
        }});`;
      const hook = join(directory, "fixture.mjs");
      await writeFile(hook, script);

      const result = await exec(process.execPath, ["--import", hook, entry, "models", "list", "--json"], {
        env: {
          ...process.env,
          NODETOOL_API_URL: "",
          NODETOOL_DAEMON: "1",
          DB_PATH: endpoint.database,
          NODETOOL_DATA_DIR: directory,
          NODETOOL_LOG_LEVEL: "error"
        },
        timeout: 10_000
      });
      expect(JSON.parse(result.stdout)).toEqual(rows);
      expect(sawGoodbye).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await unlink(endpoint.socket).catch(() => undefined);
    }
  });
});
