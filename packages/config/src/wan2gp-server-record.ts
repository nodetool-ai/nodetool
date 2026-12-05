/**
 * The record of the Wan2GP server NodeTool started from an install, kept in
 * that install as `server.json`.
 *
 * The backend starts the server, but the desktop app and the CLI install,
 * repair, update and uninstall Wan2GP from other processes. Those read the
 * record and stop the server before they change its files, which it holds
 * open. The next backend to start a server also stops one whose backend died
 * without stopping it.
 */
import { z } from "zod";
import { importNodeBuiltin } from "./node-import.js";

export const WAN2GP_SERVER_RECORD = "server.json";
const STOP_TIMEOUT_MS = 15_000;
const POLL_MS = 200;

const recordSchema = z.object({
  /** The Wan2GP server process. */
  pid: z.number().int().positive(),
  /** The backend process that started it and stops it on exit. */
  owner: z.number().int().positive(),
  /** When it started, in epoch milliseconds. */
  started: z.number()
});

type Wan2GPServerRecord = z.infer<typeof recordSchema>;

async function builtins() {
  const fs = await importNodeBuiltin<typeof import("node:fs/promises")>("node:fs/promises");
  const path = await importNodeBuiltin<typeof import("node:path")>("node:path");
  const os = await importNodeBuiltin<typeof import("node:os")>("node:os");
  if (!fs || !path || !os) throw new Error("Managing Wan2GP requires Node.js");
  return { fs, path, os };
}

/** Whether a process runs. A process of another user counts as not ours to stop. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function readRecord(installDir: string): Promise<Wan2GPServerRecord | null> {
  const { fs, path, os } = await builtins();
  try {
    const record = recordSchema.parse(
      JSON.parse(await fs.readFile(path.join(installDir, WAN2GP_SERVER_RECORD), "utf8"))
    );
    // A record from before the last boot names a process id another program may now have.
    const bootedAt = Date.now() - os.uptime() * 1000;
    return record.started >= bootedAt ? record : null;
  } catch {
    return null;
  }
}

/** Note the server a backend started, so another process can stop it. */
export async function recordWan2GPServer(installDir: string, pid: number): Promise<void> {
  const { fs, path } = await builtins();
  const record: Wan2GPServerRecord = { pid, owner: process.pid, started: Date.now() };
  await fs.writeFile(path.join(installDir, WAN2GP_SERVER_RECORD), `${JSON.stringify(record)}\n`);
}

/** Remove the record of a server that exited, unless a newer server replaced it. */
export async function forgetWan2GPServer(installDir: string, pid: number): Promise<void> {
  const { fs, path } = await builtins();
  const record = await readRecord(installDir);
  if (record && record.pid !== pid) return;
  await fs.rm(path.join(installDir, WAN2GP_SERVER_RECORD), { force: true });
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (alive(pid)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return true;
}

/**
 * Stop the recorded server and wait until it exits. With `orphanOnly`, stop
 * it only when the backend that started it no longer runs. Returns whether a
 * server was stopped.
 */
export async function stopRecordedWan2GPServer(
  installDir: string,
  options: { orphanOnly?: boolean; timeoutMs?: number } = {}
): Promise<boolean> {
  const record = await readRecord(installDir);
  if (!record || !alive(record.pid)) return false;
  if (options.orphanOnly && alive(record.owner)) return false;
  try {
    process.kill(record.pid, "SIGTERM");
    if (!(await waitForExit(record.pid, options.timeoutMs ?? STOP_TIMEOUT_MS))) {
      process.kill(record.pid, "SIGKILL");
      await waitForExit(record.pid, STOP_TIMEOUT_MS);
    }
  } catch {
    // It exited between the check and the signal.
  }
  await forgetWan2GPServer(installDir, record.pid);
  return true;
}
