// Thin guest wrapper over the native `__host.exec` capability.
// Only programs explicitly granted by the embedder can be probed or executed.

function execHost() {
  const host = globalThis.__host?.exec;
  if (!host) throw new Error("Native exec host capability is not installed");
  return host;
}

export class HostBinaryMissingError extends Error {
  constructor(binary) {
    super(`${binary} is not installed or is not on PATH. Add ${binary} to PATH.`);
    this.name = "HostBinaryMissingError";
    this.binary = binary;
  }
}

/** Whether the embedder installed the `__host.exec` capability. */
export function hasExec() {
  return typeof globalThis.__host?.exec?.has === "function" &&
    typeof globalThis.__host?.exec?.run === "function";
}

/** Whether `program` is granted and available on the host. */
export function hasProgram(program) {
  if (typeof program !== "string" || !program) return false;
  const host = globalThis.__host?.exec;
  if (typeof host?.has !== "function") return false;
  return Boolean(host.has(program));
}

export const has = hasProgram;

/** Run a granted host program and return `{ stdout, stderr, exitCode, timedOut, truncated }`. */
export async function runProgram(program, args = [], options = {}) {
  options?.signal?.throwIfAborted?.();
  if (typeof program !== "string" || !program) {
    throw new TypeError("exec: program name must be a non-empty string");
  }
  const host = execHost();
  const argv = Array.isArray(args) ? args.map((arg) => String(arg)) : [];
  const hostOptions = {};
  if (typeof options?.cwd === "string" && options.cwd) hostOptions.cwd = options.cwd;
  if (typeof options?.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0) {
    hostOptions.timeoutMs = options.timeoutMs;
  }
  if (options?.env && typeof options.env === "object" && !Array.isArray(options.env)) {
    hostOptions.env = Object.fromEntries(
      Object.entries(options.env).map(([k, v]) => [String(k), String(v)])
    );
  }
  if (typeof options?.maxOutputBytes === "number" && Number.isFinite(options.maxOutputBytes) && options.maxOutputBytes > 0) {
    hostOptions.maxOutputBytes = options.maxOutputBytes;
  }
  const raw = await host.run(program, argv, hostOptions);
  options?.signal?.throwIfAborted?.();
  const stdout = typeof raw?.stdout === "string" ? raw.stdout : "";
  const stderr = typeof raw?.stderr === "string" ? raw.stderr : "";
  if (typeof options?.onStderrLine === "function" && stderr) {
    for (const line of stderr.split(/\r?\n/)) {
      if (!line) continue;
      try {
        options.onStderrLine(line);
      } catch {
        // A progress callback must not fail the run it observes.
      }
    }
  }
  return {
    stdout,
    stderr,
    exitCode: typeof raw?.exitCode === "number" ? raw.exitCode : 0,
    timedOut: Boolean(raw?.timedOut),
    truncated: Boolean(raw?.truncated)
  };
}

export const run = runProgram;

/** As `runHostBinary` in `@nodetool-ai/runtime`, backed by `__host.exec`. */
export async function runHostBinary(cmd, args = [], options = {}) {
  options?.signal?.throwIfAborted?.();
  if (!hasProgram(cmd)) throw new HostBinaryMissingError(cmd);
  const res = await runProgram(cmd, args, options);
  return {
    stdout: res.stdout,
    stderr: res.stderr,
    exitCode: res.timedOut && res.exitCode === 0 ? 124 : res.exitCode,
    truncated: res.truncated
  };
}

export default { hasExec, hasProgram, runProgram, has, run, HostBinaryMissingError, runHostBinary };
