import { execFile } from "node:child_process";
import path from "node:path";
import { z } from "zod";
import { setTimeout as delay } from "node:timers/promises";

export interface DaemonTarget {
  binary: string;
  database: string;
}

const statusSchema = z.object({
  instanceId: z.string().min(1),
  version: z.string().min(1),
  pid: z.number().int().positive(),
  draining: z.boolean(),
  connections: z.array(z.object({ app: z.string() }))
}).transform(({ connections, ...status }) => ({
  ...status,
  clients: connections.map(client => client.app).filter(name => name !== "nodetool-daemon-cli")
}));

type DaemonStatus = z.infer<typeof statusSchema>;

export function daemonLogPath(target: DaemonTarget): string {
  return path.join(path.dirname(target.database), "logs", "daemon.log");
}

// Neither command passes --start. Opening the tray must never launch a daemon.
function command(target: DaemonTarget, action: "status" | "stop"): Promise<string | null> {
  return new Promise((resolve, reject) => {
    execFile(target.binary, [action, "--database", target.database], {
      windowsHide: true, timeout: 4000, encoding: "utf8"
    }, (error, stdout, stderr) => {
      if (error && action === "status" && stderr.includes("(no_daemon)")) {
        resolve(null);
      } else if (error) {
        reject(error);
      } else {
        resolve(stdout);
      }
    });
  });
}

export async function readDaemonStatus(target: DaemonTarget): Promise<DaemonStatus | null> {
  const response = await command(target, "status");
  if (response === null) { return null; }
  const parsed = statusSchema.safeParse(JSON.parse(response));
  if (!parsed.success) { throw new Error("Unrecognized daemon status"); }
  return parsed.data;
}

/** Recheck the active vault after stopping our backend. Other apps can share it. */
export async function stopIdleDaemon(target: DaemonTarget, instanceId: string): Promise<void> {
  const current = await readDaemonStatus(target);
  if (!current || current.instanceId !== instanceId) {
    return;
  }
  if (current.clients.length) {
    throw new Error("Another client is using the daemon. Close it and retry.");
  }
  if (!current.draining) {
    await command(target, "stop");
  }
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    await delay(250);
    if ((await readDaemonStatus(target))?.instanceId !== instanceId) {
      return;
    }
  }
  throw new Error("The daemon did not finish shutting down.");
}
