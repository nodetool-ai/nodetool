// The MCP endpoint on the real processes: dist/sidecar.mjs and nodetool-daemon.
// A native app lists and calls the provider tools of the server's MCP mount
// here. The runtime's fake provider answers, so no call leaves loopback.
// Run `npm run bundle`, then `npm run test:loopback`.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DaemonClient } from "@nodetool-ai/daemon-client";
import { daemonClientCall } from "@nodetool-ai/daemon-store/node";
import type { DaemonCall } from "@nodetool-ai/daemon-store";

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(PACKAGE_DIR, "../..");
const BUNDLE = join(PACKAGE_DIR, "dist", "sidecar.mjs");
const DAEMON =
  process.env.NODETOOL_DAEMON_PATH ||
  [join(REPO, "native/daemon/build/server/nodetool-daemon"), join(REPO, "native/daemon/build/nodetool-daemon")].find((path) =>
    existsSync(path)
  ) ||
  "";
const TOKEN = randomBytes(32).toString("hex");
const MASTER_KEY = randomBytes(32).toString("base64");

type Row = Record<string, unknown>;

let scratch = "";
let dataDir = "";
let client: DaemonClient | null = null;
let call: DaemonCall;
let child: ChildProcess | null = null;
let logs = "";
let port = 0;

function payloadOf(reply: { payload?: unknown }): Row {
  const body = reply.payload;
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new Error("the daemon answered no row");
  return body as Row;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const found = (server.address() as AddressInfo).port;
  await new Promise<void>((done) => server.close(() => done()));
  return found;
}

/** The parts of a JSON-RPC answer these tests read. */
interface RpcAnswer {
  result: {
    tools: Array<{ name: string; description: string; inputSchema: { properties?: Record<string, unknown>; required?: string[] } }>;
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
    capabilities: Record<string, unknown>;
  };
}

let nextId = 0;

async function mcp(method: string, params: Row = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream"
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++nextId, method, params })
  });
  return { status: response.status, body: (await response.json()) as RpcAnswer };
}

async function tool(name: string, args: Row) {
  const { status, body } = await mcp("tools/call", { name, arguments: args });
  expect(status, logs).toBe(200);
  const result = body.result;
  return { isError: result.isError === true, value: JSON.parse(result.content[0].text) as Record<string, unknown> };
}

beforeAll(async () => {
  if (!existsSync(DAEMON)) throw new Error("No nodetool-daemon binary. Build native/daemon/build or set NODETOOL_DAEMON_PATH.");
  if (!existsSync(BUNDLE)) throw new Error("No dist/sidecar.mjs. Run `npm run bundle --workspace=packages/sidecar` first.");
  scratch = realpathSync(await mkdtemp(join(tmpdir(), "sidecar-mcp-")));
  dataDir = join(scratch, "data");
  const projectsDir = join(scratch, "projects");
  await mkdir(projectsDir);
  process.env.SECRETS_MASTER_KEY = MASTER_KEY;
  client = await DaemonClient.connect({
    dataDir,
    identity: { kind: "trusted", name: "mcp-loopback-test" },
    want: ["rows.generic.v1"],
    daemonPath: DAEMON,
    daemonArgs: ["--idle-timeout-ms", "300"]
  });
  call = daemonClientCall(client);
  port = await freePort();
  child = spawn(process.execPath, [BUNDLE, "--data-dir", dataDir], {
    env: {
      ...process.env,
      PORT: String(port),
      NODETOOL_SIDECAR_TOKEN: TOKEN,
      NODETOOL_DAEMON_PATH: DAEMON,
      PROJECTS_DIR: projectsDir,
      SECRETS_MASTER_KEY: MASTER_KEY
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (chunk: Buffer) => {
      logs += chunk.toString("utf8");
    });
  }
  const end = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null || Date.now() > end) throw new Error(`The sidecar did not become healthy. Its log:\n${logs}`);
    const status = await fetch(`http://127.0.0.1:${port}/health`)
      .then(async (response) => {
        await response.arrayBuffer();
        return response.status;
      })
      .catch(() => 0);
    if (status === 200) break;
    await sleep(50);
  }
});

afterAll(async () => {
  if (child && child.exitCode === null) {
    child.kill("SIGKILL");
    await new Promise((done) => child?.once("exit", done));
  }
  await client?.close();
  const end = Date.now() + 15_000;
  while (dataDir && existsSync(join(dataDir, "daemon.json")) && Date.now() < end) await sleep(50);
  await sleep(200);
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

describe("the sidecar's MCP endpoint on the daemon", () => {
  it("lists the five provider tools", async () => {
    const { status, body } = await mcp("tools/list");
    expect(status, logs).toBe(200);
    expect(body.result.tools.map((entry) => entry.name)).toEqual([
      "find_model",
      "list_providers",
      "list_models",
      "generate_text",
      "transcribe_audio"
    ]);
  });

  it("lists a provider once the daemon holds its key", async () => {
    await call("secrets.set", { name: "FAL_API_KEY", value: "fal-test-key" });
    const { isError, value } = await tool("list_providers", { capability: "text_to_video" });
    expect(isError, logs).toBe(false);
    expect((value.providers as Array<{ id: string }>).map((entry) => entry.id)).toContain("fal_ai");
  });

  it("generates text and transcribes an asset of the daemon, with a ledger row", async () => {
    const text = await tool("generate_text", { provider: "fake", model: "fake-model-v1", prompt: "Name a color." });
    expect(text, logs).toEqual({
      isError: false,
      value: { type: "text", provider: "fake", model: "fake-model-v1", text: "Hello, this is a fake response!" }
    });

    const project = payloadOf(await call("projects.create", { name: "Film", location: join(scratch, "projects") }));
    const file = join(scratch, "line.wav");
    await writeFile(file, Buffer.from("RIFF0000WAVEfmt "));
    const staged = (await call("assets.stage", { name: "line.wav", contentType: "audio/wav", projectId: project.id })).result as Row;
    const asset = payloadOf(await call("assets.import", { handle: staged.handle, source: file }));

    const heard = await tool("transcribe_audio", { provider: "fake", model: "fake-asr", input_file: `asset://${String(asset.id)}` });
    expect(heard.isError, logs).toBe(false);
    expect(heard.value).toMatchObject({ type: "transcription", provider: "fake", text: "fake transcript" });

    const rows = payloadOf(
      await call("rows.list", { kind: "prediction", where: [{ column: "model", op: "=", value: "fake-asr" }], limit: 10 })
    );
    expect((rows.rows as Row[]).map((row) => row.provider)).toEqual(["fake"]);
  });
});
