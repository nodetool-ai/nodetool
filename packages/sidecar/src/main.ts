/**
 * The program of the sidecar: `node sidecar.mjs --data-dir <folder>` with
 * `PORT`, `NODETOOL_SIDECAR_TOKEN` and `NODETOOL_DAEMON_PATH` in the
 * environment (contract D of step T6). SIGTERM or SIGINT ends it within 5 s,
 * and so does the end of stdin with `--exit-on-stdin-close`.
 */
import { createLogger } from "@nodetool-ai/config";
import { DaemonClient } from "@nodetool-ai/daemon-client";

import { SIDECAR_IDENTITY, SIDECAR_WANT, startSidecar, type Sidecar, type SidecarOptions } from "./composition.js";
import { CONFIG_EXIT_STATUS, readConfig } from "./config.js";
import type { DaemonLinkClient } from "./daemon-link.js";
import { Redactor } from "./redact.js";

const log = createLogger("nodetool.sidecar");

/** How long a stop may take before the process exits anyway. Under the 5 s of contract D. */
export const STOP_DEADLINE_MS = 4_000;

/** The part of `process` the program uses. */
export interface ProcessLike {
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  on(signal: "SIGTERM" | "SIGINT", handler: () => void): unknown;
  exit(status: number): void;
  /** The standard input, opened only with `--exit-on-stdin-close`. */
  stdin?: () => NodeJS.ReadableStream;
  stdout?: NodeJS.WriteStream;
  stderr?: NodeJS.WriteStream;
}

/** Environment names that hold a credential, whose values must not reach a log line. */
function isCredentialName(name: string): boolean {
  return /KEY|TOKEN|SECRET|PASSWORD/.test(name);
}

/** Open the daemon connection of `dataDir` as the sidecar. */
export function connectDaemon(dataDir: string): Promise<DaemonLinkClient> {
  return DaemonClient.connect({
    dataDir,
    identity: { ...SIDECAR_IDENTITY },
    want: [...SIDECAR_WANT]
  });
}

export interface MainOverrides {
  connectDaemon?: SidecarOptions["connectDaemon"];
  link?: SidecarOptions["link"];
}

/**
 * Run the sidecar in `proc`. Resolves with the running sidecar, or null when
 * it exited at once: a bad argument (status 2) or a port it cannot bind
 * (status 1).
 */
export async function main(proc: ProcessLike, overrides: MainOverrides = {}): Promise<Sidecar | null> {
  const parsed = readConfig(proc.argv, proc.env);
  if (!parsed.ok) {
    log.error(parsed.message);
    proc.exit(CONFIG_EXIT_STATUS);
    return null;
  }
  const { config } = parsed;
  const redactor = new Redactor();
  redactor.add(config.token);
  for (const [name, value] of Object.entries(proc.env)) {
    if (isCredentialName(name)) redactor.add(value);
  }
  if (proc.stdout) redactor.install(proc.stdout);
  if (proc.stderr) redactor.install(proc.stderr);

  let sidecar: Sidecar;
  try {
    sidecar = await startSidecar({
      config,
      connectDaemon: overrides.connectDaemon ?? (() => connectDaemon(config.dataDir)),
      redactor,
      exit: (status) => proc.exit(status),
      ...(overrides.link && { link: overrides.link })
    });
  } catch (error) {
    log.error(`The sidecar could not listen on 127.0.0.1:${config.port}: ${error instanceof Error ? error.message : String(error)}`);
    proc.exit(1);
    return null;
  }

  let stopping = false;
  const onSignal = (reason: string): void => {
    if (stopping) return;
    stopping = true;
    log.info(`Stopping on ${reason}`);
    const deadline = setTimeout(() => proc.exit(0), STOP_DEADLINE_MS);
    deadline.unref();
    void sidecar
      .stop()
      .catch((error: unknown) => log.warn(`Stop failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        clearTimeout(deadline);
        proc.exit(0);
      });
  };
  proc.on("SIGTERM", () => onSignal("SIGTERM"));
  proc.on("SIGINT", () => onSignal("SIGINT"));
  if (config.exitOnStdinClose && proc.stdin) {
    // The app holds the other end of this pipe. The end of stdin means the app is gone.
    const stdin = proc.stdin();
    const closed = (): void => onSignal("the end of stdin");
    stdin.once("end", closed);
    stdin.once("close", closed);
    stdin.once("error", closed);
    stdin.resume();
  }
  return sidecar;
}
