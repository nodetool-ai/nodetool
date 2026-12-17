// dist/sidecar.mjs with --exit-on-stdin-close (contract D): the sidecar exits
// when its stdin pipe closes, which happens when the app that holds the other
// end ends for any reason, SIGKILL included. No daemon runs: the sidecar
// listens and answers 503 while its daemon link retries.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { freePort, TOKEN, waitFor } from "./fake-daemon.js";

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE = join(PACKAGE_DIR, "dist", "sidecar.mjs");

// The stand-in app: starts the sidecar with a stdin pipe, prints its PID and
// waits. Its arguments are the bundle, the data folder and the daemon path.
const PARENT = `
const { spawn } = require("node:child_process");
const [bundle, dataDir] = process.argv.slice(1);
const child = spawn(process.execPath, [bundle, "--data-dir", dataDir, "--exit-on-stdin-close"], {
  stdio: ["pipe", "ignore", "ignore"]
});
process.stdout.write(child.pid + "\\n");
setInterval(() => {}, 1000);
`;

const pids: number[] = [];
const folders: string[] = [];

function runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** True once something answers HTTP on the port. */
async function listens(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`);
    await response.arrayBuffer();
    return true;
  } catch {
    return false;
  }
}

async function environment(): Promise<{ dataDir: string; port: number; env: NodeJS.ProcessEnv }> {
  const dataDir = await mkdtemp(join(tmpdir(), "sidecar-parent-link-"));
  folders.push(dataDir);
  const port = await freePort();
  return {
    dataDir,
    port,
    env: {
      ...process.env,
      PORT: String(port),
      NODETOOL_SIDECAR_TOKEN: TOKEN,
      // No daemon at this path, so the sidecar never reaches one.
      NODETOOL_DAEMON_PATH: join(dataDir, "no-daemon")
    }
  };
}

beforeAll(() => {
  if (!existsSync(BUNDLE)) {
    throw new Error("No dist/sidecar.mjs. Run `npm run bundle --workspace=packages/sidecar` first.");
  }
});

afterEach(async () => {
  for (const pid of pids.splice(0)) {
    if (runs(pid)) process.kill(pid, "SIGKILL");
  }
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

describe("dist/sidecar.mjs with --exit-on-stdin-close", () => {
  it("exits with status 0 within 5 s when its stdin closes", async () => {
    const { dataDir, port, env } = await environment();
    const child: ChildProcess = spawn(process.execPath, [BUNDLE, "--data-dir", dataDir, "--exit-on-stdin-close"], {
      env,
      stdio: ["pipe", "ignore", "ignore"]
    });
    if (child.pid) pids.push(child.pid);
    const exited = new Promise<{ code: number | null; signal: string | null }>((done) =>
      child.once("exit", (code, signal) => done({ code, signal }))
    );
    await waitFor(() => listens(port), 30_000);
    const started = Date.now();
    child.stdin?.end();
    expect(await Promise.race([exited, sleep(6_000, "still running")])).toEqual({ code: 0, signal: null });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await listens(port)).toBe(false);
  });

  it("exits within 5 s when the app that started it is killed", async () => {
    const { dataDir, port, env } = await environment();
    const parent = spawn(process.execPath, ["-e", PARENT, BUNDLE, dataDir], { env, stdio: ["ignore", "pipe", "inherit"] });
    if (parent.pid) pids.push(parent.pid);
    let output = "";
    parent.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    await waitFor(() => output.includes("\n"), 10_000);
    const sidecar = Number(output.trim());
    expect(sidecar).toBeGreaterThan(0);
    pids.push(sidecar);
    await waitFor(() => listens(port), 30_000);

    const parentExited = new Promise<void>((done) => parent.once("exit", () => done()));
    parent.kill("SIGKILL");
    await parentExited;
    const started = Date.now();
    await waitFor(() => !runs(sidecar), 5_000);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await listens(port)).toBe(false);
  });
});
