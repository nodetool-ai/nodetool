// The detached start of daemon.md 6.2 and its status channel, the Node twin
// of native/daemon/client/src/launch_posix.cpp. Node cannot fork twice, so the
// daemon is a child in its own session (setsid) that this process does not
// wait for. Its status pipe is file descriptor 3.
//
// Descriptors: stdin, stdout and stderr of the daemon are /dev/null. On macOS
// libuv starts the child with posix_spawn and POSIX_SPAWN_CLOEXEC_DEFAULT, so
// the daemon gets file descriptors 0 to 3 and no other. On Linux libuv forks,
// and the child keeps every descriptor without FD_CLOEXEC. Node and libuv
// open each descriptor of their own with O_CLOEXEC, so only a descriptor that
// this process inherited without FD_CLOEXEC from its parent reaches the
// daemon. The host that starts a sidecar must not pass it such a descriptor.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";

import { ClientErrorCode, DaemonError } from "./errors.js";

export const DAEMON_EXECUTABLE_NAME = process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";

/** One launch result: `{result: "serving" | "lost_race" | ..., ...}`. */
export type LaunchResult = Record<string, unknown>;

/**
 * The binary to start: the given path, then NODETOOL_DAEMON_PATH, then
 * `nodetool-daemon` beside this process's executable, then
 * ../Helpers/nodetool-daemon of a macOS bundle. Null: none exists. In a
 * sidecar the executable is the Node runtime, not the app, so the sidecar
 * must pass `daemonPath` or set NODETOOL_DAEMON_PATH.
 */
export function daemonBinary(daemonPath?: string): string | null {
  if (daemonPath) {
    return daemonPath;
  }
  const env = process.env.NODETOOL_DAEMON_PATH;
  if (env) {
    return env;
  }
  const self = dirname(process.execPath);
  const beside = join(self, DAEMON_EXECUTABLE_NAME);
  if (existsSync(beside)) {
    return beside;
  }
  // <App>.app/Contents/MacOS/<exe> -> <App>.app/Contents/Helpers/nodetool-daemon
  const helper = join(dirname(self), "Helpers", DAEMON_EXECUTABLE_NAME);
  return existsSync(helper) ? helper : null;
}

/** The text a status channel carried, as a launch result. Null: no line. */
export function parseLaunchLine(text: string): LaunchResult | null {
  const end = text.indexOf("\n");
  const line = end === -1 ? text : text.slice(0, end);
  if (!line) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as LaunchResult) : null;
  } catch {
    return null;
  }
}

/**
 * Starts `binary serve --database <database> --status 3 <extra>` detached and
 * reads one launch result. Null: the channel closed with no line, so the
 * daemon died. Rejects with `start_failed` at `deadline` (a performance.now()
 * value), with `daemon_not_found` when the binary cannot be started, and with
 * `closed` when `signal` aborts. A daemon that started still runs then.
 */
export function launchDaemon(
  binary: string,
  database: string,
  extra: readonly string[],
  deadline: number,
  signal?: AbortSignal
): Promise<LaunchResult | null> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(stopped());
      return;
    }
    if (!existsSync(binary)) {
      rejectPromise(new DaemonError(ClientErrorCode.daemonNotFound, `the nodetool-daemon executable ${binary} does not exist`));
      return;
    }
    let text = "";
    let settled = false;
    const child = spawn(binary, ["serve", "--database", database, "--status", "3", ...extra], {
      detached: true,
      stdio: ["ignore", "ignore", "ignore", "pipe"]
    });
    const channel = child.stdio[3] as Readable | null;
    const timer = setTimeout(
      () => finish(new DaemonError(ClientErrorCode.startFailed, "the daemon did not report its start in time", { subject: "start_timeout" }, true)),
      Math.max(0, deadline - performance.now())
    );
    const onAbort = (): void => finish(stopped());
    signal?.addEventListener("abort", onAbort, { once: true });

    function finish(outcome: LaunchResult | null | DaemonError): void {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      channel?.destroy();
      // The daemon outlives this process. It is not waited for.
      child.unref();
      if (outcome instanceof DaemonError) {
        rejectPromise(outcome);
      } else {
        resolvePromise(outcome);
      }
    }

    child.once("error", (error: NodeJS.ErrnoException) => {
      const missing = error.code === "ENOENT" || error.code === "EACCES";
      finish(
        new DaemonError(
          missing ? ClientErrorCode.daemonNotFound : ClientErrorCode.startFailed,
          `cannot start ${binary}: ${error.message}`
        )
      );
    });
    if (channel === null) {
      finish(new DaemonError(ClientErrorCode.startFailed, "the status channel of the daemon did not open"));
      return;
    }
    channel.setEncoding("utf8");
    channel.on("data", (chunk: string) => {
      text += chunk;
      if (text.includes("\n")) {
        finish(parseLaunchLine(text));
      }
    });
    // A spawn failure also closes the channel. The next turn lets its `error` event win.
    const closed = (): void => {
      setImmediate(() => finish(parseLaunchLine(text)));
    };
    channel.once("end", closed);
    channel.once("close", closed);
    channel.once("error", closed);
  });
}

/** The error of a discovery that the client's close() stopped. */
export function stopped(): DaemonError {
  return new DaemonError(ClientErrorCode.closed, "the daemon client is closed");
}

/** True when no process has this id. A process of another user counts as present. */
export function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}
