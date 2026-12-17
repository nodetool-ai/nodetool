import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, "../../../..");
export const NODE_CLI_PATH = resolve(HERE, "../../dist/nodetool.js");

const TEST_MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
const CLI_TIMEOUT_MS = 60_000;

export interface WorkflowGraph {
  nodes: Array<Record<string, unknown>>;
  edges: Array<Record<string, unknown>>;
}

export interface DualCliCase {
  name: string;
  graph: WorkflowGraph;
  params?: Record<string, unknown>;
  seedWorkspace?: Record<string, string>;
  expectedStatus: "completed" | "failed";
  expectedExitCode: number;
  expectedOutputs: Record<string, unknown[]>;
  expectedErrorIncludes?: string;
  expectedWorkspaceFiles?: Record<string, string>;
}

export interface CliRunResult {
  runtime: "node" | "cpp";
  exitCode: number | null;
  status: "completed" | "failed" | "cancelled" | "unknown";
  outputs: Record<string, unknown[]>;
  error: string | null;
  workspaceDir: string;
  stderr: string;
}

export interface NativeCliPaths {
  runner: string;
  bundle: string;
  daemon: string | null;
  sidecar: string | null;
}

export function resolveNativeCliPaths(): NativeCliPaths | null {
  const exe = process.platform === "win32" ? "nodetool-graph-runner.exe" : "nodetool-graph-runner";
  const runnerCandidates = [
    process.env["NODETOOL_GRAPH_RUNNER"],
    join(REPO_ROOT, "native/graph-runner/build", exe),
    join(REPO_ROOT, "native/graph-runner/build/Release", exe)
  ].filter((candidate): candidate is string => Boolean(candidate));

  const runner = runnerCandidates.find((candidate) => existsSync(candidate));
  if (!runner) {
    return null;
  }

  const bundleCandidates = [
    process.env["NODETOOL_GUEST_BUNDLE"],
    join(dirname(runner), "guest.bin"),
    join(dirname(runner), "guest.js"),
    join(REPO_ROOT, "native/graph-runner/build/guest.bin"),
    join(REPO_ROOT, "native/graph-runner/build/guest.js")
  ].filter((candidate): candidate is string => Boolean(candidate));

  const bundle = bundleCandidates.find((candidate) => existsSync(candidate));
  if (!bundle) {
    return null;
  }

  const daemonExe = process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
  const daemonCandidates = [
    process.env["NODETOOL_DAEMON_PATH"],
    join(dirname(runner), daemonExe),
    join(REPO_ROOT, "native/node-editor/build", daemonExe),
    join(REPO_ROOT, "native/node-editor/build-release", daemonExe)
  ].filter((candidate): candidate is string => Boolean(candidate));

  const daemon = daemonCandidates.find((candidate) => existsSync(candidate)) ?? null;
  const sidecarCandidates = [
    process.env["NT_SIDECAR_SCRIPT"],
    join(REPO_ROOT, "packages/sidecar/dist/sidecar.mjs")
  ].filter((candidate): candidate is string => Boolean(candidate));
  const sidecar = sidecarCandidates.find((candidate) => existsSync(candidate)) ?? null;
  return { runner, bundle, daemon, sidecar };
}

/**
 * Isolated subprocess environment that never accesses the OS master keychain
 * or user data directories.
 */
export function buildIsolatedCliEnv(
  baseDir: string,
  extra: Record<string, string> = {}
): NodeJS.ProcessEnv {
  const dataDir = join(baseDir, "data");
  mkdirSync(dataDir, { recursive: true });
  return {
    ...process.env,
    HOME: baseDir,
    USERPROFILE: baseDir,
    XDG_DATA_HOME: join(baseDir, "xdg-data"),
    APPDATA: join(baseDir, "appdata"),
    NODETOOL_DATA_DIR: dataDir,
    DB_PATH: join(dataDir, "nodetool.sqlite3"),
    DATABASE_URL: "",
    NODETOOL_API_URL: "",
    // Suppress OS keychain prompts in both Node.js (@nodetool-ai/security) and
    // native C++ (native/secrets + nodetool-daemon).
    SECRETS_MASTER_KEY: TEST_MASTER_KEY,
    NODETOOL_DAEMON_TEST_KEY_STORE: "none",
    LOG_LEVEL: "ERROR",
    NODETOOL_TRACE_FILE: "",
    NODETOOL_TRACE_STDOUT: "",
    OTEL_EXPORTER_OTLP_ENDPOINT: "",
    ...extra
  };
}

function prepareCaseFiles(
  testCase: DualCliCase,
  runDir: string
): { graphPath: string; workspaceDir: string } {
  const workspaceDir = join(runDir, "workspace");
  mkdirSync(workspaceDir, { recursive: true });
  if (testCase.seedWorkspace) {
    for (const [relativePath, content] of Object.entries(testCase.seedWorkspace)) {
      const target = join(workspaceDir, relativePath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, "utf8");
    }
  }
  const graphPath = join(runDir, "graph.json");
  writeFileSync(graphPath, JSON.stringify(testCase.graph, null, 2), "utf8");
  return { graphPath, workspaceDir };
}

