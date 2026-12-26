/**
 * The app-builder debug harness: the CLI host around the shared simulator.
 *
 * Resolves the target (application id, `ApplicationBundle` file, or workflow
 * carrying a legacy `app_doc`), runs `simulateApp` from
 * `@nodetool-ai/execution` — which owns every simulation rule — and writes the
 * self-contained bundle: the graph, the app document, each run's raw message
 * stream, and the report in both JSON and Markdown. The `AppDebugReport` comes
 * back so an agent can iterate without re-reading the bundle.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  renderAppReportMarkdown,
  simulateApp,
  type AppDebugOptions,
  type AppDebugReport,
  type JsScriptOperationLoader,
  type JsScriptOperationRunner
} from "@nodetool-ai/execution/app-debug";
import type { NodeRegistry } from "@nodetool-ai/node-sdk";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import type { ProcessingMessage } from "@nodetool-ai/protocol";
import { resolveAppTarget, type AppTargetDeps } from "./app-target.js";
import { formatRunJson } from "@nodetool-ai/cli-execution/run-json";
import type { DebugGraph } from "@nodetool-ai/cli-execution/debug/types";
import type {
  ServerRunInput,
  ServerRunOutcome
} from "@nodetool-ai/cli-execution/debug/server-runner";
import { trimHyphens } from "@nodetool-ai/cli-common/trimHyphens";

export { defaultInteractions } from "@nodetool-ai/execution/app-debug";

/** The local single-user id every direct-DB CLI command runs as. */
const LOCAL_USER_ID = "1";

export interface AppDebugDeps {
  /** Load a workflow by DB id, including its legacy `app_doc`. */
  loadFromDb: (
    id: string,
    version?: number
  ) => Promise<{ graph: DebugGraph; app_doc?: unknown } | null>;
  /**
   * Load an application by DB id. Without it a bare id is only ever read as a
   * workflow, which is what a caller with no database wants.
   */
  loadApplication?: AppTargetDeps["loadApplication"];
  /** Progress/log sink. */
  onLog?: (line: string) => void;
  /** Injected for tests; defaults to the kernel server runner. */
  runOnServer?: (input: ServerRunInput) => Promise<ServerRunOutcome>;
  /** Injected for tests; defaults to the sandbox script runner. */
  runScript?: JsScriptOperationRunner;
  /** Resolve a pinned script version an operation targets but the target lacks. */
  loadScript?: JsScriptOperationLoader;
  registry?: NodeRegistry;
}

function defaultOutDir(ref: string): string {
  const slug =
    trimHyphens(ref.replace(/[^a-zA-Z0-9_-]+/g, "-"))
      .slice(0, 40) || "workflow";
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return resolve(`nodetool-debug/app-${slug}-${stamp}`);
}

