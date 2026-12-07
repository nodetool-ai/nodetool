/**
 * The process interface of the sidecar (contract D of step T6): the
 * arguments and the environment the app sets. A bad value is exit status 2,
 * before the sidecar listens.
 */
import { isAbsolute } from "node:path";

/** The shortest bearer token the sidecar accepts. */
export const MIN_TOKEN_LENGTH = 32;

/** The exit status of a start with a bad argument or environment. */
export const CONFIG_EXIT_STATUS = 2;

/**
 * The argument that makes the sidecar exit when its stdin closes. The app
 * passes it and holds the other end of that pipe, which closes when the app
 * ends for any reason, a crash or SIGKILL included.
 */
export const EXIT_ON_STDIN_CLOSE = "--exit-on-stdin-close";

export interface SidecarConfig {
  /** The data folder whose daemon the sidecar uses. */
  dataDir: string;
  /** The loopback port the app picked. */
  port: number;
  /** The bearer token of every request but `GET /health`. */
  token: string;
  /** A loopback fal queue for tests, from NODETOOL_SIDECAR_FAL_ORIGIN. Unset in an app. */
  falOrigin?: string;
  /** Exit when stdin closes ({@link EXIT_ON_STDIN_CLOSE}). */
  exitOnStdinClose?: true;
}

export type ConfigResult =
  | { ok: true; config: SidecarConfig }
  | { ok: false; message: string };

/** The hosts a test fal origin may name: loopback only. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]"]);

/** The origin of `value` when it is an http origin on a loopback address, else null. */
export function loopbackOrigin(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || !LOOPBACK_HOSTS.has(url.hostname)) return null;
  // An origin only: no user, path, query or fragment.
  return value.replace(/\/$/, "") === url.origin ? url.origin : null;
}

function argument(argv: readonly string[], name: string): string | undefined {
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index];
    if (value === name) return argv[index + 1];
    if (value?.startsWith(`${name}=`)) return value.slice(name.length + 1);
  }
  return undefined;
}

/**
 * Read `--data-dir`, the optional `--exit-on-stdin-close`, `PORT`,
 * `NODETOOL_SIDECAR_TOKEN` and the optional `NODETOOL_SIDECAR_FAL_ORIGIN`. The
 * message of a refusal names the value that is wrong, never the token itself.
 */
export function readConfig(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>
): ConfigResult {
  const token = env["NODETOOL_SIDECAR_TOKEN"] ?? "";
  if (token.length < MIN_TOKEN_LENGTH) {
    return {
      ok: false,
      message: `NODETOOL_SIDECAR_TOKEN must have at least ${MIN_TOKEN_LENGTH} characters`
    };
  }
  const dataDir = argument(argv, "--data-dir");
  if (!dataDir || !isAbsolute(dataDir)) {
    return { ok: false, message: "--data-dir must name an absolute folder" };
  }
  const rawPort = env["PORT"] ?? "";
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 1 || port > 65_535) {
    return { ok: false, message: "PORT must be a port number from 1 to 65535" };
  }
  const base: SidecarConfig = {
    dataDir,
    port,
    token,
    ...(argv.includes(EXIT_ON_STDIN_CLOSE) && { exitOnStdinClose: true })
  };
  const rawFalOrigin = env["NODETOOL_SIDECAR_FAL_ORIGIN"];
  if (rawFalOrigin === undefined || rawFalOrigin === "") {
    return { ok: true, config: base };
  }
  const falOrigin = loopbackOrigin(rawFalOrigin);
  if (falOrigin === null) {
    return {
      ok: false,
      message: "NODETOOL_SIDECAR_FAL_ORIGIN must be an http origin on 127.0.0.1 or [::1]"
    };
  }
  return { ok: true, config: { ...base, falOrigin } };
}
