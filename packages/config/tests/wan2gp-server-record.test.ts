import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  WAN2GP_SERVER_RECORD,
  forgetWan2GPServer,
  recordWan2GPServer,
  stopRecordedWan2GPServer
} from "../src/wan2gp-server-record.js";
import { uninstallWan2GP } from "../src/wan2gp-runtime.js";

const dirs: string[] = [];
const children: ChildProcess[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "wan2gp-record-"));
  dirs.push(dir);
  return dir;
}

/** A stand-in for a running Wan2GP server. */
function sleeper(): ChildProcess {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  children.push(child);
  return child;
}

function exited(child: ChildProcess): Promise<void> {
  return child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise((resolve) => child.once("exit", () => resolve()));
}

afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe.skipIf(process.platform === "win32")("Wan2GP server record", () => {
  it("stops the recorded server and removes the record", async () => {
    const dir = await tempDir();
    const server = sleeper();
    await recordWan2GPServer(dir, server.pid!);
    expect(await stopRecordedWan2GPServer(dir)).toBe(true);
    await exited(server);
    expect(server.signalCode).toBe("SIGTERM");
    await expect(readFile(join(dir, WAN2GP_SERVER_RECORD), "utf8")).rejects.toThrow(/ENOENT/);
  });

  it("leaves a server alone whose backend still runs when asked for orphans only", async () => {
    const dir = await tempDir();
    const server = sleeper();
    // This test process is the owner, and it runs.
    await recordWan2GPServer(dir, server.pid!);
    expect(await stopRecordedWan2GPServer(dir, { orphanOnly: true })).toBe(false);
    expect(server.exitCode).toBeNull();
  });

  it("stops an orphan whose backend is gone", async () => {
    const dir = await tempDir();
    const server = sleeper();
    const owner = sleeper();
    owner.kill("SIGKILL");
    await exited(owner);
    await writeFile(
      join(dir, WAN2GP_SERVER_RECORD),
      JSON.stringify({ pid: server.pid, owner: owner.pid, started: Date.now() })
    );
    expect(await stopRecordedWan2GPServer(dir, { orphanOnly: true })).toBe(true);
    await exited(server);
  });

  it("ignores a record from before the last boot", async () => {
    const dir = await tempDir();
    const server = sleeper();
    await writeFile(join(dir, WAN2GP_SERVER_RECORD), JSON.stringify({ pid: server.pid, owner: 1, started: 0 }));
    expect(await stopRecordedWan2GPServer(dir)).toBe(false);
    expect(server.exitCode).toBeNull();
  });

  it("keeps the record of a newer server when an older one exits", async () => {
    const dir = await tempDir();
    const server = sleeper();
    await recordWan2GPServer(dir, server.pid!);
    await forgetWan2GPServer(dir, server.pid! + 100_000);
    expect(JSON.parse(await readFile(join(dir, WAN2GP_SERVER_RECORD), "utf8")).pid).toBe(server.pid);
  });

  it("stops the running server before uninstalling", async () => {
    const dir = await tempDir();
    const installDir = join(dir, "wan2gp");
    const server = sleeper();
    await import("node:fs/promises").then((fs) => fs.mkdir(installDir));
    await recordWan2GPServer(installDir, server.pid!);
    await uninstallWan2GP(installDir);
    await exited(server);
    expect(server.signalCode).toBe("SIGTERM");
  });
});