export async function runAppDebug(
  ref: string,
  options: AppDebugOptions,
  deps: AppDebugDeps
): Promise<AppDebugReport> {
  const targetDeps: Parameters<typeof resolveAppTarget>[1] = {
    loadFromDb: deps.loadFromDb
  };
  if (deps.loadApplication) {
    targetDeps.loadApplication = deps.loadApplication;
  }
  const resolved = await resolveAppTarget(ref, targetDeps);
  const outDir = options.outDir ? resolve(options.outDir) : defaultOutDir(ref);
  await mkdir(join(outDir, "server"), { recursive: true });
  await writeFile(
    join(outDir, "workflow.json"),
    JSON.stringify(resolved.graph, null, 2),
    "utf8"
  );
  if (resolved.appDoc != null) {
    await writeFile(
      join(outDir, "app.json"),
      JSON.stringify(resolved.appDoc, null, 2),
      "utf8"
    );
  }

  // Loaded on first run, not up front: a `--no-run` check must not pull in the
  // node registries the server runner boots.
  const runOnServer =
    deps.runOnServer ??
    (async (input: ServerRunInput): Promise<ServerRunOutcome> =>
      (await import("@nodetool-ai/cli-execution/debug/server-runner")).runOnServer(input));

  // Both load lazily for the same reason `runOnServer` does: a `--no-run`
  // check must not pull in the sandbox or the database.
  const runScript =
    deps.runScript ??
    (async (input) => {
      const { createJsScriptAppRunner } = await import("@nodetool-ai/agents");
      const { getSecret } = await import("@nodetool-ai/models");
      return createJsScriptAppRunner(LOCAL_USER_ID, {
        secretResolver: getSecret
      })(input);
    });
  const loadScript =
    deps.loadScript ??
    (async (scriptId: string, scriptVersion: number) => {
      const { createJsScriptResolver } = await import("@nodetool-ai/models");
      const resolved = await createJsScriptResolver().resolve(
        {
          id: scriptId,
          version: scriptVersion
        },
        LOCAL_USER_ID
      );
      return resolved
        ? { name: resolved.name, document: resolved.document }
        : null;
    });

  const simulateDeps: Parameters<typeof simulateApp>[2] = {
    loadFromDb: deps.loadFromDb,
    runOnServer,
    runScript,
    loadScript,
    onRunMessages: async (runIndex: number, messages: ProcessingMessage[]) => {
      const messagesFile = `server/run-${runIndex + 1}.messages.jsonl`;
      const lines: string[] = [];
      for (const [messageIndex, message] of messages.entries()) {
        const { json } = await formatRunJson(message, {
          outputDir: join(
            outDir,
            "server",
            `run-${runIndex + 1}-payloads`,
            `message-${messageIndex + 1}`
          )
        });
        lines.push(JSON.stringify(JSON.parse(json)));
      }
      await writeFile(
        join(outDir, messagesFile),
        `${lines.join("\n")}\n`,
        "utf8"
      );
      return messagesFile;
    }
  };
  if (deps.onLog) {
    simulateDeps.onLog = deps.onLog;
  }
  const runIds = new Set<string>();
  if (options.run !== false) {
    const [{ createAppDebugRunRecording }, { ProcessingContext: Context }, { buildFullRegistry }, { getSecret }, { FileStorageAdapter }, { getDefaultAssetsPath }] = await Promise.all([
      import("@nodetool-ai/execution/app-debug"), import("@nodetool-ai/runtime"), import("@nodetool-ai/cli-execution/node-registry"),
      import("@nodetool-ai/models"), import("@nodetool-ai/storage"), import("@nodetool-ai/config")
    ]);
    const context = new Context({ userId: LOCAL_USER_ID, jobId: `app-debug-${Date.now()}`,
      secretResolver: getSecret, storage: new FileStorageAdapter(getDefaultAssetsPath()) });
    const recording = createAppDebugRunRecording({ userId: LOCAL_USER_ID, target: resolved,
      context, registry: deps.registry ?? await buildFullRegistry(), loadWorkflow: deps.loadFromDb, loadScript,
      onRunCreated: (id) => { runIds.add(id); },
      applicationId: resolved.info.source === "application" ? resolved.info.ref : undefined,
      runWorkflow: (parent: ProcessingContext, input) => runOnServer({ ...input, context: parent }),
      runScript: async (parent, input) => {
        if (deps.runScript) { return deps.runScript(input); }
        const { createJsScriptAppRunner } = await import("@nodetool-ai/agents");
        return createJsScriptAppRunner(LOCAL_USER_ID, { context: parent, secretResolver: getSecret })(input);
      }
    });
    Object.assign(simulateDeps, recording);
  }
  const report = await simulateApp(resolved, options, simulateDeps);
  report.run_ids = [...runIds];
  report.bundleDir = outDir;

  await writeFile(
    join(outDir, "report.json"),
    JSON.stringify(report, null, 2),
    "utf8"
  );
  await writeFile(
    join(outDir, "report.md"),
    renderAppReportMarkdown(report),
    "utf8"
  );

  return report;
}
