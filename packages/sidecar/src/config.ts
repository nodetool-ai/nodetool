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

export interface SidecarConfig {
  /** The data folder whose daemon the sidecar uses. */
  dataDir: string;
  /** The loopback port the app picked. */
  port: number;
  /** The bearer token of every request but `GET /health`. */
  token: string;
}

export type ConfigResult =
  | { ok: true; config: SidecarConfig }
  | { ok: false; message: string };

function argument(argv: readonly string[], name: string): string | undefined {
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index];
    if (value === name) return argv[index + 1];
    if (value?.startsWith(`${name}=`)) return value.slice(name.length + 1);
  }
  return undefined;
}

/**
 * Read `--data-dir`, `PORT` and `NODETOOL_SIDECAR_TOKEN`. The message of a
 * refusal names the value that is wrong, never the token itself.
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
  return { ok: true, config: { dataDir, port, token } };
}