async function execAllowingFailure(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      env,
      encoding: "utf8",
      timeout: CLI_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024
    });
    return { exitCode: 0, stdout, stderr };
  } catch (error) {
    const err = error as NodeJS.ErrnoException & {
      code?: number | string;
      stdout?: string;
      stderr?: string;
    };
    return {
      exitCode: typeof err.code === "number" ? err.code : 1,
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? err.message
    };
  }
}

export async function runWithNodeCli(
  testCase: DualCliCase,
  runDir: string
): Promise<CliRunResult> {
  const { graphPath, workspaceDir } = prepareCaseFiles(testCase, runDir);
  const env = buildIsolatedCliEnv(runDir);
  const args = [
    NODE_CLI_PATH,
    "workflows",
    "run",
    graphPath,
    "--params",
    JSON.stringify(testCase.params ?? {}),
    "--workspace",
    workspaceDir,
    "--json"
  ];
  const { exitCode, stdout, stderr } = await execAllowingFailure(process.execPath, args, env);
  const parsed = stdout.trim()
    ? (JSON.parse(stdout) as {
        status?: CliRunResult["status"];
        outputs?: Record<string, unknown[]>;
        error?: string | null;
      })
    : {};

  return {
    runtime: "node",
    exitCode,
    status: parsed.status ?? "unknown",
    outputs: normalizeWorkspacePaths(parsed.outputs ?? {}, workspaceDir) as Record<
      string,
      unknown[]
    >,
    error: parsed.error ?? null,
    workspaceDir,
    stderr
  };
}

export async function runWithCppCli(
  testCase: DualCliCase,
  runDir: string,
  nativePaths: NativeCliPaths,
  options: { useDaemon?: boolean } = {}
): Promise<CliRunResult> {
  const { graphPath, workspaceDir } = prepareCaseFiles(testCase, runDir);
  const extraEnv: Record<string, string> = {};
  if (options.useDaemon && nativePaths.daemon) {
    extraEnv["NODETOOL_DAEMON_PATH"] = nativePaths.daemon;
  }
  if (options.useDaemon && nativePaths.sidecar) {
    extraEnv["NT_SIDECAR_SCRIPT"] = nativePaths.sidecar;
  }
  const env = buildIsolatedCliEnv(runDir, extraEnv);
  const args = ["run"];
  if (!options.useDaemon) {
    args.push("--no-daemon");
  }
  args.push(
    "--bundle",
    nativePaths.bundle,
    "--graph",
    graphPath,
    "--params",
    JSON.stringify(testCase.params ?? {}),
    "--workspace",
    workspaceDir,
    "--job-summary"
  );

  const { exitCode, stdout, stderr } = await execAllowingFailure(nativePaths.runner, args, env);
  const messages = stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>);

  const jobUpdates = messages.filter((message) => message["type"] === "job_update");
  const summary =
    [...jobUpdates].reverse().find((message) => message["result"] !== undefined) ??
    jobUpdates.at(-1);

  const rawStatus = summary?.["status"];
  const status: CliRunResult["status"] =
    rawStatus === "completed" || rawStatus === "failed" || rawStatus === "cancelled"
      ? rawStatus
      : "unknown";

  const resultObj = summary?.["result"] as { outputs?: Record<string, unknown[]> } | undefined;
  const rawError = summary?.["error"];

  return {
    runtime: "cpp",
    exitCode,
    status,
    outputs: normalizeWorkspacePaths(resultObj?.outputs ?? {}, workspaceDir) as Record<
      string,
      unknown[]
    >,
    error: typeof rawError === "string" && rawError.length > 0 ? rawError : null,
    workspaceDir,
    stderr
  };
}

export async function stopTestDaemon(daemonPath: string, runDir: string): Promise<void> {
  const databasePath = join(runDir, "data", "nodetool.sqlite3");
  if (!existsSync(databasePath)) {
    return;
  }
  const env = buildIsolatedCliEnv(runDir);
  await execAllowingFailure(daemonPath, ["stop", "--database", databasePath], env);
}

function normalizeWorkspacePaths(value: unknown, workspaceDir: string): unknown {
  const candidates = new Set<string>([workspaceDir]);
  try {
    candidates.add(realpathSync(workspaceDir));
  } catch {
    // Ignore if workspaceDir cannot be resolved.
  }
  const prefixes = [...candidates].sort((a, b) => b.length - a.length);

  const walk = (item: unknown): unknown => {
    if (typeof item === "string") {
      for (const prefix of prefixes) {
        if (item.includes(prefix)) {
          return item.replaceAll(prefix, "$WORKSPACE").replaceAll("\\", "/");
        }
      }
      return item;
    }
    if (Array.isArray(item)) {
      return item.map(walk);
    }
    if (item !== null && typeof item === "object") {
      return Object.fromEntries(
        Object.entries(item as Record<string, unknown>).map(([k, v]) => [k, walk(v)])
      );
    }
    return item;
  };

  return walk(value);
}

export function readWorkspaceFiles(
  workspaceDir: string,
  expectedFiles: Record<string, string>
): Record<string, string> {
  const actual: Record<string, string> = {};
  for (const relativePath of Object.keys(expectedFiles)) {
    actual[relativePath] = readFileSync(join(workspaceDir, relativePath), "utf8");
  }
  return actual;
}
