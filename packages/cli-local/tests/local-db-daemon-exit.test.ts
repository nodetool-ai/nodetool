import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  boundsAfterWelcome,
  DaemonCapability,
  encodeFrame,
  endpointFor,
  FrameDecoder,
  FrameType
} from "@nodetool-ai/daemon-client";

const LIMITS = {
  maxPayloadBytes: 64 * 1024 * 1024,
  maxRequests: 64,
  maxInboundBytes: 96 * 1024 * 1024,
  maxOutboundBytes: 96 * 1024 * 1024,
  eventQueue: 1024
};

const localDbDistUrl = pathToFileURL(
  fileURLToPath(new URL("../dist/local-db.js", import.meta.url))
).href;

describe("TSB2: one-shot CLI subprocess exits cleanly in daemon mode", () => {
  const dirs: string[] = [];
  const servers: Array<{ server: Server; socket: string }> = [];

  afterEach(async () => {
    for (const item of servers.splice(0)) {
      await new Promise<void>((resolve) => item.server.close(() => resolve()));
      await unlink(item.socket).catch(() => undefined);
    }
    await Promise.all(
      dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  it("exits with code 0 after setupLocalDb() prints output without hanging on the daemon socket", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "cli-local-tsb2-"));
    dirs.push(dataDir);
    const endpoint = await endpointFor(dataDir);
    await mkdir(endpoint.socketDir, { recursive: true, mode: 0o700 });
    await unlink(endpoint.socket).catch(() => undefined);

    let sawGoodbye = false;
    const server = createServer((socket) => {
      const decoder = new FrameDecoder();
      let welcomed = false;
      const encode = (type: FrameType, header: Record<string, unknown>, payload = new Uint8Array()) =>
        encodeFrame({ type, header, payload }, boundsAfterWelcome(LIMITS.maxPayloadBytes));
      socket.on("error", () => undefined);
      socket.on("data", (chunk: Buffer) => {
        const frames = decoder.feed(chunk);
        for (const frame of frames) {
          if (!welcomed) {
            welcomed = true;
            decoder.setBounds(boundsAfterWelcome(LIMITS.maxPayloadBytes));
            socket.write(
              encode(FrameType.welcome, {
                protocol: 2,
                daemon: { version: "0.9.0", pid: process.pid, instanceId: "a1b2c3d4a1b2c3d4a1b2c3d4a1b2c3d4" },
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
                limits: LIMITS,
                idleTimeoutMs: 30_000
              })
            );
            continue;
          }
          if (frame.type === FrameType.goodbye) {
            sawGoodbye = true;
            socket.end();
            continue;
          }
          if (frame.type === FrameType.request) {
            const id = frame.header.id as number;
            socket.write(
              encode(FrameType.response, {
                id,
                ok: true,
                result: { columns: ["ok"], rows: [[1]] }
              })
            );
          }
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(endpoint.socket, () => resolve());
    });
    servers.push({ server, socket: endpoint.socket });

    // One-shot child script that opens the local DB via daemon, prints output,
    // and returns WITHOUT calling closeLocalDb() explicitly.
    const scriptPath = join(dataDir, "oneshot.mjs");
    await writeFile(
      scriptPath,
      [
        `import { setupLocalDb } from ${JSON.stringify(localDbDistUrl)};`,
        `await setupLocalDb();`,
        `process.stdout.write("ONESHOT_DONE\\n");`
      ].join("\n"),
      "utf8"
    );

    const outcome = await new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
      stdout: string;
      stderr: string;
      timedOut: boolean;
    }>((resolve) => {
      const child = spawn(process.execPath, [scriptPath], {
        env: {
          ...process.env,
          NODETOOL_DAEMON: "1",
          DB_PATH: endpoint.database,
          NODETOOL_LOG_LEVEL: "error"
        },
        stdio: ["ignore", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      child.stdout.on("data", (d: Buffer) => { stdout += d.toString("utf8"); });
      child.stderr.on("data", (d: Buffer) => { stderr += d.toString("utf8"); });
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, 4000);
      child.once("exit", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal, stdout, stderr, timedOut });
      });
    });

    expect(outcome.stdout.trim()).toBe("ONESHOT_DONE");
    expect(outcome.timedOut).toBe(false);
    expect(outcome.code).toBe(0);
    expect(sawGoodbye).toBe(true);
  });
});
